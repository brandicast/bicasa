use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

use crate::media::thumbs;
use crate::plugins::{self, crop};
use crate::state::AppState;

pub const BATCH_EXPORT_PROGRESS_EVENT: &str = "bicasa://batch-export-progress";
const COPY_CHUNK_BYTES: usize = 256 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchExportPreviewDto {
    pub total_files: usize,
    pub total_bytes: u64,
    pub edited_count: usize,
    pub spans_multiple_roots: bool,
    pub sample_output_paths: Vec<String>,
    pub target_valid: bool,
    pub target_error: Option<String>,
    pub target_free_bytes: Option<u64>,
    pub has_enough_space: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchExportProgressEvent {
    pub running: bool,
    pub done: bool,
    pub cancelled: bool,
    pub processed: usize,
    pub total: usize,
    pub exported: usize,
    pub skipped: usize,
    pub failed: usize,
    pub bytes_written: u64,
    pub total_bytes: u64,
    pub current_filename: String,
    pub target_dir: String,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone)]
struct ExportMediaRow {
    #[allow(dead_code)]
    id: i64,
    full_path: String,
    filename: String,
    ext: String,
    media_type: String,
    size: u64,
    root_id: i64,
    root_path: String,
    root_label: String,
    edit_recipe_json: Option<String>,
}

/// Returns true if `path` starts with a UNC prefix (`\\server\share`, `//server/share`, `\\?\UNC\...`).
fn is_unc_syntax(path: &Path) -> bool {
    let raw = path.to_string_lossy();
    let trimmed = raw.trim();
    if trimmed.starts_with(r"\\?\UNC\") || trimmed.starts_with(r"//?/UNC/") {
        return true;
    }
    if let Some(after_verb) = trimmed.strip_prefix(r"\\?\") {
        let bytes = after_verb.as_bytes();
        // `\\?\C:\...` is a local verbatim path, not UNC
        return !(bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':');
    }
    trimmed.starts_with(r"\\") || trimmed.starts_with("//")
}

/// Verifies that `path` is not UNC and resides on a local fixed or removable drive on Windows.
/// Also strictly requires a path separator after the drive letter (`X:\` or `X:/`), rejecting
/// drive-relative paths like `C:Export`.
fn verify_local_or_removable_drive(path: &Path) -> Result<(), String> {
    if is_unc_syntax(path) {
        return Err(
            "基於安全與 NAS 保護考量，禁止匯出至 UNC 網路路徑（例如 \\\\server\\share）。請改選本機硬碟或外接 USB 隨身碟。"
                .to_string(),
        );
    }

    #[cfg(target_os = "windows")]
    {
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;

        let stripped = thumbs::strip_verbatim_prefix(path);
        let s = stripped.to_string_lossy();
        let bytes = s.as_bytes();
        if bytes.len() >= 3
            && bytes[0].is_ascii_alphabetic()
            && bytes[1] == b':'
            && (bytes[2] == b'\\' || bytes[2] == b'/')
        {
            let root = format!("{}:\\", (bytes[0] as char).to_ascii_uppercase());
            let wide: Vec<u16> = OsStr::new(&root)
                .encode_wide()
                .chain(std::iter::once(0))
                .collect();
            let drive_type = unsafe { GetDriveTypeW(wide.as_ptr()) };
            // Windows GetDriveTypeW constants:
            // DRIVE_REMOVABLE = 2, DRIVE_FIXED = 3, DRIVE_REMOTE = 4, DRIVE_CDROM = 5, DRIVE_RAMDISK = 6
            match drive_type {
                2 | 3 => {}
                4 => {
                    return Err(
                        "禁止匯出至網路磁碟機（NAS）。請改選本機磁碟或外接 USB／隨身碟。"
                            .to_string(),
                    );
                }
                5 => {
                    return Err("禁止匯出至光碟機路徑，請改選本機磁碟或外接隨身碟。".to_string());
                }
                _ => {
                    return Err(format!(
                        "無法驗證磁碟機「{}」為本機或外接可寫磁碟，請改選其他路徑。",
                        root
                    ));
                }
            }
        } else {
            return Err("請輸入包含磁碟代號與斜線的完整本機或外接磁碟路徑（例如 D:\\BicasaExport）。".to_string());
        }
    }

    Ok(())
}

/// Resolves symlinks/junctions on the deepest existing ancestor of `target`, strips Windows
/// verbatim prefixes (`\\?\UNC\` / `\\?\`), and re-appends any non-existing tail segments.
fn resolve_real_path_preserving_case(target: &Path) -> PathBuf {
    let abs = if target.is_absolute() {
        target.to_path_buf()
    } else {
        std::env::current_dir()
            .map(|cwd| cwd.join(target))
            .unwrap_or_else(|_| target.to_path_buf())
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
    thumbs::strip_verbatim_prefix(&joined)
}

/// Validates that `target` is a safe local fixed/removable directory for batch export.
/// Strictly blocks:
/// - empty paths & drive-relative paths (`C:dir`)
/// - UNC paths and network/remote/optical/unknown drives (re-checked AFTER canonicalization
///   to defeat local symlinks/junctions pointing to NAS shares)
/// - drive roots (e.g. `C:\`, `D:\`)
/// - Windows system directories (`Windows`, `Program Files`, `ProgramData`, etc.)
/// - any overlap (equal, ancestor, or descendant) with `library_roots`
/// - any overlap with internal Bicasa directories (`cache_dir`, `face_thumbs`, `ai_models_dir`)
pub fn validate_export_target_dir(
    target: &Path,
    library_roots: &[String],
    forbidden_internal_dirs: &[PathBuf],
) -> Result<PathBuf, String> {
    let raw_str = target.to_string_lossy();
    if raw_str.trim().is_empty() {
        return Err("請選擇或輸入匯出目標資料夾".to_string());
    }

    // 1. Validate raw input syntax & drive type (also rejects drive-relative paths like `C:Export`)
    verify_local_or_removable_drive(target)?;

    // 2. Canonicalize existing ancestors (follows symlinks/junctions) and re-verify the real path!
    let resolved = resolve_real_path_preserving_case(target);
    verify_local_or_removable_drive(&resolved)?;

    let target_norm = thumbs::normalize_path_for_compare(&resolved);

    // Reject drive roots (e.g. C:\, D:\)
    let has_normal_segment = target_norm
        .components()
        .any(|c| matches!(c, Component::Normal(_)));
    if target_norm.parent().is_none() || !has_normal_segment {
        return Err(
            "匯出目標不能是磁碟根目錄，請選擇或建立專屬子資料夾（例如 D:\\BicasaExport）。"
                .to_string(),
        );
    }

    // Reject Windows system / program directories
    if thumbs::is_windows_system_dir(&target_norm) {
        return Err(
            "匯出目標不能位於 Windows 系統或程式目錄（如 C:\\Windows、Program Files），請改選其他資料夾。"
                .to_string(),
        );
    }

    // Reject overlap with any library root (equal, inside, or parent of)
    for root in library_roots {
        let root_norm = thumbs::normalize_path_for_compare(Path::new(root));
        if target_norm == root_norm
            || target_norm.starts_with(&root_norm)
            || root_norm.starts_with(&target_norm)
        {
            return Err(format!(
                "匯出目標不可與現有圖庫根目錄「{}」相同或互為上下層目錄，以免污染原始圖庫。",
                root
            ));
        }
    }

    // Reject overlap with cache_dir / face_thumbs / ai_models_dir
    for internal in forbidden_internal_dirs {
        let int_norm = thumbs::normalize_path_for_compare(internal);
        if target_norm == int_norm
            || target_norm.starts_with(&int_norm)
            || int_norm.starts_with(&target_norm)
        {
            return Err(
                "匯出目標不可與 Bicasa 內部快取、人臉頭像或 AI 模型目錄重疊，請改選其他資料夾。"
                    .to_string(),
            );
        }
    }

    if resolved.exists() && !resolved.is_dir() {
        return Err("指定的匯出目標路徑不是資料夾。".to_string());
    }

    Ok(resolved)
}

/// Queries available free bytes for the volume containing `target`.
#[cfg(target_os = "windows")]
pub fn get_free_disk_bytes(target: &Path) -> Option<u64> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;

    let mut probe = thumbs::strip_verbatim_prefix(target);
    while !probe.exists() {
        if let Some(parent) = probe.parent() {
            probe = parent.to_path_buf();
        } else {
            break;
        }
    }
    let wide: Vec<u16> = OsStr::new(probe.as_os_str())
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let mut free_avail: u64 = 0;
    let ok = unsafe {
        GetDiskFreeSpaceExW(
            wide.as_ptr(),
            &mut free_avail,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    if ok != 0 {
        Some(free_avail)
    } else {
        None
    }
}

#[cfg(not(target_os = "windows"))]
pub fn get_free_disk_bytes(_target: &Path) -> Option<u64> {
    None
}

/// Sanitizes a library root label so it is safe as a single top-level directory name on Windows.
pub fn sanitize_root_label(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => out.push('_'),
            c if c.is_control() => {}
            c => out.push(c),
        }
    }
    let trimmed = out.trim().trim_matches('.').trim_end_matches('_');
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        "library".to_string()
    } else {
        trimmed.to_string()
    }
}

fn component_matches(a: &Component<'_>, b: &Component<'_>) -> bool {
    #[cfg(target_os = "windows")]
    {
        match (a, b) {
            (Component::Prefix(pa), Component::Prefix(pb)) => {
                pa.as_os_str().to_string_lossy().to_lowercase()
                    == pb.as_os_str().to_string_lossy().to_lowercase()
            }
            (Component::RootDir, Component::RootDir) => true,
            (Component::Normal(na), Component::Normal(nb)) => {
                na.to_string_lossy().to_lowercase() == nb.to_string_lossy().to_lowercase()
            }
            _ => false,
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        a == b
    }
}

/// Computes the relative destination path under `target_dir`, stripping `root_path` safely
/// via component-by-component comparison (avoiding UTF-8 byte-offset slicing panics on Windows),
/// rejecting any `..` traversal segments, and optionally prepending a sanitized `root_label`
/// when exporting across multiple library roots.
pub fn compute_export_relative_path(
    file_full_path: &Path,
    root_path: &Path,
    root_label: Option<&str>,
) -> Result<PathBuf, String> {
    let file_stripped = thumbs::strip_verbatim_prefix(file_full_path);
    let root_stripped = thumbs::strip_verbatim_prefix(root_path);

    let file_norm_sep = file_stripped.to_string_lossy().replace('/', "\\");
    let root_norm_sep = root_stripped.to_string_lossy().replace('/', "\\");

    let file_path = Path::new(&file_norm_sep);
    let root_path_norm = Path::new(&root_norm_sep);

    let file_comps: Vec<Component<'_>> = file_path
        .components()
        .filter(|c| !matches!(c, Component::CurDir))
        .collect();
    let root_comps: Vec<Component<'_>> = root_path_norm
        .components()
        .filter(|c| !matches!(c, Component::CurDir))
        .collect();

    let prefix_matches = !root_comps.is_empty()
        && file_comps.len() > root_comps.len()
        && root_comps
            .iter()
            .zip(file_comps.iter())
            .all(|(rc, fc)| component_matches(rc, fc));

    let mut clean_rel = PathBuf::new();
    if prefix_matches {
        for comp in &file_comps[root_comps.len()..] {
            if let Component::Normal(seg) = comp {
                let s = seg.to_string_lossy();
                if !s.is_empty() && s != "." && s != ".." {
                    clean_rel.push(seg);
                }
            }
        }
    }

    if clean_rel.as_os_str().is_empty() {
        let fname = file_stripped
            .file_name()
            .ok_or_else(|| format!("無法解析檔名：{}", file_full_path.display()))?;
        clean_rel.push(fname);
    }

    if let Some(label) = root_label {
        let mut with_root = PathBuf::from(sanitize_root_label(label));
        with_root.push(clean_rel);
        Ok(with_root)
    } else {
        Ok(clean_rel)
    }
}

pub fn normalize_export_structure(raw: Option<&str>) -> &'static str {
    match raw.map(str::trim) {
        Some(s) if s.eq_ignore_ascii_case("flat") => "flat",
        _ => "preserve_tree",
    }
}

fn normalized_reserved_key(path: &Path) -> String {
    path.to_string_lossy().replace('/', "\\").to_lowercase()
}

/// Resolves output path conflict according to `conflict_mode` and tracks batch-internal
/// collisions in case-insensitive `reserved_paths`:
/// - `"rename"`: if `dest` exists on disk OR is already in `reserved_paths`, appends `_1`, `_2`...
/// - `"skip"`: if `dest` exists on disk, returns `None` (skipped). If `dest` does not exist on
///   disk but collides with an earlier item in the same batch (`reserved_paths`), appends `_1`,
///   `_2`... so two sources in different folders never silently overwrite each other.
pub fn reserve_export_path(
    dest: &Path,
    conflict_mode: &str,
    reserved_paths: &mut HashSet<String>,
) -> Option<PathBuf> {
    let exists_on_disk = dest.exists();
    let base_key = normalized_reserved_key(dest);
    let batch_collision = reserved_paths.contains(&base_key);

    if !exists_on_disk && !batch_collision {
        reserved_paths.insert(base_key);
        return Some(dest.to_path_buf());
    }

    if conflict_mode != "rename" && exists_on_disk {
        return None;
    }

    let parent = dest.parent().unwrap_or_else(|| Path::new("."));
    let stem = dest
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "export".to_string());
    let ext = dest
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy()))
        .unwrap_or_default();

    for idx in 1..=9999u32 {
        let candidate = parent.join(format!("{}_{}{}", stem, idx, ext));
        let key = normalized_reserved_key(&candidate);
        if !candidate.exists() && !reserved_paths.contains(&key) {
            reserved_paths.insert(key);
            return Some(candidate);
        }
    }
    None
}

/// Resolves output path conflict according to `conflict_mode`:
/// - `"skip"` (default): returns `None` if `dest` already exists (never overwrites).
/// - `"rename"`: appends `_1`, `_2`, ... before extension until a free path is found.
#[cfg_attr(not(test), allow(dead_code))]
pub fn resolve_conflict_path(dest: &Path, conflict_mode: &str) -> Option<PathBuf> {
    let mut reserved = HashSet::new();
    reserve_export_path(dest, conflict_mode, &mut reserved)
}

fn has_non_identity_crop(recipe_json: Option<&str>) -> bool {
    let Some(raw) = recipe_json.filter(|s| !s.trim().is_empty()) else {
        return false;
    };
    let Ok(params) = crop::parse_crop_params(raw) else {
        return false;
    };
    params.rotate90 % 360 != 0
        || params.straighten_deg.abs() > 0.05
        || params.x > 0.001
        || params.y > 0.001
        || (params.w - 1.0).abs() > 0.001
        || (params.h - 1.0).abs() > 0.001
}

fn make_temp_export_path(dest: &Path) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    dest.with_file_name(format!(".bicasa_export_tmp_{}_{}.tmp", std::process::id(), nanos))
}

/// Streams `src` to a temporary file inside `dest`'s parent directory, checking cancellation
/// between chunks, calling `sync_all()`, then atomically renaming into `dest`.
/// Always removes `.tmp` on cancellation or failure.
pub fn copy_file_atomic_cancellable<F>(
    src: &Path,
    dest: &Path,
    is_cancelled: &dyn Fn() -> bool,
    mut on_bytes: F,
) -> Result<bool, String>
where
    F: FnMut(u64),
{
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("建立輸出子目錄失敗 {}: {}", parent.display(), e))?;
    }
    let tmp_path = make_temp_export_path(dest);
    let mut buf = vec![0u8; COPY_CHUNK_BYTES];

    let copy_res = (|| -> Result<bool, String> {
        let mut reader = File::open(src)
            .map_err(|e| format!("無法開啟來源檔 {}: {}", src.display(), e))?;
        let mut writer = File::create(&tmp_path)
            .map_err(|e| format!("無法建立暫存檔 {}: {}", tmp_path.display(), e))?;

        loop {
            if is_cancelled() {
                return Ok(false);
            }
            let n = reader
                .read(&mut buf)
                .map_err(|e| format!("讀取來源檔失敗 {}: {}", src.display(), e))?;
            if n == 0 {
                break;
            }
            writer
                .write_all(&buf[..n])
                .map_err(|e| format!("寫入暫存檔失敗 {}: {}", tmp_path.display(), e))?;
            on_bytes(n as u64);
        }

        if is_cancelled() {
            return Ok(false);
        }
        writer
            .sync_all()
            .map_err(|e| format!("同步暫存檔失敗：{}", e))?;
        Ok(true)
    })();

    match copy_res {
        Ok(true) => {
            if dest.exists() {
                let _ = fs::remove_file(&tmp_path);
                return Err(format!("目標檔案已存在，拒絕覆寫：{}", dest.display()));
            }
            fs::rename(&tmp_path, dest).map_err(|e| {
                let _ = fs::remove_file(&tmp_path);
                format!("提交輸出檔案失敗 {}: {}", dest.display(), e)
            })?;
            Ok(true)
        }
        Ok(false) => {
            let _ = fs::remove_file(&tmp_path);
            Ok(false)
        }
        Err(e) => {
            let _ = fs::remove_file(&tmp_path);
            Err(e)
        }
    }
}

fn load_export_rows(
    conn: &rusqlite::Connection,
    media_ids: &[i64],
) -> Result<(Vec<ExportMediaRow>, Vec<String>, bool), String> {
    let mut uniq_ids: Vec<i64> = Vec::with_capacity(media_ids.len());
    let mut seen: HashSet<i64> = HashSet::with_capacity(media_ids.len());
    for &id in media_ids {
        if seen.insert(id) {
            uniq_ids.push(id);
        }
    }

    let mut lib_roots: Vec<String> = Vec::new();
    {
        let mut stmt = conn
            .prepare("SELECT path FROM library_roots ORDER BY id ASC")
            .map_err(|e| e.to_string())?;
        let iter = stmt
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        for r in iter.flatten() {
            lib_roots.push(r);
        }
    }

    if uniq_ids.is_empty() {
        return Ok((Vec::new(), lib_roots, false));
    }

    // Query in chunks to respect SQLite variable limit
    let mut rows: Vec<ExportMediaRow> = Vec::with_capacity(uniq_ids.len());
    for chunk in uniq_ids.chunks(500) {
        let placeholders = std::iter::repeat("?")
            .take(chunk.len())
            .collect::<Vec<_>>()
            .join(", ");
        let sql = format!(
            "SELECT m.id, m.full_path, m.filename, m.ext, m.media_type, m.size,
                    r.id, r.path, r.label, e.steps_json
             FROM media_items m
             JOIN folders f ON f.id = m.folder_id
             JOIN library_roots r ON r.id = f.root_id
             LEFT JOIN edit_recipes e ON e.media_id = m.id
             WHERE m.id IN ({})
             ORDER BY r.id ASC, m.full_path ASC",
            placeholders
        );
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let params_iter = chunk.iter().map(|&id| rusqlite::types::Value::Integer(id));
        let iter = stmt
            .query_map(rusqlite::params_from_iter(params_iter), |row| {
                Ok(ExportMediaRow {
                    id: row.get(0)?,
                    full_path: row.get(1)?,
                    filename: row.get(2)?,
                    ext: row.get(3)?,
                    media_type: row.get(4)?,
                    size: row.get::<_, i64>(5)?.max(0) as u64,
                    root_id: row.get(6)?,
                    root_path: row.get(7)?,
                    root_label: row.get(8)?,
                    edit_recipe_json: row.get(9)?,
                })
            })
            .map_err(|e| e.to_string())?;
        for r in iter {
            rows.push(r.map_err(|e| e.to_string())?);
        }
    }

    let distinct_roots: HashSet<i64> = rows.iter().map(|r| r.root_id).collect();
    let spans_multiple_roots = distinct_roots.len() > 1;
    Ok((rows, lib_roots, spans_multiple_roots))
}

pub fn forbidden_internal_dirs(state: &AppState) -> Vec<PathBuf> {
    vec![
        state.current_storage_dir(),
        state.default_storage_dir.clone(),
        state.current_cache_dir(),
        state.current_face_thumbs_dir(),
        state.current_models_dir(),
        state.current_semantic_dir(),
        state.locales_dir.clone(),
    ]
}

pub fn preview_batch_export(
    state: &AppState,
    media_ids: &[i64],
    target_dir: Option<&str>,
    export_structure: Option<&str>,
) -> Result<BatchExportPreviewDto, String> {
    let conn = state.open_read_conn()?;
    let (rows, lib_roots, spans_multiple_roots) = load_export_rows(&conn, media_ids)?;
    let structure = normalize_export_structure(export_structure);

    let total_files = rows.len();
    let total_bytes: u64 = rows.iter().map(|r| r.size).sum();
    let edited_count = rows
        .iter()
        .filter(|r| r.media_type == "image" && has_non_identity_crop(r.edit_recipe_json.as_deref()))
        .count();

    let internal_dirs = forbidden_internal_dirs(state);
    let (target_valid, target_error, target_free_bytes, validated_dir) = match target_dir
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        None => (false, None, None, None),
        Some(raw) => match validate_export_target_dir(Path::new(raw), &lib_roots, &internal_dirs) {
            Ok(safe_dir) => {
                let free = get_free_disk_bytes(&safe_dir);
                (true, None, free, Some(safe_dir))
            }
            Err(err) => (false, Some(err), None, None),
        },
    };

    let sample_output_paths: Vec<String> = if structure == "flat" {
        let mut reserved: HashSet<String> = HashSet::new();
        let mut samples = Vec::new();
        for r in rows.iter() {
            let candidate = if let Some(ref base) = validated_dir {
                base.join(&r.filename)
            } else {
                PathBuf::from(&r.filename)
            };
            let assigned = reserve_export_path(&candidate, "rename", &mut reserved);
            if let Some(p) = assigned {
                let display = p
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_else(|| r.filename.clone());
                samples.push(display);
                if samples.len() >= 3 {
                    break;
                }
            }
        }
        samples
    } else {
        rows.iter()
            .take(3)
            .filter_map(|r| {
                let label = if spans_multiple_roots {
                    Some(r.root_label.as_str())
                } else {
                    None
                };
                compute_export_relative_path(Path::new(&r.full_path), Path::new(&r.root_path), label)
                    .ok()
                    .map(|p| p.to_string_lossy().to_string())
            })
            .collect()
    };

    let has_enough_space = match target_free_bytes {
        Some(free) => free > total_bytes,
        None => target_valid,
    };

    Ok(BatchExportPreviewDto {
        total_files,
        total_bytes,
        edited_count,
        spans_multiple_roots: spans_multiple_roots && structure != "flat",
        sample_output_paths,
        target_valid,
        target_error,
        target_free_bytes,
        has_enough_space,
    })
}

struct BatchExportGuard {
    state: Arc<AppState>,
    app: AppHandle,
    processed: usize,
    total: usize,
    exported: usize,
    skipped: usize,
    failed: usize,
    bytes_written: u64,
    total_bytes: u64,
    target_dir: String,
    cancelled: bool,
    errors: Vec<String>,
}

impl Drop for BatchExportGuard {
    fn drop(&mut self) {
        self.state.batch_export_running.store(false, Ordering::SeqCst);
        if let Ok(mut done) = self.state.batch_export_done_mtx.lock() {
            *done = true;
            self.state.batch_export_done_cv.notify_all();
        }
        let _ = self.app.emit(
            BATCH_EXPORT_PROGRESS_EVENT,
            BatchExportProgressEvent {
                running: false,
                done: true,
                cancelled: self.cancelled,
                processed: self.processed,
                total: self.total,
                exported: self.exported,
                skipped: self.skipped,
                failed: self.failed,
                bytes_written: self.bytes_written,
                total_bytes: self.total_bytes,
                current_filename: String::new(),
                target_dir: self.target_dir.clone(),
                errors: self.errors.clone(),
            },
        );
    }
}

fn format_bytes_short(bytes: u64) -> String {
    const MB: f64 = 1024.0 * 1024.0;
    const GB: f64 = 1024.0 * 1024.0 * 1024.0;
    if bytes as f64 >= GB {
        format!("{:.2} GB", bytes as f64 / GB)
    } else {
        format!("{:.1} MB", bytes as f64 / MB)
    }
}

pub fn start_batch_export(
    app: AppHandle,
    state: Arc<AppState>,
    media_ids: Vec<i64>,
    target_dir: String,
    apply_crop_recipes: bool,
    conflict_mode: String,
    export_structure: Option<String>,
) -> Result<(), String> {
    if state.storage_migration_running.load(Ordering::SeqCst) {
        return Err("ERR_STORAGE_MIGRATION_RUNNING: 資料目錄搬移進行中，請稍候再開始批次匯出".to_string());
    }
    let conflict = if conflict_mode.trim().eq_ignore_ascii_case("rename") {
        "rename".to_string()
    } else {
        "skip".to_string()
    };
    let structure = normalize_export_structure(export_structure.as_deref()).to_string();

    let (rows, safe_target, spans_multiple_roots, raw_custom_exe, heic_custom_exe) = {
        let conn = state.open_read_conn()?;
        let (rows, lib_roots, spans) = load_export_rows(&conn, &media_ids)?;
        if rows.is_empty() {
            return Err("沒有可匯出的照片或影片".to_string());
        }
        let internal_dirs = forbidden_internal_dirs(&state);
        let safe = validate_export_target_dir(Path::new(&target_dir), &lib_roots, &internal_dirs)?;
        let raw_exe = plugins::get_plugin_executable_path(&conn, "decoder-raw");
        let heic_exe = plugins::get_plugin_executable_path(&conn, "decoder-heic");
        (rows, safe, spans, raw_exe, heic_exe)
    };

    let total_bytes: u64 = rows.iter().map(|r| r.size).sum();
    if let Some(free) = get_free_disk_bytes(&safe_target) {
        if free <= total_bytes {
            return Err(format!(
                "目標磁碟剩餘空間不足（需要 {}，目前僅剩 {}）",
                format_bytes_short(total_bytes),
                format_bytes_short(free)
            ));
        }
    }

    if state
        .batch_export_running
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("目前已有批次匯出工作正在執行中".to_string());
    }
    if state.storage_migration_running.load(Ordering::SeqCst) {
        state.batch_export_running.store(false, Ordering::SeqCst);
        return Err("ERR_STORAGE_MIGRATION_RUNNING: 資料目錄搬移進行中，請稍候再開始批次匯出".to_string());
    }

    state.batch_export_cancel.store(false, Ordering::SeqCst);
    if let Ok(mut done) = state.batch_export_done_mtx.lock() {
        *done = false;
    }

    let target_str = safe_target.to_string_lossy().to_string();
    let total_files = rows.len();

    let worker_state = state.clone();
    let worker_app = app.clone();
    std::thread::spawn(move || {
        let mut guard = BatchExportGuard {
            state: worker_state.clone(),
            app: worker_app.clone(),
            processed: 0,
            total: total_files,
            exported: 0,
            skipped: 0,
            failed: 0,
            bytes_written: 0,
            total_bytes,
            target_dir: target_str.clone(),
            cancelled: false,
            errors: Vec::new(),
        };

        if let Err(e) = fs::create_dir_all(&safe_target) {
            guard.errors.push(format!("無法建立目標資料夾：{}", e));
            guard.failed = total_files;
            return;
        }

        let is_cancelled = || {
            worker_state.batch_export_cancel.load(Ordering::SeqCst)
                || worker_state.shutdown_requested.load(Ordering::SeqCst)
        };

        let mut last_emit = Instant::now();
        let mut reserved_paths: HashSet<String> = HashSet::new();
        for row in rows {
            if is_cancelled() {
                guard.cancelled = true;
                break;
            }

            let rel_path = if structure == "flat" {
                PathBuf::from(&row.filename)
            } else {
                let root_label = if spans_multiple_roots {
                    Some(row.root_label.as_str())
                } else {
                    None
                };
                match compute_export_relative_path(
                    Path::new(&row.full_path),
                    Path::new(&row.root_path),
                    root_label,
                ) {
                    Ok(p) => p,
                    Err(e) => {
                        guard.failed += 1;
                        if guard.errors.len() < 20 {
                            guard.errors.push(format!("{}：{}", row.filename, e));
                        }
                        guard.processed += 1;
                        continue;
                    }
                }
            };

            let should_apply_crop = apply_crop_recipes
                && row.media_type == "image"
                && has_non_identity_crop(row.edit_recipe_json.as_deref());

            let mut base_dest = safe_target.join(rel_path);
            if should_apply_crop {
                let ext_lower = row.ext.to_lowercase();
                if !matches!(ext_lower.as_str(), ".jpg" | ".jpeg" | ".png" | ".webp") {
                    base_dest.set_extension("jpg");
                }
            }

            let Some(final_dest) = reserve_export_path(&base_dest, &conflict, &mut reserved_paths) else {
                guard.skipped += 1;
                guard.processed += 1;
                continue;
            };

            let _ = worker_app.emit(
                BATCH_EXPORT_PROGRESS_EVENT,
                BatchExportProgressEvent {
                    running: true,
                    done: false,
                    cancelled: false,
                    processed: guard.processed,
                    total: guard.total,
                    exported: guard.exported,
                    skipped: guard.skipped,
                    failed: guard.failed,
                    bytes_written: guard.bytes_written,
                    total_bytes: guard.total_bytes,
                    current_filename: row.filename.clone(),
                    target_dir: guard.target_dir.clone(),
                    errors: Vec::new(),
                },
            );

            if should_apply_crop {
                enum CropExportOutcome {
                    Exported(u64),
                    Skipped,
                    Cancelled,
                }
                let res = (|| -> Result<CropExportOutcome, String> {
                    let rjson = row.edit_recipe_json.as_deref().unwrap_or("");
                    let params = crop::parse_crop_params(rjson)?;
                    let oriented = thumbs::decode_full_oriented_image(
                        Path::new(&row.full_path),
                        &row.ext,
                        raw_custom_exe.as_deref(),
                        heic_custom_exe.as_deref(),
                    )?;
                    if is_cancelled() {
                        return Ok(CropExportOutcome::Cancelled);
                    }
                    let edited = crop::CropPlugin::apply_typed(oriented, &params);
                    let fmt = match row.ext.to_lowercase().as_str() {
                        ".png" => "png",
                        ".webp" => "webp",
                        _ => "jpg",
                    };
                    let bytes = crop::encode_image_bytes(&edited, fmt, 92)?;
                    if is_cancelled() {
                        return Ok(CropExportOutcome::Cancelled);
                    }
                    let len = bytes.len() as u64;
                    if let Some(parent) = final_dest.parent() {
                        fs::create_dir_all(parent)
                            .map_err(|e| format!("建立輸出子目錄失敗：{}", e))?;
                    }
                    let tmp_path = make_temp_export_path(&final_dest);
                    let write_res = (|| -> std::io::Result<()> {
                        let mut f = File::create(&tmp_path)?;
                        f.write_all(&bytes)?;
                        f.sync_all()?;
                        Ok(())
                    })();
                    if let Err(e) = write_res {
                        let _ = fs::remove_file(&tmp_path);
                        return Err(format!("寫入暫存檔失敗：{}", e));
                    }
                    if is_cancelled() {
                        let _ = fs::remove_file(&tmp_path);
                        return Ok(CropExportOutcome::Cancelled);
                    }
                    // Guard against TOCTOU overwrite before committing the temp file
                    let commit_dest = if final_dest.exists() {
                        if conflict == "rename" {
                            match resolve_conflict_path(&final_dest, "rename") {
                                Some(alt) => alt,
                                None => {
                                    let _ = fs::remove_file(&tmp_path);
                                    return Err(format!("無法產生不衝突檔名：{}", final_dest.display()));
                                }
                            }
                        } else {
                            let _ = fs::remove_file(&tmp_path);
                            return Ok(CropExportOutcome::Skipped);
                        }
                    } else {
                        final_dest.clone()
                    };
                    if let Err(e) = fs::rename(&tmp_path, &commit_dest) {
                        let _ = fs::remove_file(&tmp_path);
                        return Err(format!("提交輸出檔案失敗：{}", e));
                    }
                    Ok(CropExportOutcome::Exported(len))
                })();

                match res {
                    Ok(CropExportOutcome::Cancelled) => {
                        guard.cancelled = true;
                        break;
                    }
                    Ok(CropExportOutcome::Skipped) => {
                        guard.skipped += 1;
                    }
                    Ok(CropExportOutcome::Exported(len)) => {
                        guard.exported += 1;
                        guard.bytes_written = guard.bytes_written.saturating_add(len);
                    }
                    Err(e) => {
                        guard.failed += 1;
                        if guard.errors.len() < 20 {
                            guard.errors.push(format!("{}：{}", row.filename, e));
                        }
                    }
                }
            } else {
                let mut written_this = 0u64;
                let res = copy_file_atomic_cancellable(
                    Path::new(&row.full_path),
                    &final_dest,
                    &is_cancelled,
                    |n| {
                        written_this = written_this.saturating_add(n);
                    },
                );
                match res {
                    Ok(true) => {
                        guard.exported += 1;
                        guard.bytes_written = guard.bytes_written.saturating_add(written_this);
                    }
                    Ok(false) => {
                        guard.cancelled = true;
                        break;
                    }
                    Err(e) => {
                        guard.failed += 1;
                        if guard.errors.len() < 20 {
                            guard.errors.push(format!("{}：{}", row.filename, e));
                        }
                    }
                }
            }

            guard.processed += 1;
            if last_emit.elapsed() >= Duration::from_millis(120) || guard.processed == guard.total {
                last_emit = Instant::now();
                let _ = worker_app.emit(
                    BATCH_EXPORT_PROGRESS_EVENT,
                    BatchExportProgressEvent {
                        running: true,
                        done: false,
                        cancelled: false,
                        processed: guard.processed,
                        total: guard.total,
                        exported: guard.exported,
                        skipped: guard.skipped,
                        failed: guard.failed,
                        bytes_written: guard.bytes_written,
                        total_bytes: guard.total_bytes,
                        current_filename: row.filename,
                        target_dir: guard.target_dir.clone(),
                        errors: Vec::new(),
                    },
                );
            }
        }
    });

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicBool;

    fn make_temp(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "bicasa_export_test_{}_{}_{}",
            label,
            std::process::id(),
            nanos
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn validate_export_target_blocks_unc_roots_system_library_and_internal_dirs() {
        let base = make_temp("validate");
        let lib_root = base.join("library");
        let cache_dir = base.join("cache");
        let face_thumbs = base.join("face_thumbs");
        let models_dir = base.join("models");
        let valid_out = base.join("export_out");
        for d in [&lib_root, &cache_dir, &face_thumbs, &models_dir] {
            fs::create_dir_all(d).unwrap();
        }
        let lib_roots = vec![lib_root.to_string_lossy().to_string()];
        let internals = vec![cache_dir.clone(), face_thumbs.clone(), models_dir.clone()];

        // UNC paths
        assert!(validate_export_target_dir(Path::new(r"\\server\share\out"), &lib_roots, &internals).is_err());
        assert!(validate_export_target_dir(Path::new(r"\\?\UNC\server\share\out"), &lib_roots, &internals).is_err());
        assert!(validate_export_target_dir(Path::new("//nas/photos/out"), &lib_roots, &internals).is_err());

        // Drive roots
        assert!(validate_export_target_dir(Path::new(r"C:\"), &lib_roots, &internals).is_err());
        assert!(validate_export_target_dir(Path::new(r"D:\"), &lib_roots, &internals).is_err());

        // System dirs
        assert!(validate_export_target_dir(Path::new(r"C:\Windows\Temp\BicasaOut"), &lib_roots, &internals).is_err());
        assert!(validate_export_target_dir(Path::new(r"C:\Program Files\BicasaOut"), &lib_roots, &internals).is_err());

        // Overlapping library root (same, child, parent)
        assert!(validate_export_target_dir(&lib_root, &lib_roots, &internals).is_err());
        assert!(validate_export_target_dir(&lib_root.join("sub"), &lib_roots, &internals).is_err());
        assert!(validate_export_target_dir(&base, &lib_roots, &internals).is_err());

        // Overlapping internal dirs
        assert!(validate_export_target_dir(&cache_dir, &lib_roots, &internals).is_err());
        assert!(validate_export_target_dir(&face_thumbs.join("aa"), &lib_roots, &internals).is_err());
        assert!(validate_export_target_dir(&models_dir.join("buffalo_l"), &lib_roots, &internals).is_err());

        // Drive-relative paths must be rejected (requires separator after `X:`)
        assert!(validate_export_target_dir(Path::new("C:Export"), &lib_roots, &internals).is_err());
        assert!(validate_export_target_dir(Path::new(r"D:sub\dir"), &lib_roots, &internals).is_err());

        // Post-canonicalization local/UNC guard rejects verbatim UNC & plain UNC
        assert!(verify_local_or_removable_drive(Path::new(r"\\?\UNC\server\share\out")).is_err());
        assert!(verify_local_or_removable_drive(Path::new(r"\\server\share\out")).is_err());
        assert!(verify_local_or_removable_drive(Path::new(r"C:\ValidDir")).is_ok());

        // Valid sibling directory passes
        assert!(validate_export_target_dir(&valid_out, &lib_roots, &internals).is_ok());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn relative_path_single_vs_multiple_roots_and_sanitization() {
        let single = compute_export_relative_path(
            Path::new(r"D:\Photos\2026\京都旅行\IMG_001.jpg"),
            Path::new(r"d:\photos"),
            None,
        )
        .unwrap();
        assert_eq!(single, PathBuf::from(r"2026\京都旅行\IMG_001.jpg"));

        // Turkish capital dotted I (`İ` U+0130, 2 bytes -> 3 bytes on lowercase) must not panic or mis-slice
        let unicode_case = compute_export_relative_path(
            Path::new(r"D:\İSTANBUL\2026\foto.jpg"),
            Path::new(r"d:\i̇stanbul"),
            None,
        )
        .unwrap();
        assert_eq!(unicode_case, PathBuf::from(r"2026\foto.jpg"));

        let multi = compute_export_relative_path(
            Path::new(r"Z:\Family\2025\IMG_001.jpg"),
            Path::new(r"Z:\Family"),
            Some("NAS:家庭*相簿?"),
        )
        .unwrap();
        assert_eq!(multi, PathBuf::from(r"NAS_家庭_相簿\2025\IMG_001.jpg"));
    }

    #[test]
    fn conflict_modes_skip_and_rename() {
        let base = make_temp("conflict");
        let existing = base.join("photo.jpg");
        fs::write(&existing, b"original").unwrap();

        // skip never overwrites
        assert!(resolve_conflict_path(&existing, "skip").is_none());

        // rename produces _1
        let renamed_1 = resolve_conflict_path(&existing, "rename").unwrap();
        assert_eq!(renamed_1, base.join("photo_1.jpg"));
        fs::write(&renamed_1, b"copy1").unwrap();

        // second rename produces _2
        let renamed_2 = resolve_conflict_path(&existing, "rename").unwrap();
        assert_eq!(renamed_2, base.join("photo_2.jpg"));

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn cancelled_atomic_copy_leaves_no_tmp_files() {
        let base = make_temp("cancel_copy");
        let src = base.join("source.bin");
        let dst = base.join("out").join("target.bin");
        // Write > 1 chunk so cancellation triggers mid-copy
        fs::write(&src, vec![0x55u8; COPY_CHUNK_BYTES * 3]).unwrap();

        let cancel = AtomicBool::new(false);
        let mut chunks_seen = 0usize;
        let res = copy_file_atomic_cancellable(&src, &dst, &|| cancel.load(Ordering::SeqCst), |_| {
            chunks_seen += 1;
            if chunks_seen == 1 {
                cancel.store(true, Ordering::SeqCst);
            }
        });

        assert_eq!(res.unwrap(), false);
        assert!(!dst.exists(), "cancelled copy must not commit destination");

        let out_dir = base.join("out");
        let leftovers: Vec<_> = fs::read_dir(&out_dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .collect();
        assert!(leftovers.is_empty(), "no .tmp files may remain after cancel: {:?}", leftovers);

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn flat_mode_reserved_paths_prevent_in_batch_collision_both_modes() {
        let base = make_temp("flat_collision");
        assert_eq!(normalize_export_structure(None), "preserve_tree");
        assert_eq!(normalize_export_structure(Some("preserve_tree")), "preserve_tree");
        assert_eq!(normalize_export_structure(Some("flat")), "flat");
        assert_eq!(normalize_export_structure(Some("FLAT")), "flat");

        // In-batch collision with `skip` mode (no file on disk): second file auto-renames to _1 instead of silently dropping!
        let mut reserved_skip = HashSet::new();
        let p1 = reserve_export_path(&base.join("IMG_001.jpg"), "skip", &mut reserved_skip).unwrap();
        let p2 = reserve_export_path(&base.join("img_001.JPG"), "skip", &mut reserved_skip).unwrap();
        assert_eq!(p1, base.join("IMG_001.jpg"));
        assert_eq!(p2, base.join("img_001_1.JPG"));

        // Existing file on disk in `skip` mode: returns None (skipped)
        fs::write(&p1, b"existing").unwrap();
        let mut reserved_disk_skip = HashSet::new();
        assert!(reserve_export_path(&base.join("IMG_001.jpg"), "skip", &mut reserved_disk_skip).is_none());

        // Existing file on disk + in-batch collision in `rename` mode: _1 and _2
        let mut reserved_rename = HashSet::new();
        let r1 = reserve_export_path(&base.join("IMG_001.jpg"), "rename", &mut reserved_rename).unwrap();
        let r2 = reserve_export_path(&base.join("IMG_001.jpg"), "rename", &mut reserved_rename).unwrap();
        assert_eq!(r1, base.join("IMG_001_1.jpg"));
        assert_eq!(r2, base.join("IMG_001_2.jpg"));

        let _ = fs::remove_dir_all(&base);
    }
}
