use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::sync::Arc;

use http::{header, Response, StatusCode};
use tauri::{UriSchemeContext, UriSchemeResponder};

use crate::db::queries;
use crate::media::thumbs;
use crate::state::AppState;

const MAX_RANGE_CHUNK: u64 = 2 * 1024 * 1024; // 2 MB chunk for instant video seek

fn mime_for_ext(ext: &str) -> &'static str {
    match ext {
        ".jpg" | ".jpeg" => "image/jpeg",
        ".png" => "image/png",
        ".webp" => "image/webp",
        ".gif" => "image/gif",
        ".bmp" => "image/bmp",
        ".mp4" => "video/mp4",
        ".webm" => "video/webm",
        ".mov" => "video/quicktime",
        _ => "application/octet-stream",
    }
}

fn error_response(status: StatusCode, msg: &str) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(msg.as_bytes().to_vec())
        .unwrap()
}

fn placeholder_svg(label: &str, is_video: bool) -> Response<Vec<u8>> {
    let icon = if is_video {
        r##"<polygon points="184,126 184,166 218,146" fill="#f4f4f5" opacity="0.82"/>"##
    } else {
        r##"<rect x="172" y="128" width="44" height="34" rx="5" fill="none" stroke="#f4f4f5" stroke-width="2.5" opacity="0.72"/><circle cx="185" cy="139" r="3" fill="#f4f4f5" opacity="0.72"/><polyline points="175,156 188,144 198,153 206,146 214,156" fill="none" stroke="#f4f4f5" stroke-width="2.5" opacity="0.72"/>"##
    };
    let svg = format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 384 288" width="384" height="288">
          <rect width="384" height="288" fill="#1a1a1f"/>
          {icon}
          <text x="192" y="196" text-anchor="middle" font-family="system-ui, sans-serif" font-size="14" font-weight="600" fill="#a1a1aa">{label}</text>
        </svg>"##
    );
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "image/svg+xml; charset=utf-8")
        .header(header::CACHE_CONTROL, "public, max-age=3600")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(svg.into_bytes())
        .unwrap()
}

fn parse_range_header(header_val: &str, total_len: u64) -> Option<(u64, u64)> {
    let s = header_val.trim().strip_prefix("bytes=")?;
    let (start_str, end_str) = s.split_once('-')?;
    let start: u64 = if start_str.is_empty() {
        let suffix: u64 = end_str.parse().ok()?;
        total_len.saturating_sub(suffix)
    } else {
        start_str.parse().ok()?
    };
    if start >= total_len {
        return None;
    }
    let end = if end_str.is_empty() || start_str.is_empty() {
        (start + MAX_RANGE_CHUNK - 1).min(total_len - 1)
    } else {
        end_str.parse::<u64>().ok()?.min(total_len - 1)
    };
    if end < start {
        return None;
    }
    Some((start, end))
}

fn parse_query_param(query: Option<&str>, key: &str) -> Option<String> {
    let q = query?;
    for pair in q.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k == key {
                return Some(v.to_string());
            }
        }
    }
    None
}

pub fn handle_bicasa_request<R: tauri::Runtime>(
    _ctx: UriSchemeContext<'_, R>,
    req: http::Request<Vec<u8>>,
    responder: UriSchemeResponder,
    state: Arc<AppState>,
) {
    let uri = req.uri().clone();
    let path = uri.path().to_string();
    let query = uri.query().map(|s| s.to_string());
    let range_header = req
        .headers()
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());

    tauri::async_runtime::spawn(async move {
        let parts: Vec<&str> = path.trim_matches('/').split('/').collect();
        if parts.len() != 2 {
            responder.respond(error_response(StatusCode::NOT_FOUND, "Invalid bicasa:// route"));
            return;
        }
        let kind = parts[0];
        let Ok(media_id) = parts[1].parse::<i64>() else {
            responder.respond(error_response(StatusCode::BAD_REQUEST, "Invalid media id"));
            return;
        };

        let row = {
            let Ok(conn) = state.open_read_conn() else {
                responder.respond(error_response(StatusCode::INTERNAL_SERVER_ERROR, "DB error"));
                return;
            };
            match queries::get_media_protocol_row(&conn, media_id) {
                Ok(Some(r)) => r,
                Ok(None) => {
                    responder.respond(error_response(StatusCode::NOT_FOUND, "Media not found"));
                    return;
                }
                Err(e) => {
                    responder.respond(error_response(StatusCode::INTERNAL_SERVER_ERROR, &e));
                    return;
                }
            }
        };

        if kind == "thumb" {
            let size = parse_query_param(query.as_deref(), "size")
                .and_then(|v| v.parse::<u32>().ok())
                .unwrap_or(384);
            let priority = parse_query_param(query.as_deref(), "p")
                .and_then(|v| v.parse::<u32>().ok())
                .unwrap_or(u32::MAX);

            // Plugin-gated or video formats get clean darkroom placeholders in Phase 1
            if row.media_type == "video" || row.decoder_plugin_id.is_some() {
                let label = row.ext.trim_start_matches('.').to_uppercase();
                responder.respond(placeholder_svg(&label, row.media_type == "video"));
                return;
            }

            match thumbs::get_or_generate_thumb(
                state,
                row.full_path,
                row.mtime,
                row.size,
                size,
                priority,
            )
            .await
            {
                Ok(bytes) => {
                    let resp = Response::builder()
                        .status(StatusCode::OK)
                        .header(header::CONTENT_TYPE, "image/webp")
                        .header(header::CACHE_CONTROL, "public, max-age=31536000, immutable")
                        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                        .body(bytes)
                        .unwrap();
                    responder.respond(resp);
                }
                Err(_) => {
                    let label = row.ext.trim_start_matches('.').to_uppercase();
                    responder.respond(placeholder_svg(&label, false));
                }
            }
            return;
        }

        if kind == "media" {
            // WebView2 cannot natively decode TIFF, so serve cached high-res JPEG preview
            if row.ext == ".tif" || row.ext == ".tiff" {
                match thumbs::get_or_generate_tiff_preview(state, row.full_path, row.mtime, row.size).await {
                    Ok(bytes) => {
                        let resp = Response::builder()
                            .status(StatusCode::OK)
                            .header(header::CONTENT_TYPE, "image/jpeg")
                            .header(header::CACHE_CONTROL, "public, max-age=86400")
                            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                            .body(bytes)
                            .unwrap();
                        responder.respond(resp);
                    }
                    Err(e) => {
                        responder.respond(error_response(StatusCode::INTERNAL_SERVER_ERROR, &e));
                    }
                }
                return;
            }

            let content_type = mime_for_ext(&row.ext);
            let fp = row.full_path.clone();
            let resp = tokio::task::spawn_blocking(move || -> Response<Vec<u8>> {
                let Ok(mut file) = File::open(&fp) else {
                    return error_response(StatusCode::NOT_FOUND, "File not found");
                };
                let Ok(meta) = file.metadata() else {
                    return error_response(StatusCode::INTERNAL_SERVER_ERROR, "Metadata error");
                };
                let total_len = meta.len();

                if let Some(ref rh) = range_header {
                    if let Some((start, end)) = parse_range_header(rh, total_len) {
                        let chunk_len = end - start + 1;
                        let mut buf = vec![0u8; chunk_len as usize];
                        if file.seek(SeekFrom::Start(start)).is_ok()
                            && file.read_exact(&mut buf).is_ok()
                        {
                            return Response::builder()
                                .status(StatusCode::PARTIAL_CONTENT)
                                .header(header::CONTENT_TYPE, content_type)
                                .header(header::ACCEPT_RANGES, "bytes")
                                .header(
                                    header::CONTENT_RANGE,
                                    format!("bytes {}-{}/{}", start, end, total_len),
                                )
                                .header(header::CONTENT_LENGTH, chunk_len.to_string())
                                .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                                .body(buf)
                                .unwrap();
                        }
                    }
                }

                // Full file read (images & small videos)
                let mut buf = Vec::with_capacity(total_len.min(64 * 1024 * 1024) as usize);
                if file.read_to_end(&mut buf).is_err() {
                    return error_response(StatusCode::INTERNAL_SERVER_ERROR, "Read error");
                }
                Response::builder()
                    .status(StatusCode::OK)
                    .header(header::CONTENT_TYPE, content_type)
                    .header(header::ACCEPT_RANGES, "bytes")
                    .header(header::CONTENT_LENGTH, total_len.to_string())
                    .header(header::CACHE_CONTROL, "public, max-age=3600")
                    .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                    .body(buf)
                    .unwrap()
            })
            .await
            .unwrap_or_else(|e| error_response(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()));

            responder.respond(resp);
            return;
        }

        responder.respond(error_response(StatusCode::NOT_FOUND, "Unknown route"));
    });
}
