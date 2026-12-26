use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const RAW_PREVIEW_PREFIX_BYTES: usize = 16 * 1024 * 1024;
const MAX_HEAVY_DECODE_CONCURRENCY: usize = 2;
const ORPHAN_TEMP_MIN_AGE: Duration = Duration::from_secs(3600);

struct TempFileGuard(PathBuf);

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

struct HeavyDecodePermit {
    lock: &'static (Mutex<usize>, Condvar),
}

impl Drop for HeavyDecodePermit {
    fn drop(&mut self) {
        let (mtx, cv) = self.lock;
        if let Ok(mut active) = mtx.lock() {
            *active = active.saturating_sub(1);
            cv.notify_one();
        }
    }
}

fn acquire_heavy_decode_permit() -> HeavyDecodePermit {
    static SEM: OnceLock<(Mutex<usize>, Condvar)> = OnceLock::new();
    let lock = SEM.get_or_init(|| (Mutex::new(0), Condvar::new()));
    let (mtx, cv) = lock;
    let mut active = mtx.lock().unwrap_or_else(|e| e.into_inner());
    while *active >= MAX_HEAVY_DECODE_CONCURRENCY {
        active = cv.wait(active).unwrap_or_else(|e| e.into_inner());
    }
    *active += 1;
    HeavyDecodePermit { lock }
}

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn silent_command(program: &Path) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

pub fn is_raw_ext(ext: &str) -> bool {
    matches!(ext, ".cr2" | ".cr3" | ".arw" | ".nef" | ".dng" | ".raf")
}

pub fn is_heic_ext(ext: &str) -> bool {
    matches!(ext, ".heic" | ".heif")
}

pub fn is_legacy_video_ext(ext: &str) -> bool {
    matches!(
        ext,
        ".avi"
            | ".wmv"
            | ".mkv"
            | ".mts"
            | ".m2ts"
            | ".mov"
            | ".3gp"
            | ".3g2"
            | ".rm"
            | ".rmvb"
            | ".mpg"
            | ".mpeg"
            | ".m2v"
            | ".vob"
            | ".m4v"
            | ".asf"
            | ".flv"
            | ".dv"
    )
}

/// Searches custom path first, then PATH (respecting PATHEXT on Windows).
pub fn find_executable(custom_path: Option<&str>, names: &[&str]) -> Option<PathBuf> {
    if let Some(raw) = custom_path.map(str::trim).filter(|s| !s.is_empty()) {
        let p = PathBuf::from(raw);
        if p.is_file() {
            return Some(p);
        }
    }

    let path_var = std::env::var_os("PATH")?;
    let pathext: Vec<String> = if cfg!(target_os = "windows") {
        std::env::var("PATHEXT")
            .unwrap_or_else(|_| ".EXE;.CMD;.BAT".to_string())
            .split(';')
            .map(|s| s.trim().to_lowercase())
            .filter(|s| !s.is_empty())
            .collect()
    } else {
        vec!["".to_string()]
    };

    for dir in std::env::split_paths(&path_var) {
        for name in names {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
            for ext in &pathext {
                if !ext.is_empty() && !name.to_lowercase().ends_with(ext) {
                    let with_ext = dir.join(format!("{}{}", name, ext));
                    if with_ext.is_file() {
                        return Some(with_ext);
                    }
                }
            }
        }
    }
    None
}

pub fn resolve_ffmpeg(custom_path: Option<&str>) -> Option<PathBuf> {
    find_executable(custom_path, &["ffmpeg"])
}

pub fn resolve_heic_decoder(custom_path: Option<&str>) -> Option<(&'static str, PathBuf)> {
    if let Some(raw) = custom_path.map(str::trim).filter(|s| !s.is_empty()) {
        let p = PathBuf::from(raw);
        if p.is_file() {
            let lower = p.file_name().and_then(|s| s.to_str()).unwrap_or("").to_lowercase();
            let kind = if lower.contains("heif") {
                "heif-convert"
            } else if lower.contains("magick") {
                "magick"
            } else {
                "ffmpeg"
            };
            return Some((kind, p));
        }
    }
    if let Some(p) = find_executable(None, &["heif-convert"]) {
        return Some(("heif-convert", p));
    }
    if let Some(p) = find_executable(None, &["magick"]) {
        return Some(("magick", p));
    }
    if let Some(p) = find_executable(None, &["ffmpeg"]) {
        return Some(("ffmpeg", p));
    }
    None
}

pub fn resolve_raw_tool(custom_path: Option<&str>) -> Option<(&'static str, PathBuf)> {
    if let Some(raw) = custom_path.map(str::trim).filter(|s| !s.is_empty()) {
        let p = PathBuf::from(raw);
        if p.is_file() {
            let lower = p.file_name().and_then(|s| s.to_str()).unwrap_or("").to_lowercase();
            let kind = if lower.contains("rawtherapee") {
                "rawtherapee-cli"
            } else if lower.contains("magick") {
                "magick"
            } else {
                "dcraw"
            };
            return Some((kind, p));
        }
    }
    if let Some(p) = find_executable(None, &["rawtherapee-cli"]) {
        return Some(("rawtherapee-cli", p));
    }
    if let Some(p) = find_executable(None, &["dcraw"]) {
        return Some(("dcraw", p));
    }
    if let Some(p) = find_executable(None, &["magick"]) {
        return Some(("magick", p));
    }
    None
}

fn temp_output_path(ext: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    std::env::temp_dir().join(format!("bicasa_dec_{}_{}.{}", std::process::id(), nanos, ext))
}

/// Pure-Rust fast embedded JPEG preview extractor for RAW formats (CR2/CR3/ARW/NEF/DNG/RAF).
/// Picks the largest valid JPEG segment (>= 320px wide) inside the RAW container.
pub fn extract_largest_embedded_jpeg(raw_bytes: &[u8]) -> Option<Vec<u8>> {
    let mut best: Option<(usize, usize, usize)> = None; // (area, start, end)
    let mut i = 0usize;
    let len = raw_bytes.len();

    while i + 4 < len {
        // JPEG SOI + marker prefix: FF D8 FF (Exif/JFIF/DQT/DHT/SOF)
        if raw_bytes[i] == 0xFF
            && raw_bytes[i + 1] == 0xD8
            && raw_bytes[i + 2] == 0xFF
            && matches!(raw_bytes[i + 3], 0xE0..=0xEF | 0xDB | 0xC0 | 0xC4)
        {
            let start = i;
            let mut j = i + 4;
            let mut found_end = None;
            while j + 1 < len {
                if raw_bytes[j] == 0xFF && raw_bytes[j + 1] == 0xD9 {
                    let end = j + 2;
                    let slice = &raw_bytes[start..end];
                    if let Ok(sz) = imagesize::blob_size(slice) {
                        if sz.width >= 320 && sz.height >= 240 {
                            let area = sz.width * sz.height;
                            if best.map(|b| area > b.0).unwrap_or(true) {
                                best = Some((area, start, end));
                            }
                            found_end = Some(end);
                            break;
                        }
                    }
                    // Continue scanning if this EOI belonged to a nested/small thumbnail
                    if end - start > 16 * 1024 * 1024 {
                        break;
                    }
                }
                j += 1;
            }
            if let Some(end) = found_end {
                i = end;
                continue;
            }
        }
        i += 1;
    }

    best.map(|(_, s, e)| raw_bytes[s..e].to_vec())
}

pub fn decode_raw_preview_bytes(
    raw_path: &Path,
    custom_tool_path: Option<&str>,
) -> Result<Vec<u8>, String> {
    let _permit = acquire_heavy_decode_permit();

    // 1. Fast pure-Rust embedded JPEG extraction: read first 16 MB first to curb RAM & NAS peaks
    if let Ok(mut file) = File::open(raw_path) {
        let file_len = file.metadata().map(|m| m.len()).unwrap_or(0);
        let prefix_cap = (file_len as usize).min(RAW_PREVIEW_PREFIX_BYTES);
        let mut buf = Vec::with_capacity(prefix_cap);
        if (&mut file)
            .take(RAW_PREVIEW_PREFIX_BYTES as u64)
            .read_to_end(&mut buf)
            .is_ok()
        {
            if let Some(jpeg) = extract_largest_embedded_jpeg(&buf) {
                return Ok(jpeg);
            }
            // Fallback: only read the remaining bytes if nothing was found in the first 16 MB
            if file_len > buf.len() as u64 && file.read_to_end(&mut buf).is_ok() {
                if let Some(jpeg) = extract_largest_embedded_jpeg(&buf) {
                    return Ok(jpeg);
                }
            }
        }
    }

    // 2. Fallback to optional external CLI tool
    let Some((kind, exe)) = resolve_raw_tool(custom_tool_path) else {
        return Err("此 RAW 檔無可用內嵌預覽，請安裝或指定 dcraw / rawtherapee-cli".to_string());
    };

    let tmp_jpg = temp_output_path("jpg");
    let _tmp_guard = TempFileGuard(tmp_jpg.clone());
    let status = match kind {
        "magick" => silent_command(&exe)
            .arg(raw_path)
            .arg("-auto-orient")
            .arg("-quality")
            .arg("90")
            .arg(&tmp_jpg)
            .status(),
        "rawtherapee-cli" => silent_command(&exe)
            .arg("-o")
            .arg(&tmp_jpg)
            .arg("-j90")
            .arg("-Y")
            .arg("-c")
            .arg(raw_path)
            .status(),
        _ => {
            // dcraw -c -w outputs PPM to stdout -> decode and re-encode JPEG
            let output = silent_command(&exe)
                .arg("-c")
                .arg("-w")
                .arg(raw_path)
                .output()
                .map_err(|e| format!("執行 dcraw 失敗：{}", e))?;
            if !output.status.success() {
                return Err("dcraw 解碼 RAW 失敗".to_string());
            }
            let img = image::load_from_memory(&output.stdout)
                .map_err(|e| format!("解析 dcraw PPM 輸出失敗：{}", e))?;
            return crate::plugins::crop::encode_image_bytes(&img, "jpg", 90);
        }
    }
    .map_err(|e| format!("執行 {} 失敗：{}", kind, e))?;

    if status.success() && tmp_jpg.exists() {
        fs::read(&tmp_jpg).map_err(|e| format!("讀取 RAW 轉檔結果失敗：{}", e))
    } else {
        Err(format!("{} 解碼 RAW 失敗", kind))
    }
}

pub fn decode_heic_to_jpeg_bytes(
    heic_path: &Path,
    custom_tool_path: Option<&str>,
) -> Result<Vec<u8>, String> {
    let _permit = acquire_heavy_decode_permit();

    let Some((kind, exe)) = resolve_heic_decoder(custom_tool_path) else {
        return Err("找不到 HEIC 解碼工具（heif-convert / magick / ffmpeg）".to_string());
    };

    let tmp_jpg = temp_output_path("jpg");
    let _tmp_guard = TempFileGuard(tmp_jpg.clone());
    let status = match kind {
        "heif-convert" => silent_command(&exe)
            .arg("-q")
            .arg("92")
            .arg(heic_path)
            .arg(&tmp_jpg)
            .status(),
        "magick" => silent_command(&exe)
            .arg(heic_path)
            .arg("-auto-orient")
            .arg("-quality")
            .arg("92")
            .arg(&tmp_jpg)
            .status(),
        _ => silent_command(&exe)
            .arg("-y")
            .arg("-loglevel")
            .arg("error")
            .arg("-i")
            .arg(heic_path)
            .arg("-frames:v")
            .arg("1")
            .arg("-q:v")
            .arg("2")
            .arg(&tmp_jpg)
            .status(),
    }
    .map_err(|e| format!("執行 {} 失敗：{}", kind, e))?;

    if status.success() && tmp_jpg.exists() {
        fs::read(&tmp_jpg).map_err(|e| format!("讀取 HEIC 轉檔結果失敗：{}", e))
    } else {
        Err(format!("{} 解碼 HEIC 失敗", kind))
    }
}

pub fn extract_video_frame_jpeg(
    ffmpeg_path: &Path,
    video_path: &Path,
    max_edge: u32,
) -> Result<Vec<u8>, String> {
    let tmp_jpg = temp_output_path("jpg");
    let _tmp_guard = TempFileGuard(tmp_jpg.clone());
    // Deinterlace interlaced frames only, correct non-square SAR (e.g. DV/MPEG2 8:9, 3GP 12:11) to square pixels,
    // and cap output size for crisp 4:3/16:9 thumbnails.
    let vf = format!(
        "yadif=0:-1:1,scale=trunc(iw*if(gt(sar\\,0)\\,sar\\,1)/2)*2:trunc(ih/2)*2,setsar=1,scale='min({},iw)':'min({},ih)':force_original_aspect_ratio=decrease",
        max_edge, max_edge
    );

    let try_extract = |ss: Option<&str>| -> bool {
        let mut cmd = silent_command(ffmpeg_path);
        cmd.arg("-y")
            .arg("-loglevel")
            .arg("error")
            .arg("-err_detect")
            .arg("ignore_err");
        if let Some(seek) = ss {
            cmd.arg("-ss").arg(seek);
        }
        let status = cmd
            .arg("-i")
            .arg(video_path)
            .arg("-map")
            .arg("0:v:0")
            .arg("-frames:v")
            .arg("1")
            .arg("-vf")
            .arg(&vf)
            .arg("-q:v")
            .arg("3")
            .arg(&tmp_jpg)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        status.map(|s| s.success()).unwrap_or(false)
            && tmp_jpg.metadata().map(|m| m.len() > 0).unwrap_or(false)
    };

    // Try 1s (skip black opening frame), then 0s, then no-seek fallback (for .rm/.mpg streams that fail seeking)
    let ok = try_extract(Some("00:00:01"))
        || try_extract(Some("00:00:00"))
        || try_extract(None);
    if ok {
        fs::read(&tmp_jpg).map_err(|e| format!("讀取影片縮圖影格失敗：{}", e))
    } else {
        Err("FFmpeg 抽取影片代表幀失敗".to_string())
    }
}

fn cleanup_cache_temps_recursive(dir: &Path, now: SystemTime, removed: &mut u64) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        let path = entry.path();
        if ft.is_dir() {
            cleanup_cache_temps_recursive(&path, now, removed);
        } else if ft.is_file() && crate::media::thumbs::is_temp_cache_file(&path) {
            let is_old = entry
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|mt| now.duration_since(mt).ok())
                .map(|age| age >= ORPHAN_TEMP_MIN_AGE)
                .unwrap_or(false);
            if is_old && fs::remove_file(&path).is_ok() {
                *removed += 1;
            }
        }
    }
}

/// Removes orphan decoder temp files (`%TEMP%/bicasa_dec_*`) and stale cache temp files
/// (`.tmp` / `.bicasa_tmp_*`) older than 1 hour.
pub fn cleanup_orphan_temp_files(cache_dir: &Path) -> u64 {
    let now = SystemTime::now();
    let mut removed = 0u64;

    if let Ok(entries) = fs::read_dir(std::env::temp_dir()) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if !name.starts_with("bicasa_dec_") {
                continue;
            }
            let path = entry.path();
            let is_old = entry
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|mt| now.duration_since(mt).ok())
                .map(|age| age >= ORPHAN_TEMP_MIN_AGE)
                .unwrap_or(false);
            if is_old && fs::remove_file(&path).is_ok() {
                removed += 1;
            }
        }
    }

    for sub in ["thumbs", "previews"] {
        cleanup_cache_temps_recursive(&cache_dir.join(sub), now, &mut removed);
    }

    removed
}

pub fn transcode_video_to_mp4(
    ffmpeg_path: &Path,
    video_path: &Path,
    out_mp4: &Path,
    cancel_flag: Option<&AtomicBool>,
) -> Result<(), String> {
    if let Some(parent) = out_mp4.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    if cancel_flag.map(|f| f.load(Ordering::SeqCst)).unwrap_or(false) {
        return Err("已取消影片轉碼".to_string());
    }
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_mp4 = out_mp4.with_file_name(format!(".bicasa_tmp_{}_{}.mp4", std::process::id(), nanos));

    let file_size = fs::metadata(video_path).map(|m| m.len()).unwrap_or(0);
    let preset = if file_size > 200 * 1024 * 1024 {
        "ultrafast"
    } else {
        "veryfast"
    };

    if cancel_flag.map(|f| f.load(Ordering::SeqCst)).unwrap_or(false) {
        return Err("已取消影片轉碼".to_string());
    }

    let mut child = silent_command(ffmpeg_path)
        .arg("-y")
        .arg("-loglevel")
        .arg("error")
        .arg("-err_detect")
        .arg("ignore_err")
        .arg("-i")
        .arg(video_path)
        .arg("-map")
        .arg("0:v:0")
        .arg("-map")
        .arg("0:a:0?")
        .arg("-dn")
        .arg("-sn")
        .arg("-vf")
        .arg("yadif=0:-1:1,scale=trunc(iw*if(gt(sar\\,0)\\,sar\\,1)/2)*2:trunc(ih/2)*2,setsar=1,scale='min(1920,iw)':'min(1920,ih)':force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p")
        .arg("-fps_mode")
        .arg("vfr")
        .arg("-c:v")
        .arg("libx264")
        .arg("-preset")
        .arg(preset)
        .arg("-crf")
        .arg("23")
        .arg("-pix_fmt")
        .arg("yuv420p")
        .arg("-c:a")
        .arg("aac")
        .arg("-ar")
        .arg("44100")
        .arg("-ac")
        .arg("2")
        .arg("-b:a")
        .arg("128k")
        .arg("-max_muxing_queue_size")
        .arg("2048")
        .arg("-movflags")
        .arg("+faststart")
        .arg(&tmp_mp4)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("執行 FFmpeg 轉碼失敗：{}", e))?;

    let status = loop {
        if cancel_flag.map(|f| f.load(Ordering::SeqCst)).unwrap_or(false) {
            let _ = child.kill();
            let _ = child.wait();
            let _ = fs::remove_file(&tmp_mp4);
            return Err("已取消影片轉碼".to_string());
        }
        match child.try_wait() {
            Ok(Some(s)) => break s,
            Ok(None) => std::thread::sleep(Duration::from_millis(80)),
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = fs::remove_file(&tmp_mp4);
                return Err(format!("監控 FFmpeg 轉碼失敗：{}", e));
            }
        }
    };

    if !status.success() || !tmp_mp4.exists() {
        let _ = fs::remove_file(&tmp_mp4);
        return Err("FFmpeg 轉碼影片失敗".to_string());
    }
    fs::rename(&tmp_mp4, out_mp4).map_err(|e| {
        let _ = fs::remove_file(&tmp_mp4);
        format!("儲存轉碼影片快取失敗：{}", e)
    })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn make_jpeg_bytes(w: u32, h: u32, color: [u8; 3]) -> Vec<u8> {
        let img = image::RgbImage::from_pixel(w, h, image::Rgb(color));
        let mut cursor = Cursor::new(Vec::new());
        img.write_to(&mut cursor, image::ImageFormat::Jpeg).unwrap();
        cursor.into_inner()
    }

    #[test]
    fn extractor_picks_largest_embedded_jpeg() {
        let small = make_jpeg_bytes(160, 120, [20, 20, 20]);
        let large = make_jpeg_bytes(640, 480, [180, 90, 40]);

        let mut container = b"RAW_HEADER_BYTES".to_vec();
        container.extend_from_slice(&small);
        container.extend_from_slice(b"PADDING_BETWEEN_SEGMENTS");
        container.extend_from_slice(&large);
        container.extend_from_slice(b"TRAILING_SENSOR_DATA");

        let extracted = extract_largest_embedded_jpeg(&container).expect("should find large JPEG");
        let sz = imagesize::blob_size(&extracted).unwrap();
        assert_eq!((sz.width, sz.height), (640, 480));
    }

    #[test]
    fn legacy_video_extensions_match_expected_set() {
        for ext in [".3gp", ".rm", ".rmvb", ".mpg", ".dv", ".wmv", ".avi", ".m2ts"] {
            assert!(is_legacy_video_ext(ext), "expected {} to be legacy video", ext);
        }
        for ext in [".mp4", ".ts", ".jpg"] {
            assert!(!is_legacy_video_ext(ext), "expected {} NOT to be legacy video", ext);
        }
    }
}
