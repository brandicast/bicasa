use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::{Cursor, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use fast_image_resize::images::Image as FirImage;
use fast_image_resize::{IntoImageView, PixelType, Resizer};
use image::codecs::jpeg::JpegEncoder;
use image::{DynamicImage, GenericImageView, ImageFormat};
use serde::Serialize;
use sha1::{Digest, Sha1};
use tauri::{AppHandle, Emitter};
use tokio::sync::Notify;

use crate::media::exif::{read_exif_orientation, read_exif_orientation_from_reader};
use crate::plugins::crop::{self, CropPlugin};
use crate::plugins::external;
use crate::state::{AppState, CACHE_MARKER_FILE, IO_PRIO_FOREGROUND, IO_PRIO_THUMB_BASE};

const PRUNE_WRITE_BYTES_THRESHOLD: u64 = 50 * 1024 * 1024;
const PRUNE_WRITE_FILES_THRESHOLD: u64 = 200;
const LRU_TOUCH_INTERVAL: Duration = Duration::from_secs(24 * 3600);
const PRUNE_MIN_FILE_AGE: Duration = Duration::from_secs(60);
const PRUNE_TARGET_RATIO: f64 = 0.85;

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

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PruneResult {
    pub deleted_files: u64,
    pub freed_bytes: u64,
    pub remaining_bytes: u64,
}

pub(crate) fn is_temp_cache_file(path: &Path) -> bool {
    let ext_is_tmp = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("tmp"))
        .unwrap_or(false);
    if ext_is_tmp {
        return true;
    }
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
    name.starts_with(".bicasa_tmp_") || name.ends_with(".bicasa-tmp.mp4")
}

fn is_lower_hex(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn is_digits(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())
}

/// Strictly checks whether a filename matches Bicasa's cache naming scheme
/// (or temporary cache files), preventing accidental deletion of user files.
pub fn is_bicasa_cache_file(path: &Path) -> bool {
    if is_temp_cache_file(path) {
        return true;
    }
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    if name.len() <= 41 {
        return false;
    }
    let (prefix, rest) = name.split_at(41);
    let hash = &prefix[..40];
    if !is_lower_hex(hash) || !prefix.ends_with('_') {
        return false;
    }
    if rest == "preview.jpg" || rest == "stream.mp4" {
        return true;
    }
    if let Some(size_str) = rest.strip_suffix(".webp") {
        if is_digits(size_str) {
            return true;
        }
        if let Some(after_ed) = size_str.strip_prefix("ed_") {
            if let Some((recipe_hash, px)) = after_ed.split_once('_') {
                return recipe_hash.len() == 8 && is_lower_hex(recipe_hash) && is_digits(px);
            }
        }
        return false;
    }
    if let Some(after_ed) = rest.strip_prefix("ed_") {
        if let Some(recipe_hash) = after_ed.strip_suffix("_preview.jpg") {
            return recipe_hash.len() == 8 && is_lower_hex(recipe_hash);
        }
    }
    false
}

/// Lightweight Windows-friendly LRU touch: only updates `mtime` if older than 24h
/// so SSD write amplification stays negligible.
pub fn touch_cache_file_if_stale(path: &Path) {
    let Ok(meta) = fs::metadata(path) else {
        return;
    };
    let Ok(modified) = meta.modified() else {
        return;
    };
    let now = SystemTime::now();
    let is_stale = now
        .duration_since(modified)
        .map(|age| age >= LRU_TOUCH_INTERVAL)
        .unwrap_or(false);
    if !is_stale {
        return;
    }
    if let Ok(file) = OpenOptions::new().write(true).open(path) {
        let _ = file.set_modified(now);
    }
}

fn spawn_touch_if_stale(path: PathBuf) {
    tokio::task::spawn_blocking(move || {
        touch_cache_file_if_stale(&path);
    });
}

pub fn media_cache_hash(full_path: &str, mtime: i64, size: i64) -> String {
    let mut hasher = Sha1::new();
    let normalized = full_path.replace('/', "\\").to_lowercase();
    hasher.update(format!("{}|{}|{}", normalized, mtime, size).as_bytes());
    hex::encode(hasher.finalize())
}

pub fn short_recipe_hash(recipe_json: &str) -> String {
    let mut hasher = Sha1::new();
    hasher.update(recipe_json.as_bytes());
    hex::encode(hasher.finalize())[0..8].to_string()
}

fn thumb_path(cache_dir: &Path, hash: &str, size: u32, recipe_tag: Option<&str>) -> PathBuf {
    let prefix = &hash[0..2];
    match recipe_tag {
        Some(rt) => cache_dir
            .join("thumbs")
            .join(prefix)
            .join(format!("{}_ed_{}_{}.webp", hash, rt, size)),
        None => cache_dir
            .join("thumbs")
            .join(prefix)
            .join(format!("{}_{}.webp", hash, size)),
    }
}

pub fn preview_path(cache_dir: &Path, hash: &str, recipe_tag: Option<&str>) -> PathBuf {
    let prefix = &hash[0..2];
    match recipe_tag {
        Some(rt) => cache_dir
            .join("previews")
            .join(prefix)
            .join(format!("{}_ed_{}_preview.jpg", hash, rt)),
        None => cache_dir
            .join("previews")
            .join(prefix)
            .join(format!("{}_preview.jpg", hash)),
    }
}

fn video_cache_path(cache_dir: &Path, hash: &str) -> PathBuf {
    let prefix = &hash[0..2];
    cache_dir
        .join("previews")
        .join(prefix)
        .join(format!("{}_stream.mp4", hash))
}

pub fn apply_orientation(img: DynamicImage, orientation: u32) -> DynamicImage {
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

pub fn resize_to_max_edge(img: DynamicImage, max_edge: u32) -> DynamicImage {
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
            let converted = match pixel_type {
                PixelType::U8x3 => {
                    image::RgbImage::from_raw(dst_w, dst_h, buf).map(DynamicImage::ImageRgb8)
                }
                PixelType::U8x4 => {
                    image::RgbaImage::from_raw(dst_w, dst_h, buf).map(DynamicImage::ImageRgba8)
                }
                PixelType::U8 => {
                    image::GrayImage::from_raw(dst_w, dst_h, buf).map(DynamicImage::ImageLuma8)
                }
                PixelType::U8x2 => {
                    image::GrayAlphaImage::from_raw(dst_w, dst_h, buf).map(DynamicImage::ImageLumaA8)
                }
                _ => None,
            };
            if let Some(out) = converted {
                return out;
            }
        }
    }
    img.thumbnail(max_edge, max_edge)
}

struct InflightGuard {
    inflight: Arc<Mutex<HashMap<String, Arc<Notify>>>>,
    key: String,
    notify: Arc<Notify>,
}

impl Drop for InflightGuard {
    fn drop(&mut self) {
        if let Ok(mut map) = self.inflight.lock() {
            map.remove(&self.key);
        }
        self.notify.notify_waiters();
    }
}

fn write_atomic(target: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("建立快取子目錄失敗：{}", e))?;
    }
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp = target.with_file_name(format!(".bicasa_tmp_{}_{}.tmp", std::process::id(), nanos));
    if let Err(e) = fs::write(&tmp, bytes) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("寫入快取暫存檔失敗：{}", e));
    }
    if let Err(e) = fs::rename(&tmp, target) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("提交快取檔案失敗：{}", e));
    }
    Ok(())
}

/// Single-open JPEG loader for thumbnail generation:
/// opens the file ONCE, parses EXIF orientation & embedded thumbnail from the same `BufReader`,
/// and falls back to full decode via `Seek::rewind()` on the same handle if needed.
fn decode_jpeg_single_open_for_thumb(path: &Path, min_edge: u32) -> Result<DynamicImage, String> {
    let file = fs::File::open(path)
        .map_err(|e| format!("Failed to open {}: {}", path.display(), e))?;
    let mut reader = std::io::BufReader::new(file);

    let mut orientation = 1u32;
    let mut embedded: Option<DynamicImage> = None;
    if let Ok(exif) = exif::Reader::new().read_from_container(&mut reader) {
        if let Some(v) = exif
            .get_field(exif::Tag::Orientation, exif::In::PRIMARY)
            .and_then(|f| f.value.get_uint(0))
        {
            orientation = v;
        }
        if let (Some(offset), Some(length)) = (
            exif.get_field(exif::Tag::JPEGInterchangeFormat, exif::In::THUMBNAIL)
                .and_then(|f| f.value.get_uint(0))
                .map(|v| v as usize),
            exif.get_field(exif::Tag::JPEGInterchangeFormatLength, exif::In::THUMBNAIL)
                .and_then(|f| f.value.get_uint(0))
                .map(|v| v as usize),
        ) {
            if length > 0 {
                let buf = exif.buf();
                if let Some(end) = offset.checked_add(length) {
                    if end <= buf.len() {
                        let slice = &buf[offset..end];
                        if let Ok(sz) = imagesize::blob_size(slice) {
                            if (sz.width.max(sz.height) as u32) >= min_edge {
                                embedded =
                                    image::load_from_memory_with_format(slice, ImageFormat::Jpeg)
                                        .ok();
                            }
                        }
                    }
                }
            }
        }
    }

    let decoded = match embedded {
        Some(t) => t,
        None => {
            reader
                .seek(SeekFrom::Start(0))
                .map_err(|e| format!("Failed to rewind {}: {}", path.display(), e))?;
            image::ImageReader::new(reader)
                .with_guessed_format()
                .map_err(|e| format!("Failed to detect format {}: {}", path.display(), e))?
                .decode()
                .map_err(|e| format!("Failed to decode {}: {}", path.display(), e))?
        }
    };

    Ok(apply_orientation(decoded, orientation))
}

/// Decodes any supported image format (built-in, TIFF, RAW, HEIC) into an EXIF-oriented `DynamicImage`.
pub fn decode_full_oriented_image(
    path: &Path,
    ext_lower: &str,
    raw_custom_exe: Option<&str>,
    heic_custom_exe: Option<&str>,
) -> Result<DynamicImage, String> {
    if external::is_raw_ext(ext_lower) {
        let orientation = read_exif_orientation(path);
        let jpeg = external::decode_raw_preview_bytes(path, raw_custom_exe)?;
        let decoded = image::load_from_memory(&jpeg)
            .map_err(|e| format!("無法解析 RAW 預覽圖：{}", e))?;
        return Ok(apply_orientation(decoded, orientation));
    }
    if external::is_heic_ext(ext_lower) {
        let orientation = read_exif_orientation(path);
        let jpeg = external::decode_heic_to_jpeg_bytes(path, heic_custom_exe)?;
        let decoded = image::load_from_memory(&jpeg)
            .map_err(|e| format!("無法解析 HEIC 預覽圖：{}", e))?;
        return Ok(apply_orientation(decoded, orientation));
    }

    // Built-in formats: SINGLE File::open -> EXIF orientation -> Seek::rewind -> full decode
    let file = fs::File::open(path)
        .map_err(|e| format!("無法開啟影像 {}：{}", path.display(), e))?;
    let mut reader = std::io::BufReader::new(file);
    let orientation = read_exif_orientation_from_reader(&mut reader);
    reader
        .seek(SeekFrom::Start(0))
        .map_err(|e| format!("無法重設影像讀取位置 {}：{}", path.display(), e))?;
    let decoded = image::ImageReader::new(reader)
        .with_guessed_format()
        .map_err(|e| format!("無法辨識影像格式 {}：{}", path.display(), e))?
        .decode()
        .map_err(|e| format!("無法解碼影像 {}：{}", path.display(), e))?;
    Ok(apply_orientation(decoded, orientation))
}

#[allow(clippy::too_many_arguments)]
pub async fn get_or_generate_thumb(
    state: Arc<AppState>,
    full_path: String,
    ext_lower: String,
    media_type: String,
    mtime: i64,
    size: i64,
    target_px: u32,
    priority: u32,
    recipe_json: Option<String>,
    ffmpeg_exe: Option<PathBuf>,
    raw_custom_exe: Option<String>,
    heic_custom_exe: Option<String>,
) -> Result<Vec<u8>, String> {
    let clamped = target_px.clamp(128, 1024);
    let cache_dir = state.current_cache_dir();
    let hash = media_cache_hash(&full_path, mtime, size);
    let recipe_tag = recipe_json.as_deref().map(short_recipe_hash);
    let out_path = thumb_path(&cache_dir, &hash, clamped, recipe_tag.as_deref());

    if let Ok(bytes) = tokio::fs::read(&out_path).await {
        spawn_touch_if_stale(out_path);
        return Ok(bytes);
    }

    let inflight_key = format!(
        "{}_{}_{}",
        hash,
        recipe_tag.as_deref().unwrap_or("raw"),
        clamped
    );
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
            spawn_touch_if_stale(out_path);
            return Ok(bytes);
        }
    }

    let _inflight_guard = is_leader.then(|| InflightGuard {
        inflight: state.thumb_inflight.clone(),
        key: inflight_key.clone(),
        notify: notify.clone(),
    });

    let effective_prio = priority.max(IO_PRIO_THUMB_BASE);
    let _permit = state.io_budget.acquire_async(&full_path, effective_prio).await;

    if let Ok(bytes) = tokio::fs::read(&out_path).await {
        spawn_touch_if_stale(out_path);
        return Ok(bytes);
    }

    let fp = full_path.clone();
    let op = out_path.clone();
    let result = tokio::task::spawn_blocking(move || -> Result<(Vec<u8>, bool), String> {
        let path = Path::new(&fp);

        let mut oriented = if media_type == "video" {
            let Some(ref ff) = ffmpeg_exe else {
                return Err("FFmpeg 未安裝或未啟用".to_string());
            };
            let frame_jpg = external::extract_video_frame_jpeg(ff, path, clamped.max(480))?;
            image::load_from_memory(&frame_jpg)
                .map_err(|e| format!("解析影片縮圖失敗：{}", e))?
        } else if recipe_json.is_none() && matches!(ext_lower.as_str(), ".jpg" | ".jpeg") {
            decode_jpeg_single_open_for_thumb(path, clamped.min(300))?
        } else {
            decode_full_oriented_image(
                path,
                &ext_lower,
                raw_custom_exe.as_deref(),
                heic_custom_exe.as_deref(),
            )?
        };

        if let Some(ref rjson) = recipe_json {
            if let Ok(params) = crop::parse_crop_params(rjson) {
                oriented = CropPlugin::apply_typed(oriented, &params);
            }
        }

        let resized = resize_to_max_edge(oriented, clamped);
        let encode_webp = |encoder: webp::Encoder<'_>| -> Vec<u8> {
            if let Ok(mut cfg) = webp::WebPConfig::new() {
                cfg.quality = 80.0;
                cfg.method = 1;
                match encoder.encode_advanced(&cfg) {
                    Ok(mem) => mem.to_vec(),
                    Err(_) => encoder.encode(80.0).to_vec(),
                }
            } else {
                encoder.encode(80.0).to_vec()
            }
        };
        let bytes = if resized.color().has_alpha() {
            let rgba = resized.to_rgba8();
            let (w, h) = rgba.dimensions();
            encode_webp(webp::Encoder::from_rgba(&rgba, w, h))
        } else {
            let rgb = resized.to_rgb8();
            let (w, h) = rgb.dimensions();
            encode_webp(webp::Encoder::from_rgb(&rgb, w, h))
        };

        let cached = write_atomic(&op, &bytes).is_ok();
        Ok((bytes, cached))
    })
    .await
    .map_err(|e| e.to_string())?;

    match result {
        Ok((bytes, cached)) => {
            if cached {
                record_cache_write(&state, bytes.len() as u64);
            }
            Ok(bytes)
        }
        Err(e) => Err(e),
    }
}

/// Renders & caches high-res JPEG preview for TIFF, RAW, HEIC, or images with an active CropRecipe.
#[allow(clippy::too_many_arguments)]
pub async fn get_or_generate_image_preview(
    state: Arc<AppState>,
    full_path: String,
    ext_lower: String,
    mtime: i64,
    size: i64,
    recipe_json: Option<String>,
    raw_custom_exe: Option<String>,
    heic_custom_exe: Option<String>,
) -> Result<Vec<u8>, String> {
    let cache_dir = state.current_cache_dir();
    let hash = media_cache_hash(&full_path, mtime, size);
    let recipe_tag = recipe_json.as_deref().map(short_recipe_hash);
    let out_path = preview_path(&cache_dir, &hash, recipe_tag.as_deref());

    if let Ok(bytes) = tokio::fs::read(&out_path).await {
        spawn_touch_if_stale(out_path);
        return Ok(bytes);
    }

    // Lightbox previews always jump to the front of the queue (IO_PRIO_FOREGROUND)
    let _permit = state
        .io_budget
        .acquire_async(&full_path, IO_PRIO_FOREGROUND)
        .await;

    let fp = full_path.clone();
    let op = out_path.clone();
    let res = tokio::task::spawn_blocking(move || -> Result<(Vec<u8>, bool), String> {
        let path = Path::new(&fp);
        let mut oriented = decode_full_oriented_image(
            path,
            &ext_lower,
            raw_custom_exe.as_deref(),
            heic_custom_exe.as_deref(),
        )?;

        if let Some(ref rjson) = recipe_json {
            if let Ok(params) = crop::parse_crop_params(rjson) {
                oriented = CropPlugin::apply_typed(oriented, &params);
            }
        }

        let resized = resize_to_max_edge(oriented, 2560);
        let rgb = resized.to_rgb8();

        let mut cursor = Cursor::new(Vec::new());
        let encoder = JpegEncoder::new_with_quality(&mut cursor, 90);
        rgb.write_with_encoder(encoder)
            .map_err(|e| format!("Failed to encode preview: {}", e))?;
        let bytes = cursor.into_inner();
        let cached = write_atomic(&op, &bytes).is_ok();
        Ok((bytes, cached))
    })
    .await
    .map_err(|e| e.to_string())?;
    match res {
        Ok((bytes, cached)) => {
            if cached {
                record_cache_write(&state, bytes.len() as u64);
            }
            Ok(bytes)
        }
        Err(e) => Err(e),
    }
}

/// Ensures a browser-playable MP4 stream exists in cache for legacy video formats (.avi/.wmv/.mkv/.mts/.mov)
/// or codecs incompatible with WebView2 (e.g. HEVC 10-bit). Deduplicates concurrent Range requests.
pub async fn get_or_transcode_video_stream(
    state: Arc<AppState>,
    full_path: String,
    mtime: i64,
    size: i64,
    ffmpeg_exe: PathBuf,
) -> Result<PathBuf, String> {
    let cache_dir = state.current_cache_dir();
    let hash = media_cache_hash(&full_path, mtime, size);
    let out_mp4 = video_cache_path(&cache_dir, &hash);

    if out_mp4.is_file() {
        spawn_touch_if_stale(out_mp4.clone());
        return Ok(out_mp4);
    }

    let inflight_key = format!("video_{}", hash);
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
        if out_mp4.is_file() {
            spawn_touch_if_stale(out_mp4.clone());
            return Ok(out_mp4);
        }
    }

    let _inflight_guard = is_leader.then(|| InflightGuard {
        inflight: state.thumb_inflight.clone(),
        key: inflight_key.clone(),
        notify: notify.clone(),
    });

    let _permit = state
        .io_budget
        .acquire_async(&full_path, IO_PRIO_FOREGROUND)
        .await;
    if out_mp4.is_file() {
        spawn_touch_if_stale(out_mp4.clone());
        return Ok(out_mp4);
    }

    let cancel_flag = state.register_transcode_cancel();
    let cancel_clone = cancel_flag.clone();
    // Acquire active-transcode guard BEFORE spawning so window close cannot observe count == 0 in the dispatch gap
    let active_guard = state.enter_active_transcode();
    let op = out_mp4.clone();
    let res = tokio::task::spawn_blocking(move || {
        let _active_guard = active_guard;
        external::transcode_video_to_mp4(
            &ffmpeg_exe,
            Path::new(&full_path),
            &op,
            Some(&cancel_clone),
        )
    })
    .await
    .map_err(|e| e.to_string())
    .and_then(|inner| inner);

    state.unregister_transcode_cancel(&cancel_flag);
    res?;
    if let Ok(meta) = out_mp4.metadata() {
        record_cache_write(&state, meta.len());
    }
    Ok(out_mp4)
}

pub fn build_drag_preview_png(cache_dir: &Path, full_path: &str, mtime: i64, size: i64) -> Vec<u8> {
    let hash = media_cache_hash(full_path, mtime, size);
    let cached_thumb = thumb_path(cache_dir, &hash, 384, None);
    if let Ok(bytes) = fs::read(&cached_thumb) {
        if let Ok(img) = image::load_from_memory(&bytes) {
            let resized = resize_to_max_edge(img, 112);
            let mut cursor = Cursor::new(Vec::new());
            if resized.write_to(&mut cursor, ImageFormat::Png).is_ok() {
                return cursor.into_inner();
            }
        }
    }
    include_bytes!("../../icons/128x128.png").to_vec()
}

/// 3x5 bitmap glyphs for crisp dependency-free count pills inside multi-drag previews.
fn digit_glyph_3x5(ch: char) -> [u8; 5] {
    match ch {
        '0' => [0b111, 0b101, 0b101, 0b101, 0b111],
        '1' => [0b010, 0b110, 0b010, 0b010, 0b111],
        '2' => [0b111, 0b001, 0b111, 0b100, 0b111],
        '3' => [0b111, 0b001, 0b111, 0b001, 0b111],
        '4' => [0b101, 0b101, 0b111, 0b001, 0b001],
        '5' => [0b111, 0b100, 0b111, 0b001, 0b111],
        '6' => [0b111, 0b100, 0b111, 0b101, 0b111],
        '7' => [0b111, 0b001, 0b010, 0b010, 0b010],
        '8' => [0b111, 0b101, 0b111, 0b101, 0b111],
        '9' => [0b111, 0b101, 0b111, 0b001, 0b111],
        '+' => [0b000, 0b010, 0b111, 0b010, 0b000],
        _ => [0b000, 0b000, 0b000, 0b000, 0b000],
    }
}

fn fill_rounded_rect(
    canvas: &mut image::RgbaImage,
    x0: i32,
    y0: i32,
    w: i32,
    h: i32,
    radius: i32,
    color: image::Rgba<u8>,
) {
    let cw = canvas.width() as i32;
    let ch = canvas.height() as i32;
    let r = radius.max(0).min(w / 2).min(h / 2);
    let r2 = (r as f32) * (r as f32);
    for dy in 0..h {
        let py = y0 + dy;
        if py < 0 || py >= ch {
            continue;
        }
        for dx in 0..w {
            let px = x0 + dx;
            if px < 0 || px >= cw {
                continue;
            }
            let cx = if dx < r {
                r - dx
            } else if dx >= w - r {
                dx - (w - r - 1)
            } else {
                0
            };
            let cy = if dy < r {
                r - dy
            } else if dy >= h - r {
                dy - (h - r - 1)
            } else {
                0
            };
            if cx > 0 && cy > 0 && (cx * cx + cy * cy) as f32 > r2 {
                continue;
            }
            let dst = canvas.get_pixel_mut(px as u32, py as u32);
            let src_a = color[3] as f32 / 255.0;
            let inv_a = 1.0 - src_a;
            dst[0] = (color[0] as f32 * src_a + dst[0] as f32 * inv_a).round() as u8;
            dst[1] = (color[1] as f32 * src_a + dst[1] as f32 * inv_a).round() as u8;
            dst[2] = (color[2] as f32 * src_a + dst[2] as f32 * inv_a).round() as u8;
            dst[3] = ((src_a + (dst[3] as f32 / 255.0) * inv_a) * 255.0).round() as u8;
        }
    }
}

fn draw_card_border(
    canvas: &mut image::RgbaImage,
    x0: i32,
    y0: i32,
    w: i32,
    h: i32,
    fill: image::Rgba<u8>,
    border: image::Rgba<u8>,
) {
    fill_rounded_rect(canvas, x0, y0, w, h, 6, border);
    fill_rounded_rect(canvas, x0 + 1, y0 + 1, w - 2, h - 2, 5, fill);
}

/// Builds a compact stacked-card PNG preview for dragging 1 or more files.
/// For `count >= 2`, draws 1–2 parallel offset backing cards (`+4, +4`) and a
/// top-right rounded pill in `accent_rgb` with dark stroke and bold white count digits.
pub fn build_multi_drag_preview_png(
    cache_dir: &Path,
    full_path: &str,
    mtime: i64,
    size: i64,
    count: usize,
    accent_rgb: [u8; 3],
) -> Vec<u8> {
    if count <= 1 {
        return build_drag_preview_png(cache_dir, full_path, mtime, size);
    }

    let hash = media_cache_hash(full_path, mtime, size);
    let cached_thumb = thumb_path(cache_dir, &hash, 384, None);
    let base_img = fs::read(&cached_thumb)
        .ok()
        .and_then(|bytes| image::load_from_memory(&bytes).ok())
        .or_else(|| image::load_from_memory(include_bytes!("../../icons/128x128.png")).ok())
        .map(|img| resize_to_max_edge(img, 92))
        .unwrap_or_else(|| {
            image::DynamicImage::ImageRgba8(image::RgbaImage::from_pixel(
                92,
                68,
                image::Rgba([45, 42, 39, 255]),
            ))
        });

    let thumb = base_img.to_rgba8();
    let (tw, th) = thumb.dimensions();
    let layers = if count >= 3 { 2 } else { 1 };
    let pad_top = 10u32;
    let pad_right = 14u32;
    let pad_left = 4u32;
    let pad_bottom = 4u32;
    let offset = 4i32;

    let canvas_w = pad_left + tw + (layers as u32 * offset as u32) + pad_right;
    let canvas_h = pad_top + th + (layers as u32 * offset as u32) + pad_bottom;
    let mut canvas = image::RgbaImage::from_pixel(canvas_w, canvas_h, image::Rgba([0, 0, 0, 0]));

    let front_x = pad_left as i32;
    let front_y = pad_top as i32;

    // Backing cards parallel offset (+4, +4)
    for i in (1..=layers).rev() {
        let bx = front_x + i * offset;
        let by = front_y + i * offset;
        let shade = if i == 2 { 52 } else { 68 };
        draw_card_border(
            &mut canvas,
            bx,
            by,
            tw as i32,
            th as i32,
            image::Rgba([shade, shade - 3, shade - 6, 235]),
            image::Rgba([18, 17, 16, 220]),
        );
    }

    // Front card soft frame + thumbnail
    fill_rounded_rect(
        &mut canvas,
        front_x - 1,
        front_y - 1,
        tw as i32 + 2,
        th as i32 + 2,
        5,
        image::Rgba([255, 255, 255, 90]),
    );
    image::imageops::overlay(&mut canvas, &thumb, front_x as i64, front_y as i64);

    // Count pill badge at top-right of front card
    let label = if count > 999 {
        "999+".to_string()
    } else {
        count.to_string()
    };
    let scale = 2i32;
    let glyph_w = 3 * scale;
    let glyph_h = 5 * scale;
    let gap = scale;
    let chars: Vec<char> = label.chars().collect();
    let text_w = chars.len() as i32 * glyph_w + (chars.len().saturating_sub(1) as i32) * gap;
    let pill_w = (text_w + 12).max(22);
    let pill_h = glyph_h + 8;
    let pill_x = (front_x + tw as i32 + 6 - pill_w / 2).clamp(2, canvas_w as i32 - pill_w - 2);
    let pill_y = (front_y - 6).max(2);

    // Outer dark stroke + accent fill
    fill_rounded_rect(
        &mut canvas,
        pill_x - 2,
        pill_y - 2,
        pill_w + 4,
        pill_h + 4,
        (pill_h + 4) / 2,
        image::Rgba([15, 14, 13, 235]),
    );
    fill_rounded_rect(
        &mut canvas,
        pill_x,
        pill_y,
        pill_w,
        pill_h,
        pill_h / 2,
        image::Rgba([accent_rgb[0], accent_rgb[1], accent_rgb[2], 255]),
    );

    // Crisp white bitmap digits
    let start_x = pill_x + (pill_w - text_w) / 2;
    let start_y = pill_y + (pill_h - glyph_h) / 2;
    for (ci, ch) in chars.iter().enumerate() {
        let rows = digit_glyph_3x5(*ch);
        let gx = start_x + ci as i32 * (glyph_w + gap);
        for (ry, bits) in rows.iter().enumerate() {
            for rx in 0..3 {
                if (bits & (1 << (2 - rx))) != 0 {
                    for sy in 0..scale {
                        for sx in 0..scale {
                            let px = gx + rx * scale + sx;
                            let py = start_y + ry as i32 * scale + sy;
                            if px >= 0
                                && py >= 0
                                && (px as u32) < canvas.width()
                                && (py as u32) < canvas.height()
                            {
                                canvas.put_pixel(
                                    px as u32,
                                    py as u32,
                                    image::Rgba([255, 255, 255, 255]),
                                );
                            }
                        }
                    }
                }
            }
        }
    }

    let mut cursor = Cursor::new(Vec::new());
    if image::DynamicImage::ImageRgba8(canvas)
        .write_to(&mut cursor, ImageFormat::Png)
        .is_ok()
    {
        return cursor.into_inner();
    }
    build_drag_preview_png(cache_dir, full_path, mtime, size)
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

fn clear_cache_subdir_recursive(dir: &Path, freed_bytes: &mut u64) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        let path = entry.path();
        if ft.is_dir() {
            clear_cache_subdir_recursive(&path, freed_bytes);
            // Only removes empty subdirectories; non-Bicasa files keep their folder intact.
            let _ = fs::remove_dir(&path);
        } else if ft.is_file() && is_bicasa_cache_file(&path) {
            let len = entry.metadata().map(|m| m.len()).unwrap_or(0);
            if fs::remove_file(&path).is_ok() {
                *freed_bytes = freed_bytes.saturating_add(len);
            }
        }
    }
}

pub fn clear_cache_dir(cache_dir: &Path) -> u64 {
    if !cache_dir.join(CACHE_MARKER_FILE).is_file() {
        return 0;
    }
    let mut freed_bytes = 0u64;
    for sub in ["thumbs", "previews"] {
        let target = cache_dir.join(sub);
        if target.is_dir() {
            clear_cache_subdir_recursive(&target, &mut freed_bytes);
        }
        let _ = fs::create_dir_all(&target);
    }
    freed_bytes
}

struct PruneFlagGuard(Arc<std::sync::atomic::AtomicBool>);

impl Drop for PruneFlagGuard {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

fn collect_prune_candidates(
    dir: &Path,
    now: SystemTime,
    total_bytes: &mut u64,
    candidates: &mut Vec<(SystemTime, u64, PathBuf)>,
) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        let path = entry.path();
        if ft.is_dir() {
            collect_prune_candidates(&path, now, total_bytes, candidates);
        } else if ft.is_file() {
            if is_temp_cache_file(&path) || !is_bicasa_cache_file(&path) {
                continue;
            }
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            let len = meta.len();
            *total_bytes = total_bytes.saturating_add(len);

            let modified = meta.modified().unwrap_or(now);
            let is_too_recent = now
                .duration_since(modified)
                .map(|age| age < PRUNE_MIN_FILE_AGE)
                .unwrap_or(true);
            if !is_too_recent {
                candidates.push((modified, len, path));
            }
        }
    }
}

/// Evicts least-recently-used cache files (by `mtime`, skipping temps, non-Bicasa files,
/// & files modified < 60s ago) down to 85% of `limit_bytes` whenever total cache size exceeds `limit_bytes`.
pub fn prune_cache_dir(cache_dir: &Path, limit_bytes: u64) -> PruneResult {
    if !cache_dir.join(CACHE_MARKER_FILE).is_file() {
        return PruneResult::default();
    }
    let now = SystemTime::now();
    let mut total_bytes = 0u64;
    let mut candidates = Vec::new();
    for sub in ["thumbs", "previews"] {
        collect_prune_candidates(&cache_dir.join(sub), now, &mut total_bytes, &mut candidates);
    }

    if total_bytes <= limit_bytes {
        return PruneResult {
            deleted_files: 0,
            freed_bytes: 0,
            remaining_bytes: total_bytes,
        };
    }

    let target_bytes = ((limit_bytes as f64) * PRUNE_TARGET_RATIO).floor() as u64;
    candidates.sort_by_key(|(mtime, _, _)| *mtime);

    let mut remaining = total_bytes;
    let mut deleted_files = 0u64;
    let mut freed_bytes = 0u64;

    for (_, len, path) in candidates {
        if remaining <= target_bytes {
            break;
        }
        if fs::remove_file(&path).is_ok() {
            remaining = remaining.saturating_sub(len);
            freed_bytes = freed_bytes.saturating_add(len);
            deleted_files += 1;
        }
    }

    PruneResult {
        deleted_files,
        freed_bytes,
        remaining_bytes: remaining,
    }
}

/// Non-blocking, reentrancy-guarded LRU prune runner.
pub fn spawn_cache_prune(state: Arc<AppState>, app: Option<AppHandle>) {
    if state.storage_migration_running.load(Ordering::SeqCst) {
        return;
    }
    if state
        .cache_prune_running
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return;
    }
    if state.storage_migration_running.load(Ordering::SeqCst) {
        state.cache_prune_running.store(false, Ordering::SeqCst);
        return;
    }

    let guard_flag = state.cache_prune_running.clone();
    std::thread::spawn(move || {
        let _guard = PruneFlagGuard(guard_flag);
        if state.storage_migration_running.load(Ordering::SeqCst) {
            return;
        }
        let limit_gb = state.cache_limit_gb.load(Ordering::SeqCst).clamp(1, 256);
        let limit_bytes = limit_gb.saturating_mul(1024 * 1024 * 1024);
        let cache_dir = state.current_cache_dir();
        let res = prune_cache_dir(&cache_dir, limit_bytes);
        if res.deleted_files > 0 {
            if let Some(app_handle) = app {
                let _ = app_handle.emit("cache-pruned", res);
            }
        }
    });
}

/// Records newly written cache bytes and schedules a background prune every 50 MB or 200 files.
pub fn record_cache_write(state: &Arc<AppState>, bytes_written: u64) {
    let new_bytes = state
        .cache_bytes_written_since_prune
        .fetch_add(bytes_written, Ordering::Relaxed)
        .saturating_add(bytes_written);
    let new_files = state
        .cache_files_written_since_prune
        .fetch_add(1, Ordering::Relaxed)
        .saturating_add(1);

    if new_bytes >= PRUNE_WRITE_BYTES_THRESHOLD || new_files >= PRUNE_WRITE_FILES_THRESHOLD {
        state
            .cache_bytes_written_since_prune
            .store(0, Ordering::Relaxed);
        state
            .cache_files_written_since_prune
            .store(0, Ordering::Relaxed);
        spawn_cache_prune(state.clone(), None);
    }
}

#[cfg(test)]
fn migrate_subdir_recursive(
    src_root: &Path,
    src_dir: &Path,
    dst_root: &Path,
    moved_files: &mut u64,
    moved_bytes: &mut u64,
) -> Result<(), String> {
    let entries = fs::read_dir(src_dir)
        .map_err(|e| format!("無法讀取來源快取目錄 {}：{}", src_dir.display(), e))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("遍歷來源快取目錄失敗：{}", e))?;
        let ft = entry
            .file_type()
            .map_err(|e| format!("讀取快取項目類型失敗：{}", e))?;
        let src_path = entry.path();
        if ft.is_dir() {
            migrate_subdir_recursive(src_root, &src_path, dst_root, moved_files, moved_bytes)?;
            let _ = fs::remove_dir(&src_path);
        } else if ft.is_file() {
            if is_temp_cache_file(&src_path) {
                continue;
            }
            let rel = src_path
                .strip_prefix(src_root)
                .map_err(|e| format!("無法計算快取相對路徑：{}", e))?;
            let dst_path = dst_root.join(rel);
            if dst_path.exists() {
                continue;
            }
            if let Some(parent) = dst_path.parent() {
                fs::create_dir_all(parent)
                    .map_err(|e| format!("無法建立目標快取子目錄：{}", e))?;
            }
            let len = entry.metadata().map(|m| m.len()).unwrap_or(0);

            if fs::rename(&src_path, &dst_path).is_err() {
                let nanos = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map(|d| d.as_nanos())
                    .unwrap_or(0);
                let tmp_dst = dst_path.with_file_name(format!(
                    ".bicasa_tmp_{}_{}.mig",
                    std::process::id(),
                    nanos
                ));
                let copy_res = (|| -> Result<(), String> {
                    let mut src_file = fs::File::open(&src_path)
                        .map_err(|e| format!("開啟來源快取檔失敗：{}", e))?;
                    let mut tmp_file = fs::File::create(&tmp_dst)
                        .map_err(|e| format!("建立暫存快取檔失敗：{}", e))?;
                    let copied = std::io::copy(&mut src_file, &mut tmp_file)
                        .map_err(|e| format!("跨磁碟複製快取失敗：{}", e))?;
                    tmp_file
                        .sync_all()
                        .map_err(|e| format!("同步暫存快取檔失敗：{}", e))?;
                    drop(tmp_file);
                    let dst_len = fs::metadata(&tmp_dst)
                        .map_err(|e| format!("讀取暫存快取檔資訊失敗：{}", e))?
                        .len();
                    if copied != len || dst_len != len {
                        return Err(format!(
                            "跨磁碟複製快取大小不符（來源 {}，目標 {}）",
                            len, dst_len
                        ));
                    }
                    Ok(())
                })();
                if let Err(e) = copy_res {
                    let _ = fs::remove_file(&tmp_dst);
                    return Err(format!("{}（來源已保留）", e));
                }
                if let Err(e) = fs::rename(&tmp_dst, &dst_path) {
                    let _ = fs::remove_file(&tmp_dst);
                    return Err(format!("完成跨磁碟搬移失敗（來源已保留）：{}", e));
                }
                fs::remove_file(&src_path)
                    .map_err(|e| format!("刪除來源快取檔失敗（目標已寫入）：{}", e))?;
            }

            *moved_files += 1;
            *moved_bytes = moved_bytes.saturating_add(len);
        }
    }
    Ok(())
}

/// Strips Windows verbatim prefixes (`\\?\UNC\` or `\\?\`) while preserving original case.
pub fn strip_verbatim_prefix(p: &Path) -> PathBuf {
    let s = p.to_string_lossy();
    if let Some(unc) = s.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{}", unc))
    } else if let Some(stripped) = s.strip_prefix(r"\\?\") {
        PathBuf::from(stripped)
    } else {
        p.to_path_buf()
    }
}

pub fn normalize_path_for_compare(p: &Path) -> PathBuf {
    use std::path::Component;

    let abs = if p.is_absolute() {
        p.to_path_buf()
    } else {
        std::env::current_dir()
            .map(|cwd| cwd.join(p))
            .unwrap_or_else(|_| p.to_path_buf())
    };

    let mut existing = abs.as_path();
    let mut tail: Vec<std::ffi::OsString> = Vec::new();
    while !existing.exists() {
        if let Some(name) = existing.file_name() {
            tail.push(name.to_os_string());
        } else {
            break;
        }
        match existing.parent() {
            Some(parent) => existing = parent,
            None => break,
        }
    }

    let mut joined = fs::canonicalize(existing).unwrap_or_else(|_| existing.to_path_buf());
    for seg in tail.into_iter().rev() {
        joined.push(seg);
    }

    let mut cleaned = PathBuf::new();
    for comp in joined.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                cleaned.pop();
            }
            other => cleaned.push(other.as_os_str()),
        }
    }

    let mut s = cleaned.to_string_lossy().replace('/', "\\");
    if let Some(unc) = s.strip_prefix(r"\\?\UNC\") {
        s = format!(r"\\{}", unc);
    } else if let Some(stripped) = s.strip_prefix(r"\\?\") {
        s = stripped.to_string();
    }
    #[cfg(target_os = "windows")]
    {
        s = s.to_lowercase();
    }
    PathBuf::from(s)
}

#[cfg(target_os = "windows")]
fn windows_file_identity(path: &Path) -> Option<(u32, u32, u32)> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
    };

    let file = fs::File::open(path).ok()?;
    let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
    let ok = unsafe { GetFileInformationByHandle(file.as_raw_handle() as _, &mut info) };
    if ok == 0 {
        return None;
    }
    if info.dwVolumeSerialNumber == 0 && info.nFileIndexHigh == 0 && info.nFileIndexLow == 0 {
        return None;
    }
    Some((
        info.dwVolumeSerialNumber,
        info.nFileIndexHigh,
        info.nFileIndexLow,
    ))
}

pub fn paths_refer_to_same_file(a: &Path, b: &Path) -> bool {
    if normalize_path_for_compare(a) == normalize_path_for_compare(b) {
        return true;
    }
    #[cfg(target_os = "windows")]
    {
        if let (Some(id_a), Some(id_b)) = (windows_file_identity(a), windows_file_identity(b)) {
            return id_a == id_b;
        }
    }
    false
}

pub(crate) fn is_windows_system_dir(target_norm: &Path) -> bool {
    for env_key in ["SystemRoot", "ProgramFiles", "ProgramFiles(x86)", "ProgramData"] {
        if let Ok(val) = std::env::var(env_key) {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                let sys_norm = normalize_path_for_compare(Path::new(trimmed));
                if target_norm == sys_norm || target_norm.starts_with(&sys_norm) {
                    return true;
                }
            }
        }
    }
    if let Some(first_normal) = target_norm.components().find_map(|c| match c {
        std::path::Component::Normal(name) => name.to_str().map(|s| s.to_lowercase()),
        _ => None,
    }) {
        if matches!(
            first_normal.as_str(),
            "windows" | "program files" | "program files (x86)" | "programdata"
        ) {
            return true;
        }
    }
    false
}

/// Validates that `from` and `to` do not nest or overlap — even before `to` exists on disk.
#[cfg(test)]
pub fn validate_cache_dir_transition(from: &Path, to: &Path) -> Result<(), String> {
    let from_norm = normalize_path_for_compare(from);
    let to_norm = normalize_path_for_compare(to);
    if from_norm == to_norm {
        return Ok(());
    }
    if to_norm.starts_with(&from_norm) || from_norm.starts_with(&to_norm) {
        return Err("目標快取目錄不能位於原快取目錄內（或與其巢狀重疊）".to_string());
    }
    Ok(())
}

/// Comprehensive safety check before changing cache directory (must run BEFORE creating subdirs).
#[cfg(test)]
pub fn validate_custom_cache_dir(
    old_dir: &Path,
    target: &Path,
    library_roots: &[String],
) -> Result<(), String> {
    validate_cache_dir_transition(old_dir, target)?;

    let target_norm = normalize_path_for_compare(target);

    // Reject drive roots (e.g. C:\, D:\, \\server\share\)
    let has_normal_segment = target_norm
        .components()
        .any(|c| matches!(c, std::path::Component::Normal(_)));
    if target_norm.parent().is_none() || !has_normal_segment {
        return Err("快取目錄不能設為磁碟根目錄，請選擇專屬子資料夾（例如 D:\\BicasaCache）".to_string());
    }

    // Reject Windows system directories
    if is_windows_system_dir(&target_norm) {
        return Err("快取目錄不能設為 Windows 系統或程式目錄，請改選其他專屬子資料夾".to_string());
    }

    // Reject any overlap with configured library roots
    for root in library_roots {
        let root_norm = normalize_path_for_compare(Path::new(root));
        if target_norm == root_norm
            || target_norm.starts_with(&root_norm)
            || root_norm.starts_with(&target_norm)
        {
            return Err("快取目錄不能與圖庫根目錄相同或互為上下層巢狀目錄".to_string());
        }
    }

    // Reject existing non-empty directories that do not carry the Bicasa cache marker
    if target.exists() {
        if !target.is_dir() {
            return Err("指定的快取路徑不是有效的資料夾".to_string());
        }
        let has_marker = target.join(CACHE_MARKER_FILE).is_file();
        if !has_marker {
            let is_non_empty = fs::read_dir(target)
                .map_err(|e| format!("無法讀取目標快取資料夾：{}", e))?
                .next()
                .is_some();
            if is_non_empty {
                return Err(
                    "目標資料夾不是空的且非 Bicasa 快取目錄。為避免誤刪檔案，請改選空資料夾或新建專屬子資料夾（例如 D:\\BicasaCache）"
                        .to_string(),
                );
            }
        }
    }

    Ok(())
}

/// Safely migrates existing cache files from `from` to `to` (same-volume rename or cross-volume copy+delete).
/// Rejects identical or nested paths and never deletes a source file on error.
#[cfg(test)]
pub fn migrate_cache_dir(from: &Path, to: &Path) -> Result<(u64, u64), String> {
    validate_cache_dir_transition(from, to)?;
    if normalize_path_for_compare(from) == normalize_path_for_compare(to) {
        return Ok((0, 0));
    }

    let mut moved_files = 0u64;
    let mut moved_bytes = 0u64;
    for sub in ["thumbs", "previews"] {
        let src_sub = from.join(sub);
        let dst_sub = to.join(sub);
        fs::create_dir_all(&dst_sub)
            .map_err(|e| format!("無法建立目標快取目錄 {}：{}", dst_sub.display(), e))?;
        if src_sub.is_dir() {
            migrate_subdir_recursive(
                &src_sub,
                &src_sub,
                &dst_sub,
                &mut moved_files,
                &mut moved_bytes,
            )?;
        }
    }
    Ok((moved_files, moved_bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_temp_root(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let root = std::env::temp_dir().join(format!(
            "bicasa_cache_test_{}_{}_{}",
            label,
            std::process::id(),
            nanos
        ));
        fs::create_dir_all(root.join("thumbs").join("aa")).unwrap();
        fs::create_dir_all(root.join("previews").join("bb")).unwrap();
        fs::write(root.join(CACHE_MARKER_FILE), b"bicasa-cache-v1\n").unwrap();
        root
    }

    fn fake_thumb_name(id: u64, size: u32) -> String {
        format!("{:040x}_{}.webp", id, size)
    }

    fn fake_preview_name(id: u64) -> String {
        format!("{:040x}_preview.jpg", id)
    }

    fn write_sized_file(path: &Path, size: usize, age_secs: u64) {
        let data = vec![0x42u8; size];
        fs::write(path, data).unwrap();
        let target_time = SystemTime::now() - Duration::from_secs(age_secs);
        let file = OpenOptions::new().write(true).open(path).unwrap();
        file.set_modified(target_time).unwrap();
    }

    #[test]
    fn prune_evicts_over_limit_down_to_85_percent_watermark() {
        let root = make_temp_root("watermark");
        for i in 0..10u64 {
            let p = root.join("thumbs").join("aa").join(fake_thumb_name(i, 384));
            write_sized_file(&p, 100, 10_000 - i * 100);
        }

        let res = prune_cache_dir(&root, 800);
        assert_eq!(res.deleted_files, 4);
        assert_eq!(res.freed_bytes, 400);
        assert!(res.remaining_bytes <= (800.0 * PRUNE_TARGET_RATIO) as u64);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn prune_keeps_recently_touched_and_evicts_oldest_first() {
        let root = make_temp_root("lru_order");
        let oldest = root.join("thumbs").join("aa").join(fake_thumb_name(1, 384));
        let touched = root.join("thumbs").join("aa").join(fake_thumb_name(2, 384));
        let newer = root.join("previews").join("bb").join(fake_preview_name(3));

        write_sized_file(&oldest, 100, 40 * 3600);
        write_sized_file(&touched, 100, 48 * 3600);
        write_sized_file(&newer, 100, 2 * 3600);

        touch_cache_file_if_stale(&touched);

        let res = prune_cache_dir(&root, 250);
        assert_eq!(res.deleted_files, 1);
        assert!(!oldest.exists(), "oldest file should have been evicted");
        assert!(touched.exists(), "recently touched file must be preserved");
        assert!(newer.exists(), "newer file must be preserved");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn prune_skips_temp_files_and_recent_60s_files() {
        let root = make_temp_root("skip_safety");
        let tmp_ext = root.join("thumbs").join("aa").join("writing.tmp");
        let tmp_prefix = root.join("previews").join("bb").join(".bicasa_tmp_123_456.mp4");
        let recent = root.join("thumbs").join("aa").join(fake_thumb_name(10, 384));
        let old = root.join("thumbs").join("aa").join(fake_thumb_name(11, 384));

        write_sized_file(&tmp_ext, 500, 5_000);
        write_sized_file(&tmp_prefix, 500, 5_000);
        write_sized_file(&recent, 200, 5);
        write_sized_file(&old, 200, 5_000);

        let res = prune_cache_dir(&root, 300);
        assert_eq!(res.deleted_files, 1);
        assert!(!old.exists());
        assert!(tmp_ext.exists(), ".tmp file must be skipped");
        assert!(tmp_prefix.exists(), ".bicasa_tmp_* file must be skipped");
        assert!(recent.exists(), "file modified < 60s ago must be skipped");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn prune_lowering_limit_evicts_excess_immediately() {
        let root = make_temp_root("lower_limit");
        for i in 0..5u64 {
            let p = root.join("thumbs").join("aa").join(fake_thumb_name(i + 100, 384));
            write_sized_file(&p, 200, 1_000 + i * 100);
        }
        let res_high = prune_cache_dir(&root, 2000);
        assert_eq!(res_high.deleted_files, 0);
        assert_eq!(res_high.remaining_bytes, 1000);

        let res_low = prune_cache_dir(&root, 500);
        assert_eq!(res_low.deleted_files, 3);
        assert_eq!(res_low.remaining_bytes, 400);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn migrate_cache_dir_moves_files_and_skips_temp() {
        let src = make_temp_root("mig_src");
        let dst = make_temp_root("mig_dst");
        let thumb = src.join("thumbs").join("aa").join("pic.webp");
        let tmp = src.join("thumbs").join("aa").join("temp.tmp");
        write_sized_file(&thumb, 128, 300);
        write_sized_file(&tmp, 64, 300);

        let (moved_files, moved_bytes) = migrate_cache_dir(&src, &dst).unwrap();
        assert_eq!(moved_files, 1);
        assert_eq!(moved_bytes, 128);
        assert!(!thumb.exists());
        assert!(dst.join("thumbs").join("aa").join("pic.webp").exists());
        assert!(tmp.exists(), "temp file must not be migrated");
        assert!(!dst.join("thumbs").join("aa").join("temp.tmp").exists());

        let _ = fs::remove_dir_all(&src);
        let _ = fs::remove_dir_all(&dst);
    }

    #[test]
    fn inflight_guard_cleans_up_on_early_return_and_panic() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();

        rt.block_on(async {
            let map: Arc<Mutex<HashMap<String, Arc<Notify>>>> = Arc::new(Mutex::new(HashMap::new()));
            let key = "thumb_key_panic".to_string();
            let notify = Arc::new(Notify::new());
            map.lock().unwrap().insert(key.clone(), notify.clone());

            let waiter_notify = notify.clone();
            let waiter = tokio::spawn(async move {
                waiter_notify.notified().await;
            });
            tokio::task::yield_now().await;

            // Simulate leader panic while holding InflightGuard
            let map_clone = map.clone();
            let key_clone = key.clone();
            let notify_clone = notify.clone();
            let panic_res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                let _guard = InflightGuard {
                    inflight: map_clone,
                    key: key_clone,
                    notify: notify_clone,
                };
                panic!("simulated worker panic");
            }));
            assert!(panic_res.is_err());

            assert!(
                !map.lock().unwrap().contains_key(&key),
                "InflightGuard must remove key on panic/unwind"
            );
            let woke = tokio::time::timeout(Duration::from_millis(300), waiter).await;
            assert!(woke.is_ok(), "waiter must be notified when InflightGuard drops");
        });
    }

    #[test]
    fn write_atomic_writes_file_without_leaving_temp() {
        let root = make_temp_root("write_atomic");
        let target = root.join("thumbs").join("aa").join("ok.webp");
        write_atomic(&target, b"hello-bicasa-cache").unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"hello-bicasa-cache");

        let leftover_temps: Vec<_> = fs::read_dir(target.parent().unwrap())
            .unwrap()
            .flatten()
            .filter(|e| is_temp_cache_file(&e.path()))
            .collect();
        assert!(leftover_temps.is_empty(), "write_atomic must leave no temp files");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn validate_cache_dir_transition_rejects_nested_nonexistent_target_without_creating_dirs() {
        let root = make_temp_root("validate_nested");
        let nested_new = root.join("thumbs").join("new_sub_cache");
        assert!(!nested_new.exists());

        let err = validate_cache_dir_transition(&root, &nested_new);
        assert!(err.is_err(), "nested target inside source cache must be rejected");
        assert!(!nested_new.exists(), "rejected target must not be created");
        assert!(!nested_new.join("thumbs").exists());
        assert!(!nested_new.join("previews").exists());

        let parent = root.parent().unwrap();
        assert!(
            validate_cache_dir_transition(&root, parent).is_err(),
            "parent containing source cache must be rejected"
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn resize_to_max_edge_preserves_rgba_channels_without_corruption() {
        let mut rgba = image::RgbaImage::new(600, 400);
        for y in 0..400 {
            for x in 0..600 {
                if x < 100 || x >= 500 || y < 80 || y >= 320 {
                    rgba.put_pixel(x, y, image::Rgba([0, 0, 0, 0]));
                } else {
                    rgba.put_pixel(x, y, image::Rgba([20, 140, 240, 255]));
                }
            }
        }
        let out = resize_to_max_edge(DynamicImage::ImageRgba8(rgba), 300);
        assert_eq!(out.dimensions(), (300, 200));
        assert!(out.color().has_alpha(), "RGBA alpha channel must be preserved");
        let out_rgba = out.to_rgba8();
        let corner = out_rgba.get_pixel(5, 5).0;
        let center = out_rgba.get_pixel(150, 100).0;
        assert_eq!(corner[3], 0, "transparent border must stay transparent, got {:?}", corner);
        assert_eq!(center[3], 255, "opaque center must stay opaque, got {:?}", center);
        assert!(
            center[0] < 40 && center[1] > 120 && center[2] > 220,
            "RGB channels must not shift/corrupt, got {:?}",
            center
        );
    }

    #[test]
    fn paths_refer_to_same_file_handles_case_slashes_and_verbatim_prefix() {
        let root = make_temp_root("same_file");
        let orig = root.join("thumbs").join("aa").join("Photo.JPG");
        fs::write(&orig, b"abc").unwrap();

        let alt_slash = PathBuf::from(orig.to_string_lossy().replace('\\', "/"));
        let upper = PathBuf::from(orig.to_string_lossy().to_uppercase());
        let verbatim = PathBuf::from(format!(r"\\?\{}", orig.to_string_lossy()));
        let other = root.join("thumbs").join("aa").join("Other.JPG");

        assert!(paths_refer_to_same_file(&orig, &orig));
        assert!(paths_refer_to_same_file(&orig, &alt_slash));
        assert!(paths_refer_to_same_file(&orig, &verbatim));
        #[cfg(target_os = "windows")]
        assert!(paths_refer_to_same_file(&orig, &upper));
        #[cfg(not(target_os = "windows"))]
        let _ = upper;
        assert!(!paths_refer_to_same_file(&orig, &other));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn validate_custom_cache_dir_rejects_roots_system_library_and_nonempty_unmarked() {
        let old_cache = make_temp_root("custom_old");
        let lib_root = std::env::temp_dir().join(format!(
            "bicasa_lib_overlap_{}_{}",
            std::process::id(),
            SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
        ));
        fs::create_dir_all(&lib_root).unwrap();
        let libs = vec![lib_root.to_string_lossy().to_string()];

        // Drive roots and Windows system dirs
        #[cfg(target_os = "windows")]
        {
            assert!(validate_custom_cache_dir(&old_cache, Path::new(r"C:\"), &libs).is_err());
            assert!(validate_custom_cache_dir(&old_cache, Path::new(r"D:\"), &libs).is_err());
            assert!(validate_custom_cache_dir(&old_cache, Path::new(r"C:\Windows"), &libs).is_err());
            assert!(validate_custom_cache_dir(&old_cache, Path::new(r"C:\Program Files\TestCache"), &libs).is_err());
        }

        // Library overlap: identical, child, and parent
        assert!(validate_custom_cache_dir(&old_cache, &lib_root, &libs).is_err());
        assert!(validate_custom_cache_dir(&old_cache, &lib_root.join("cache"), &libs).is_err());
        assert!(validate_custom_cache_dir(&old_cache, lib_root.parent().unwrap(), &libs).is_err());

        // Non-empty unmarked dir must be rejected
        let unmarked = std::env::temp_dir().join(format!(
            "bicasa_unmarked_{}_{}",
            std::process::id(),
            SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
        ));
        fs::create_dir_all(&unmarked).unwrap();
        fs::write(unmarked.join("family.jpg"), b"precious").unwrap();
        assert!(validate_custom_cache_dir(&old_cache, &unmarked, &libs).is_err());

        // Empty dir and marked dir must be accepted
        let empty_dir = std::env::temp_dir().join(format!(
            "bicasa_empty_{}_{}",
            std::process::id(),
            SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
        ));
        fs::create_dir_all(&empty_dir).unwrap();
        assert!(validate_custom_cache_dir(&old_cache, &empty_dir, &libs).is_ok());

        fs::write(unmarked.join(CACHE_MARKER_FILE), b"bicasa-cache-v1\n").unwrap();
        assert!(validate_custom_cache_dir(&old_cache, &unmarked, &libs).is_ok());

        let _ = fs::remove_dir_all(&old_cache);
        let _ = fs::remove_dir_all(&lib_root);
        let _ = fs::remove_dir_all(&unmarked);
        let _ = fs::remove_dir_all(&empty_dir);
    }

    #[test]
    fn clear_and_prune_only_delete_bicasa_files_inside_marked_dir() {
        let root = make_temp_root("whitelist");
        let valid_thumb = root.join("thumbs").join("aa").join(fake_thumb_name(1, 384));
        let valid_edited = root
            .join("thumbs")
            .join("aa")
            .join(format!("{:040x}_ed_{:08x}_384.webp", 2u64, 0xdeadbeefu32));
        let valid_preview = root.join("previews").join("bb").join(fake_preview_name(3));
        let valid_stream = root
            .join("previews")
            .join("bb")
            .join(format!("{:040x}_stream.mp4", 4u64));
        let user_thumb_file = root.join("thumbs").join("aa").join("family.jpg");
        let user_preview_file = root.join("previews").join("bb").join("family.jpg");

        write_sized_file(&valid_thumb, 300, 3_000);
        write_sized_file(&valid_edited, 300, 2_500);
        write_sized_file(&valid_preview, 300, 2_000);
        write_sized_file(&valid_stream, 300, 1_500);
        write_sized_file(&user_thumb_file, 500, 9_000);
        write_sized_file(&user_preview_file, 500, 9_000);

        // Without marker file, neither prune nor clear may delete anything
        fs::remove_file(root.join(CACHE_MARKER_FILE)).unwrap();
        let blocked_prune = prune_cache_dir(&root, 100);
        assert_eq!(blocked_prune.deleted_files, 0);
        assert_eq!(clear_cache_dir(&root), 0);
        assert!(valid_thumb.exists());
        assert!(user_thumb_file.exists());

        // Restore marker: prune deletes only old valid cache files and keeps family.jpg
        fs::write(root.join(CACHE_MARKER_FILE), b"bicasa-cache-v1\n").unwrap();
        let prune_res = prune_cache_dir(&root, 600);
        assert!(prune_res.deleted_files >= 2);
        assert!(!valid_thumb.exists());
        assert!(user_thumb_file.exists(), "prune must preserve non-Bicasa file in thumbs/");
        assert!(user_preview_file.exists(), "prune must preserve non-Bicasa file in previews/");

        // Clear removes remaining valid Bicasa files and still preserves family.jpg
        let freed = clear_cache_dir(&root);
        assert!(freed > 0);
        assert!(!valid_edited.exists());
        assert!(!valid_preview.exists());
        assert!(!valid_stream.exists());
        assert!(user_thumb_file.exists(), "clear must preserve non-Bicasa file in thumbs/");
        assert!(user_preview_file.exists(), "clear must preserve non-Bicasa file in previews/");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn clear_and_prune_never_touch_sibling_face_thumbs() {
        let base = std::env::temp_dir().join(format!(
            "bicasa_face_isolation_{}_{}",
            std::process::id(),
            SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
        ));
        let cache = base.join("cache");
        let face_dir = base.join("face_thumbs").join("01");
        fs::create_dir_all(cache.join("thumbs").join("aa")).unwrap();
        fs::create_dir_all(cache.join("previews").join("bb")).unwrap();
        fs::write(cache.join(CACHE_MARKER_FILE), b"bicasa-cache-v1\n").unwrap();
        fs::create_dir_all(&face_dir).unwrap();

        let thumb_file = cache.join("thumbs").join("aa").join(fake_thumb_name(1, 384));
        write_sized_file(&thumb_file, 400, 3_600);
        let face_thumb = face_dir.join("1.webp");
        write_sized_file(&face_thumb, 400, 10_000);

        let prune_res = prune_cache_dir(&cache, 100);
        assert_eq!(prune_res.deleted_files, 1);
        assert!(!thumb_file.exists());
        assert!(face_thumb.exists(), "prune_cache_dir must never delete face_thumbs");

        write_sized_file(&thumb_file, 400, 3_600);
        let freed = clear_cache_dir(&cache);
        assert_eq!(freed, 400);
        assert!(!thumb_file.exists());
        assert!(face_thumb.exists(), "clear_cache_dir must never delete face_thumbs");

        let _ = fs::remove_dir_all(&base);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn paths_refer_to_same_file_detects_ntfs_hardlink() {
        let root = make_temp_root("hardlink");
        let orig = root.join("thumbs").join("aa").join("orig.jpg");
        let hardlink = root.join("previews").join("bb").join("alias.jpg");
        let other = root.join("thumbs").join("aa").join("other.jpg");
        fs::write(&orig, b"same-content").unwrap();
        fs::write(&other, b"same-content").unwrap();

        let id_orig =
            windows_file_identity(&orig).expect("GetFileInformationByHandle must succeed on orig");
        let id_other =
            windows_file_identity(&other).expect("GetFileInformationByHandle must succeed on other");
        assert_ne!(
            id_orig, id_other,
            "distinct files must have distinct volume/index identity"
        );
        assert_eq!(
            windows_file_identity(&PathBuf::from(orig.to_string_lossy().to_uppercase())),
            Some(id_orig)
        );
        assert!(
            !paths_refer_to_same_file(&orig, &other),
            "distinct copy with identical bytes must not be treated as same file"
        );

        match fs::hard_link(&orig, &hardlink) {
            Ok(()) => {
                assert_ne!(
                    normalize_path_for_compare(&orig),
                    normalize_path_for_compare(&hardlink)
                );
                assert_eq!(windows_file_identity(&hardlink), Some(id_orig));
                assert!(
                    paths_refer_to_same_file(&orig, &hardlink),
                    "NTFS hardlink must be detected as same file"
                );
            }
            Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => {
                eprintln!(
                    "note: skipping hard_link assertion due to sandbox PermissionDenied: {}",
                    e
                );
            }
            Err(e) => panic!("unexpected hard_link error: {}", e),
        }

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn decode_jpeg_single_open_fallback_reads_valid_image() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let path = std::env::temp_dir().join(format!(
            "bicasa_thumb_single_open_{}_{}.jpg",
            std::process::id(),
            nanos
        ));
        image::RgbImage::from_pixel(64, 48, image::Rgb([10, 200, 100]))
            .save(&path)
            .unwrap();
        let img = decode_jpeg_single_open_for_thumb(&path, 300).unwrap();
        assert_eq!(img.dimensions(), (64, 48));
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn build_multi_drag_preview_png_outputs_valid_pngs() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "bicasa_multi_drag_test_{}",
            std::process::id()
        ));
        let _ = fs::create_dir_all(&tmp_cache);

        let single = build_multi_drag_preview_png(
            &tmp_cache,
            "missing_single.jpg",
            1,
            1,
            1,
            [217, 119, 6],
        );
        assert!(single.starts_with(b"\x89PNG\r\n\x1a\n"));

        let multi_two = build_multi_drag_preview_png(
            &tmp_cache,
            "missing_two.jpg",
            1,
            1,
            2,
            [30, 78, 121],
        );
        assert!(multi_two.starts_with(b"\x89PNG\r\n\x1a\n"));
        let decoded_two = image::load_from_memory(&multi_two).unwrap();
        assert!(decoded_two.width() > 60 && decoded_two.height() > 50);

        let multi_many = build_multi_drag_preview_png(
            &tmp_cache,
            "missing_many.jpg",
            1,
            1,
            128,
            [217, 119, 6],
        );
        assert!(multi_many.starts_with(b"\x89PNG\r\n\x1a\n"));
        let decoded_many = image::load_from_memory(&multi_many).unwrap();
        assert!(decoded_many.width() > decoded_two.width() - 8);

        let _ = fs::remove_dir_all(&tmp_cache);
    }
}
