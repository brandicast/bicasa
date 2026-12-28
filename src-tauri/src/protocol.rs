use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::sync::Arc;

use http::{header, Response, StatusCode};
use tauri::{UriSchemeContext, UriSchemeResponder};

use crate::db::queries;
use crate::media::thumbs;
use crate::plugins::{self, external};
use crate::state::AppState;

const MAX_RANGE_CHUNK: u64 = 2 * 1024 * 1024; // 2 MB chunk for instant video seek
const MAX_FULL_RESPONSE_BYTES: u64 = 32 * 1024 * 1024; // Cap non-Range full responses at 32 MB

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
        .header(header::CACHE_CONTROL, "no-store")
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

async fn serve_file_with_range(
    fp: String,
    content_type: &'static str,
    range_header: Option<String>,
    is_head: bool,
) -> Response<Vec<u8>> {
    tokio::task::spawn_blocking(move || -> Response<Vec<u8>> {
        let Ok(mut file) = File::open(&fp) else {
            return error_response(StatusCode::NOT_FOUND, "File not found");
        };
        let Ok(meta) = file.metadata() else {
            return error_response(StatusCode::INTERNAL_SERVER_ERROR, "Metadata error");
        };
        let total_len = meta.len();

        if is_head {
            return Response::builder()
                .status(StatusCode::OK)
                .header(header::CONTENT_TYPE, content_type)
                .header(header::ACCEPT_RANGES, "bytes")
                .header(header::CONTENT_LENGTH, total_len.to_string())
                .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                .header(
                    header::ACCESS_CONTROL_EXPOSE_HEADERS,
                    "Content-Range, Accept-Ranges, Content-Length",
                )
                .body(Vec::new())
                .unwrap();
        }

        let effective_range = match range_header {
            Some(ref rh) => match parse_range_header(rh, total_len) {
                Some(range) => Some(range),
                None => {
                    return Response::builder()
                        .status(StatusCode::RANGE_NOT_SATISFIABLE)
                        .header(header::CONTENT_RANGE, format!("bytes */{}", total_len))
                        .header(header::ACCEPT_RANGES, "bytes")
                        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                        .header(
                            header::ACCESS_CONTROL_EXPOSE_HEADERS,
                            "Content-Range, Accept-Ranges, Content-Length",
                        )
                        .body(Vec::new())
                        .unwrap();
                }
            },
            None if content_type.starts_with("video/") && total_len > 0 => {
                Some((0, (MAX_RANGE_CHUNK - 1).min(total_len - 1)))
            }
            None => None,
        };

        if let Some((start, end)) = effective_range {
            let chunk_len = end - start + 1;
            let mut buf = vec![0u8; chunk_len as usize];
            if file.seek(SeekFrom::Start(start)).is_ok() && file.read_exact(&mut buf).is_ok() {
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
                    .header(
                        header::ACCESS_CONTROL_EXPOSE_HEADERS,
                        "Content-Range, Accept-Ranges, Content-Length",
                    )
                    .body(buf)
                    .unwrap();
            }
        }

        if !content_type.starts_with("video/") && total_len > MAX_FULL_RESPONSE_BYTES {
            return error_response(
                StatusCode::PAYLOAD_TOO_LARGE,
                "File exceeds maximum full-response limit",
            );
        }

        let mut buf = Vec::with_capacity(total_len as usize);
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
            .header(
                header::ACCESS_CONTROL_EXPOSE_HEADERS,
                "Content-Range, Accept-Ranges, Content-Length",
            )
            .body(buf)
            .unwrap()
    })
    .await
    .unwrap_or_else(|e| error_response(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))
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
    let is_head = req.method() == http::Method::HEAD;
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

        // Independent face thumbnail cache route: `bicasa://face/{face_id}`
        if kind == "face" {
            let id_str = parts[1];
            if id_str.is_empty() || !id_str.bytes().all(|b| b.is_ascii_digit()) {
                responder.respond(error_response(StatusCode::BAD_REQUEST, "Invalid face id"));
                return;
            }
            let Ok(face_id) = id_str.parse::<u64>() else {
                responder.respond(error_response(StatusCode::BAD_REQUEST, "Invalid face id"));
                return;
            };
            if face_id == 0 {
                responder.respond(error_response(StatusCode::BAD_REQUEST, "Invalid face id"));
                return;
            }
            let prefix = format!("{:02x}", face_id % 256);
            let fp = state
                .current_face_thumbs_dir()
                .join(prefix)
                .join(format!("{}.webp", face_id));
            match tokio::fs::read(&fp).await {
                Ok(bytes) => {
                    let resp = Response::builder()
                        .status(StatusCode::OK)
                        .header(header::CONTENT_TYPE, "image/webp")
                        .header(header::CACHE_CONTROL, "public, max-age=86400")
                        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                        .body(bytes)
                        .unwrap();
                    responder.respond(resp);
                }
                Err(_) => {
                    responder.respond(error_response(
                        StatusCode::NOT_FOUND,
                        "Face thumbnail not found",
                    ));
                }
            }
            return;
        }

        let Ok(media_id) = parts[1].parse::<i64>() else {
            responder.respond(error_response(StatusCode::BAD_REQUEST, "Invalid media id"));
            return;
        };

        let is_raw = parse_query_param(query.as_deref(), "raw").as_deref() == Some("1");
        let force_transcode = parse_query_param(query.as_deref(), "transcode").as_deref() == Some("1");

        let (row, recipe_json, decoder_enabled, ffmpeg_exe, raw_custom_exe, heic_custom_exe) = {
            let Ok(conn) = state.open_read_conn() else {
                responder.respond(error_response(StatusCode::INTERNAL_SERVER_ERROR, "DB error"));
                return;
            };
            let row = match queries::get_media_protocol_row(&conn, media_id) {
                Ok(Some(r)) => r,
                Ok(None) => {
                    responder.respond(error_response(StatusCode::NOT_FOUND, "Media not found"));
                    return;
                }
                Err(e) => {
                    responder.respond(error_response(StatusCode::INTERNAL_SERVER_ERROR, &e));
                    return;
                }
            };
            let recipe = if is_raw || row.media_type == "video" {
                None
            } else {
                queries::get_edit_recipe_json(&conn, media_id).ok().flatten()
            };
            let dec_enabled = match row.decoder_plugin_id.as_deref() {
                Some(pid) => plugins::is_plugin_enabled(&conn, pid),
                None => true,
            };
            let ff_custom = plugins::get_plugin_executable_path(&conn, "decoder-ffmpeg");
            let ff_enabled = plugins::is_plugin_enabled(&conn, "decoder-ffmpeg");
            let ff_exe = if ff_enabled {
                external::resolve_ffmpeg(ff_custom.as_deref())
            } else {
                None
            };
            let raw_custom = plugins::get_plugin_executable_path(&conn, "decoder-raw");
            let heic_custom = plugins::get_plugin_executable_path(&conn, "decoder-heic");
            (row, recipe, dec_enabled, ff_exe, raw_custom, heic_custom)
        };

        if kind == "thumb" {
            let size = parse_query_param(query.as_deref(), "size")
                .and_then(|v| v.parse::<u32>().ok())
                .unwrap_or(384);
            let priority = parse_query_param(query.as_deref(), "p")
                .and_then(|v| v.parse::<u32>().ok())
                .unwrap_or(u32::MAX);

            // Respect plugin enable/disable state for special decoders & videos
            if !decoder_enabled || (row.media_type == "video" && ffmpeg_exe.is_none()) {
                let label = row.ext.trim_start_matches('.').to_uppercase();
                responder.respond(placeholder_svg(&label, row.media_type == "video"));
                return;
            }

            match thumbs::get_or_generate_thumb(
                state,
                row.full_path,
                row.ext.clone(),
                row.media_type.clone(),
                row.mtime,
                row.size,
                size,
                priority,
                recipe_json,
                ffmpeg_exe,
                raw_custom_exe,
                heic_custom_exe,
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
                    responder.respond(placeholder_svg(&label, row.media_type == "video"));
                }
            }
            return;
        }

        if kind == "media" {
            if !decoder_enabled {
                responder.respond(error_response(
                    StatusCode::PRECONDITION_FAILED,
                    "Required decoder plugin is disabled",
                ));
                return;
            }

            let ext_lower = row.ext.as_str();

            // Legacy video formats (.avi/.wmv/.mkv/.mts/.mov) or forced H.264 fallback -> cached MP4 stream via FFmpeg
            if row.media_type == "video" && (external::is_legacy_video_ext(ext_lower) || force_transcode) {
                let Some(ff) = ffmpeg_exe else {
                    responder.respond(error_response(
                        StatusCode::PRECONDITION_FAILED,
                        "FFmpeg plugin unavailable",
                    ));
                    return;
                };
                match thumbs::get_or_transcode_video_stream(
                    state,
                    row.full_path,
                    row.mtime,
                    row.size,
                    ff,
                )
                .await
                {
                    Ok(mp4_path) => {
                        let resp = serve_file_with_range(
                            mp4_path.to_string_lossy().to_string(),
                            "video/mp4",
                            range_header,
                            is_head,
                        )
                        .await;
                        responder.respond(resp);
                    }
                    Err(e) => responder.respond(error_response(StatusCode::INTERNAL_SERVER_ERROR, &e)),
                }
                return;
            }

            // Images needing server-side preview rendering: TIFF, RAW, HEIC, active CropRecipe, or oversized > 32 MB
            let has_recipe = recipe_json.is_some();
            let needs_preview = row.media_type == "image"
                && (ext_lower == ".tif"
                    || ext_lower == ".tiff"
                    || external::is_raw_ext(ext_lower)
                    || external::is_heic_ext(ext_lower)
                    || has_recipe
                    || row.size > MAX_FULL_RESPONSE_BYTES as i64);

            if needs_preview {
                match thumbs::get_or_generate_image_preview(
                    state,
                    row.full_path,
                    row.ext,
                    row.mtime,
                    row.size,
                    recipe_json,
                    raw_custom_exe,
                    heic_custom_exe,
                )
                .await
                {
                    Ok(bytes) => {
                        let cache_hdr = if has_recipe {
                            "no-cache"
                        } else {
                            "public, max-age=86400"
                        };
                        let resp = Response::builder()
                            .status(StatusCode::OK)
                            .header(header::CONTENT_TYPE, "image/jpeg")
                            .header(header::CACHE_CONTROL, cache_hdr)
                            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                            .body(bytes)
                            .unwrap();
                        responder.respond(resp);
                    }
                    Err(e) => responder.respond(error_response(StatusCode::INTERNAL_SERVER_ERROR, &e)),
                }
                return;
            }

            let resp = serve_file_with_range(
                row.full_path,
                mime_for_ext(ext_lower),
                range_header,
                is_head,
            )
            .await;
            responder.respond(resp);
            return;
        }

        responder.respond(error_response(StatusCode::NOT_FOUND, "Unknown route"));
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn parse_range_header_edge_cases() {
        let total = 10 * 1024 * 1024;
        assert_eq!(parse_range_header("bytes=0-100", total), Some((0, 100)));
        assert_eq!(
            parse_range_header("bytes=0-", total),
            Some((0, MAX_RANGE_CHUNK - 1))
        );
        assert_eq!(
            parse_range_header("bytes=-500", total),
            Some((total - 500, total - 1))
        );
        assert_eq!(parse_range_header("bytes=99999999-", total), None);
        assert_eq!(parse_range_header("bytes=500-100", total), None);
        assert_eq!(parse_range_header("bytes=0-10", 0), None);
        assert_eq!(parse_range_header("invalid", total), None);
    }

    #[test]
    fn serve_file_without_range_returns_206_for_video_and_200_for_small_image() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "bicasa_proto_test_{}_{}",
            std::process::id(),
            nanos
        ));
        std::fs::create_dir_all(&dir).unwrap();

        let img_path = dir.join("tiny.jpg");
        std::fs::write(&img_path, vec![1u8; 1024]).unwrap();

        let vid_path = dir.join("clip.mp4");
        let mut vf = std::fs::File::create(&vid_path).unwrap();
        let vid_len = (MAX_RANGE_CHUNK as usize) + 512;
        vf.write_all(&vec![2u8; vid_len]).unwrap();
        drop(vf);

        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let img_resp = serve_file_with_range(
                img_path.to_string_lossy().to_string(),
                "image/jpeg",
                None,
                false,
            )
            .await;
            assert_eq!(img_resp.status(), StatusCode::OK);
            assert_eq!(img_resp.body().len(), 1024);

            let vid_resp = serve_file_with_range(
                vid_path.to_string_lossy().to_string(),
                "video/mp4",
                None,
                false,
            )
            .await;
            assert_eq!(vid_resp.status(), StatusCode::PARTIAL_CONTENT);
            assert_eq!(vid_resp.body().len() as u64, MAX_RANGE_CHUNK);
            assert_eq!(
                vid_resp.headers().get(header::CONTENT_RANGE).unwrap().to_str().unwrap(),
                format!("bytes 0-{}/{}", MAX_RANGE_CHUNK - 1, vid_len)
            );
        });

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn serve_file_invalid_and_oob_range_returns_416() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "bicasa_proto_416_{}_{}",
            std::process::id(),
            nanos
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let fp = dir.join("sample.mp4");
        std::fs::write(&fp, vec![9u8; 4096]).unwrap();

        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            for bad_range in ["bytes=99999-", "bytes=200-100", "invalid-header"] {
                let resp = serve_file_with_range(
                    fp.to_string_lossy().to_string(),
                    "video/mp4",
                    Some(bad_range.to_string()),
                    false,
                )
                .await;
                assert_eq!(
                    resp.status(),
                    StatusCode::RANGE_NOT_SATISFIABLE,
                    "expected 416 for Range '{}'",
                    bad_range
                );
                assert_eq!(
                    resp.headers().get(header::CONTENT_RANGE).unwrap().to_str().unwrap(),
                    "bytes */4096"
                );
            }
        });

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn serve_file_non_video_over_32mb_without_range_returns_413() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "bicasa_proto_413_{}_{}",
            std::process::id(),
            nanos
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let fp = dir.join("huge.jpg");
        let f = std::fs::File::create(&fp).unwrap();
        f.set_len(MAX_FULL_RESPONSE_BYTES + 1024).unwrap();
        drop(f);

        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let resp = serve_file_with_range(
                fp.to_string_lossy().to_string(),
                "image/jpeg",
                None,
                false,
            )
            .await;
            assert_eq!(resp.status(), StatusCode::PAYLOAD_TOO_LARGE);
        });

        let _ = std::fs::remove_dir_all(&dir);
    }
}
