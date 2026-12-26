use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use fast_image_resize::images::Image as FirImage;
use fast_image_resize::{IntoImageView, Resizer};
use image::codecs::jpeg::JpegEncoder;
use image::{DynamicImage, GenericImageView, ImageFormat};
use serde::Serialize;
use sha1::{Digest, Sha1};
use tokio::sync::Notify;

use crate::media::exif::read_exif_orientation;
use crate::state::AppState;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheStats {
    pub cache_dir: String,
    pub default_cache_dir: String,
    pub is_custom: bool,
    pub file_count: u64,
    pub total_bytes: u64,
    pub limit_gb: u64,
}

pub fn media_cache_hash(full_path: &str, mtime: i64, size: i64) -> String {
    let mut hasher = Sha1::new();
    let normalized = full_path.replace('/', "\\").to_lowercase();
    hasher.update(format!("{}|{}|{}", normalized, mtime, size).as_bytes());
    hex::encode(hasher.finalize())
}

fn thumb_path(cache_dir: &Path, hash: &str, size: u32) -> PathBuf {
    let prefix = &hash[0..2];
    cache_dir.join("thumbs").join(prefix).join(format!("{}_{}.webp", hash, size))
}

fn preview_path(cache_dir: &Path, hash: &str) -> PathBuf {
    let prefix = &hash[0..2];
    cache_dir.join("previews").join(prefix).join(format!("{}_preview.jpg", hash))
}

fn apply_orientation(img: DynamicImage, orientation: u32) -> DynamicImage {
    match orientation {
        2 => img.fliph(),
        3 => img.rotate180(),
        4 => img.flipv(),
        5 => img.rotate90().fliph(),
        6 => img.rotate90(),
        7 => img.rotate270().fliph(),
        8 => img.rotate270(),
        _ => img,
    }
}

fn resize_to_max_edge(img: DynamicImage, max_edge: u32) -> DynamicImage {
    let (w, h) = img.dimensions();
    if w <= max_edge && h <= max_edge {
        return img;
    }
    let scale = max_edge as f64 / w.max(h) as f64;
    let dst_w = (w as f64 * scale).round().max(1.0) as u32;
    let dst_h = (h as f64 * scale).round().max(1.0) as u32;

    if let Some(pixel_type) = img.pixel_type() {
        let mut dst = FirImage::new(dst_w, dst_h, pixel_type);
        let mut resizer = Resizer::new();
        if resizer.resize(&img, &mut dst, None).is_ok() {
            let buf = dst.into_vec();
            if let Some(rgb) = image::RgbImage::from_raw(dst_w, dst_h, buf.clone()) {
                return DynamicImage::ImageRgb8(rgb);
            }
            if let Some(rgba) = image::RgbaImage::from_raw(dst_w, dst_h, buf) {
                return DynamicImage::ImageRgba8(rgba);
            }
        }
    }
    img.thumbnail(max_edge, max_edge)
}

fn write_atomic(target: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = target.with_extension("tmp");
    fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
    let _ = fs::rename(&tmp, target);
    Ok(())
}

fn try_extract_exif_thumb(path: &Path, min_edge: u32) -> Option<DynamicImage> {
    let file = fs::File::open(path).ok()?;
    let mut reader = std::io::BufReader::new(file);
    let exif = exif::Reader::new().read_from_container(&mut reader).ok()?;
    let offset = exif
        .get_field(exif::Tag::JPEGInterchangeFormat, exif::In::THUMBNAIL)?
        .value
        .get_uint(0)? as usize;
    let length = exif
        .get_field(exif::Tag::JPEGInterchangeFormatLength, exif::In::THUMBNAIL)?
        .value
        .get_uint(0)? as usize;
    if length == 0 {
        return None;
    }
    let buf = exif.buf();
    let end = offset.checked_add(length)?;
    if end > buf.len() {
        return None;
    }
    let slice = &buf[offset..end];
    let sz = imagesize::blob_size(slice).ok()?;
    if (sz.width.max(sz.height) as u32) < min_edge {
        return None;
    }
    image::load_from_memory_with_format(slice, ImageFormat::Jpeg).ok()
}

pub async fn get_or_generate_thumb(
    state: Arc<AppState>,
    full_path: String,
    mtime: i64,
    size: i64,
    target_px: u32,
    priority: u32,
) -> Result<Vec<u8>, String> {
    let clamped = target_px.clamp(128, 1024);
    let cache_dir = state.current_cache_dir();
    let hash = media_cache_hash(&full_path, mtime, size);
    let out_path = thumb_path(&cache_dir, &hash, clamped);

    if let Ok(bytes) = tokio::fs::read(&out_path).await {
        return Ok(bytes);
    }

    // Deduplicate concurrent requests for the same thumbnail
    let inflight_key = format!("{}_{}", hash, clamped);
    let (notify, is_leader) = {
        let mut map = state.thumb_inflight.lock().map_err(|_| "Lock error".to_string())?;
        if let Some(existing) = map.get(&inflight_key) {
            (existing.clone(), false)
        } else {
            let n = Arc::new(Notify::new());
            map.insert(inflight_key.clone(), n.clone());
            (n, true)
        }
    };

    if !is_leader {
        notify.notified().await;
        if let Ok(bytes) = tokio::fs::read(&out_path).await {
            return Ok(bytes);
        }
    }

    let _permit = state.thumb_gate.acquire(priority).await;

    // Double-check after acquiring semaphore
    if let Ok(bytes) = tokio::fs::read(&out_path).await {
        cleanup_inflight(&state, &inflight_key);
        notify.notify_waiters();
        return Ok(bytes);
    }

    let fp = full_path.clone();
    let op = out_path.clone();
    let result = tokio::task::spawn_blocking(move || -> Result<Vec<u8>, String> {
        let path = Path::new(&fp);
        let orientation = read_exif_orientation(path);
        let is_jpeg = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| matches!(e.to_ascii_lowercase().as_str(), "jpg" | "jpeg"))
            .unwrap_or(false);

        // Fast path: reuse high-enough embedded EXIF JPEG thumbnail when available
        let decoded = if is_jpeg {
            match try_extract_exif_thumb(path, clamped.min(300)) {
                Some(t) => t,
                None => image::open(path)
                    .map_err(|e| format!("Failed to decode {}: {}", fp, e))?,
            }
        } else {
            image::open(path).map_err(|e| format!("Failed to decode {}: {}", fp, e))?
        };
        let oriented = apply_orientation(decoded, orientation);
        let resized = resize_to_max_edge(oriented, clamped);
        let rgb = resized.to_rgb8();
        let (w, h) = rgb.dimensions();

        let encoder = webp::Encoder::from_rgb(&rgb, w, h);
        let bytes = if let Ok(mut cfg) = webp::WebPConfig::new() {
            cfg.quality = 80.0;
            cfg.method = 1; // Much faster encoding for thumbnail caches
            match encoder.encode_advanced(&cfg) {
                Ok(mem) => mem.to_vec(),
                Err(_) => encoder.encode(80.0).to_vec(),
            }
        } else {
            encoder.encode(80.0).to_vec()
        };

        let _ = write_atomic(&op, &bytes);
        Ok(bytes)
    })
    .await
    .map_err(|e| e.to_string())?;

    cleanup_inflight(&state, &inflight_key);
    notify.notify_waiters();
    result
}

pub async fn get_or_generate_tiff_preview(
    state: Arc<AppState>,
    full_path: String,
    mtime: i64,
    size: i64,
) -> Result<Vec<u8>, String> {
    let cache_dir = state.current_cache_dir();
    let hash = media_cache_hash(&full_path, mtime, size);
    let out_path = preview_path(&cache_dir, &hash);

    if let Ok(bytes) = tokio::fs::read(&out_path).await {
        return Ok(bytes);
    }

    // Lightbox previews always jump to front of queue (priority 0)
    let _permit = state.thumb_gate.acquire(0).await;

    let fp = full_path.clone();
    let op = out_path.clone();
    tokio::task::spawn_blocking(move || -> Result<Vec<u8>, String> {
        let path = Path::new(&fp);
        let orientation = read_exif_orientation(path);
        let decoded = image::open(path)
            .map_err(|e| format!("Failed to decode TIFF {}: {}", fp, e))?;
        let oriented = apply_orientation(decoded, orientation);
        let resized = resize_to_max_edge(oriented, 2560);
        let rgb = resized.to_rgb8();

        let mut cursor = Cursor::new(Vec::new());
        let encoder = JpegEncoder::new_with_quality(&mut cursor, 90);
        rgb.write_with_encoder(encoder)
            .map_err(|e| format!("Failed to encode TIFF preview: {}", e))?;
        let bytes = cursor.into_inner();
        let _ = write_atomic(&op, &bytes);
        Ok(bytes)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn cleanup_inflight(state: &AppState, key: &str) {
    if let Ok(mut map) = state.thumb_inflight.lock() {
        map.remove(key);
    }
}

pub fn build_drag_preview_png(cache_dir: &Path, full_path: &str, mtime: i64, size: i64) -> Vec<u8> {
    let hash = media_cache_hash(full_path, mtime, size);
    let cached_thumb = thumb_path(cache_dir, &hash, 384);
    if let Ok(bytes) = fs::read(&cached_thumb) {
        if let Ok(img) = image::load_from_memory(&bytes) {
            let resized = resize_to_max_edge(img, 112);
            let mut cursor = Cursor::new(Vec::new());
            if resized.write_to(&mut cursor, ImageFormat::Png).is_ok() {
                return cursor.into_inner();
            }
        }
    }
    // Instant fallback icon when thumbnail isn't cached yet
    include_bytes!("../../icons/128x128.png").to_vec()
}

pub fn load_oriented_rgba(path: &Path, max_edge: u32) -> Result<(usize, usize, Vec<u8>), String> {
    let orientation = read_exif_orientation(path);
    let decoded = image::open(path)
        .map_err(|e| format!("無法讀取影像 {}: {}", path.display(), e))?;
    let oriented = apply_orientation(decoded, orientation);
    let resized = resize_to_max_edge(oriented, max_edge);
    let rgba = resized.to_rgba8();
    let (w, h) = rgba.dimensions();
    Ok((w as usize, h as usize, rgba.into_raw()))
}

pub fn compute_cache_stats(cache_dir: &Path) -> (u64, u64) {
    let mut files = 0u64;
    let mut bytes = 0u64;
    for sub in ["thumbs", "previews"] {
        visit_dir_stats(&cache_dir.join(sub), &mut files, &mut bytes);
    }
    (files, bytes)
}

fn visit_dir_stats(dir: &Path, files: &mut u64, bytes: &mut u64) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_dir() {
            visit_dir_stats(&entry.path(), files, bytes);
        } else if ft.is_file() {
            *files += 1;
            if let Ok(m) = entry.metadata() {
                *bytes += m.len();
            }
        }
    }
}

pub fn clear_cache_dir(cache_dir: &Path) -> u64 {
    let (_, before_bytes) = compute_cache_stats(cache_dir);
    for sub in ["thumbs", "previews"] {
        let target = cache_dir.join(sub);
        if target.exists() {
            let _ = fs::remove_dir_all(&target);
        }
        let _ = fs::create_dir_all(&target);
    }
    before_bytes
}

#[allow(dead_code)]
pub fn guess_image_format(ext_lower: &str) -> ImageFormat {
    match ext_lower {
        ".png" => ImageFormat::Png,
        ".webp" => ImageFormat::WebP,
        ".gif" => ImageFormat::Gif,
        ".bmp" => ImageFormat::Bmp,
        ".tif" | ".tiff" => ImageFormat::Tiff,
        _ => ImageFormat::Jpeg,
    }
}
