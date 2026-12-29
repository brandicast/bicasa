use std::fs::{self, File};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::ai::models;
use crate::db::queries;
use crate::media::thumbs;
use crate::state::{ensure_storage_dir, AppState, STORAGE_MARKER_FILE};

pub const STORAGE_MIGRATION_PROGRESS_EVENT: &str = "bicasa://storage-migration-progress";
const SMALL_COPY_WORKERS: usize = 6;
const CLEANUP_WORKERS: usize = 4;
const PARALLEL_CLEANUP_THRESHOLD: usize = 64;
const PROGRESS_EMIT_INTERVAL_MS: u64 = 150;

static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageMigrationProgressEvent {
    pub stage: String, // "scanning" | "migrating" | "committing" | "cleaning" | "done"
    pub processed_files: u64,
    pub total_files: u64,
    pub processed_bytes: u64,
    pub total_bytes: u64,
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn emit_progress(
    app: Option<&AppHandle>,
    stage: &str,
    processed_files: u64,
    total_files: u64,
    processed_bytes: u64,
    total_bytes: u64,
) {
    if let Some(handle) = app {
        let _ = handle.emit(
            STORAGE_MIGRATION_PROGRESS_EVENT,
            StorageMigrationProgressEvent {
                stage: stage.to_string(),
                processed_files,
                total_files,
                processed_bytes,
                total_bytes,
            },
        );
    }
}

fn emit_progress_throttled(
    app: Option<&AppHandle>,
    last_emit_ms: &AtomicU64,
    stage: &str,
    processed_files: u64,
    total_files: u64,
    processed_bytes: u64,
    total_bytes: u64,
) {
    let Some(handle) = app else {
        return;
    };
    let now = now_epoch_ms();
    let prev = last_emit_ms.load(Ordering::Relaxed);
    let is_final = total_files > 0 && processed_files >= total_files;
    if !is_final && now.saturating_sub(prev) < PROGRESS_EMIT_INTERVAL_MS {
        return;
    }
    if !is_final
        && last_emit_ms
            .compare_exchange(prev, now, Ordering::Relaxed, Ordering::Relaxed)
            .is_err()
    {
        return;
    }
    if is_final {
        last_emit_ms.store(now, Ordering::Relaxed);
    }
    let _ = handle.emit(
        STORAGE_MIGRATION_PROGRESS_EVENT,
        StorageMigrationProgressEvent {
            stage: stage.to_string(),
            processed_files,
            total_files,
            processed_bytes,
            total_bytes,
        },
    );
}

struct StorageMigrationGuard(Arc<AtomicBool>);

impl Drop for StorageMigrationGuard {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

/// Returns the current MSIX package family name when running inside an MSIX container.
/// Returns `None` for unpackaged builds (NSIS / WiX MSI / dev) and non-Windows targets.
pub fn current_package_family_name() -> Option<String> {
    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::Foundation::{
            APPMODEL_ERROR_NO_PACKAGE, ERROR_INSUFFICIENT_BUFFER, ERROR_SUCCESS,
        };
        use windows_sys::Win32::Storage::Packaging::Appx::GetCurrentPackageFamilyName;

        let mut length: u32 = 0;
        let first_status = unsafe { GetCurrentPackageFamilyName(&mut length, std::ptr::null_mut()) };
        if first_status == APPMODEL_ERROR_NO_PACKAGE {
            return None;
        }
        if first_status != ERROR_INSUFFICIENT_BUFFER || length == 0 {
            return None;
        }

        let mut buf: Vec<u16> = vec![0u16; length as usize];
        let status = unsafe { GetCurrentPackageFamilyName(&mut length, buf.as_mut_ptr()) };
        if status != ERROR_SUCCESS {
            return None;
        }

        let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        let name = String::from_utf16_lossy(&buf[..end]).trim().to_string();
        if name.is_empty() {
            None
        } else {
            Some(name)
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        None
    }
}

fn component_eq_ignore_ascii_case(a: &Component<'_>, b: &Component<'_>) -> bool {
    a.as_os_str()
        .to_string_lossy()
        .eq_ignore_ascii_case(&b.as_os_str().to_string_lossy())
}

/// Resolves a virtualized MSIX `%LOCALAPPDATA%` path to its real host path under
/// `%LOCALAPPDATA%\Packages\<PackageFamilyName>\LocalCache\Local\...` so external
/// processes such as `explorer.exe` open the actual directory.
///
/// Paths outside `local_app_data`, already-remapped paths, or unpackaged runs (`pfn = None`)
/// are returned unchanged.
pub fn resolve_host_explorer_path_with_pfn(
    path: &Path,
    local_app_data: &Path,
    pfn: Option<&str>,
) -> PathBuf {
    let Some(family_name) = pfn.map(str::trim).filter(|s| !s.is_empty()) else {
        return path.to_path_buf();
    };

    let stripped_path = thumbs::strip_verbatim_prefix(path);
    let stripped_local = thumbs::strip_verbatim_prefix(local_app_data);

    let path_comps: Vec<Component<'_>> = stripped_path
        .components()
        .filter(|c| !matches!(c, Component::CurDir))
        .collect();
    let local_comps: Vec<Component<'_>> = stripped_local
        .components()
        .filter(|c| !matches!(c, Component::CurDir))
        .collect();

    if local_comps.is_empty() || path_comps.len() < local_comps.len() {
        return path.to_path_buf();
    }

    let prefix_matches = local_comps
        .iter()
        .zip(path_comps.iter())
        .all(|(l, p)| component_eq_ignore_ascii_case(l, p));
    if !prefix_matches {
        return path.to_path_buf();
    }

    let rest = &path_comps[local_comps.len()..];

    // Guard against remapping container paths (any package) or unvirtualized Temp
    if let Some(first) = rest.first() {
        let first_s = first.as_os_str().to_string_lossy();
        if first_s.eq_ignore_ascii_case("Packages") || first_s.eq_ignore_ascii_case("Temp") {
            return path.to_path_buf();
        }
    }

    let mut mapped = stripped_local
        .join("Packages")
        .join(family_name)
        .join("LocalCache")
        .join("Local");
    for comp in rest {
        mapped.push(comp.as_os_str());
    }
    mapped
}

/// Opens a directory in the system file explorer (Windows Explorer on Windows).
pub fn open_dir_in_explorer(dir: &Path) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

        let target = if let (Some(local_app_data), Some(pfn)) =
            (dirs::data_local_dir(), current_package_family_name())
        {
            let _ = fs::create_dir_all(dir);
            let mapped = resolve_host_explorer_path_with_pfn(dir, &local_app_data, Some(&pfn));
            if mapped.is_dir() {
                mapped
            } else {
                dir.to_path_buf()
            }
        } else {
            dir.to_path_buf()
        };

        let op_w: Vec<u16> = OsStr::new("explore")
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let dir_w: Vec<u16> = target
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let ret = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                op_w.as_ptr(),
                dir_w.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                SW_SHOWNORMAL,
            )
        };
        if (ret as usize) <= 32 {
            return Err(format!("無法開啟資料夾（錯誤碼 {}）", ret as usize));
        }
        return Ok(());
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = dir;
        Ok(())
    }
}

fn is_full_local_drive_path(path: &Path) -> bool {
    #[cfg(target_os = "windows")]
    {
        let stripped = thumbs::strip_verbatim_prefix(path);
        let s = stripped.to_string_lossy();
        let trimmed = s.trim();
        let bytes = trimmed.as_bytes();
        bytes.len() >= 3
            && bytes[0].is_ascii_alphabetic()
            && bytes[1] == b':'
            && (bytes[2] == b'\\' || bytes[2] == b'/')
    }
    #[cfg(not(target_os = "windows"))]
    {
        path.is_absolute()
    }
}

fn extract_drive_letter(path: &Path) -> Option<u8> {
    #[cfg(target_os = "windows")]
    {
        let stripped = thumbs::strip_verbatim_prefix(path);
        let s = stripped.to_string_lossy();
        let bytes = s.trim().as_bytes();
        if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
            Some(bytes[0].to_ascii_lowercase())
        } else {
            None
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = path;
        None
    }
}

fn is_same_volume(src: &Path, dst: &Path) -> bool {
    match (extract_drive_letter(src), extract_drive_letter(dst)) {
        (Some(a), Some(b)) => a == b,
        _ => false,
    }
}

fn is_cross_device_error(err: &std::io::Error) -> bool {
    err.kind() == std::io::ErrorKind::CrossesDevices || err.raw_os_error() == Some(17)
}

/// Resolves symlinks/junctions on the deepest existing ancestor of `target`, strips Windows
/// verbatim prefixes (`\\?\UNC\` / `\\?\`), resolves `.` and `..`, and re-appends non-existing tail segments.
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

    thumbs::strip_verbatim_prefix(&cleaned)
}

fn check_non_nested(from: &Path, to: &Path, label: &str) -> Result<(), String> {
    let from_norm = thumbs::normalize_path_for_compare(from);
    let to_norm = thumbs::normalize_path_for_compare(to);
    if from_norm == to_norm {
        return Ok(());
    }
    if to_norm.starts_with(&from_norm) || from_norm.starts_with(&to_norm) {
        return Err(format!(
            "ERR_STORAGE_NESTED_TRANSITION: 目標路徑與現有{}目錄互為上下層巢狀重疊，請改選其他專屬資料夾",
            label
        ));
    }
    Ok(())
}

/// Validates a custom unified storage directory BEFORE creating any directory or marker on disk.
/// Returns the resolved, case-preserving absolute local path suitable for persistence and disk operations.
pub fn validate_custom_storage_dir(
    state: &AppState,
    target: &Path,
    library_roots: &[String],
) -> Result<PathBuf, String> {
    if target.to_string_lossy().trim().is_empty() {
        return Err("ERR_STORAGE_EMPTY_PATH: 請輸入或選擇有效的快取與 AI 資料目錄".to_string());
    }

    // 1. Reject UNC / network / optical paths on raw input before drive-format check
    if models::is_network_or_unc_path(target) {
        return Err(
            "ERR_STORAGE_NETWORK_PATH: 快取與 AI 資料目錄不支援網路磁碟機（NAS）或 UNC 路徑，請改選本機硬碟或 SSD 資料夾"
                .to_string(),
        );
    }

    // 2. Require a full absolute local drive path (rejects relative & drive-relative paths like `BicasaData` or `D:BicasaData`)
    if !is_full_local_drive_path(target) {
        return Err(
            "ERR_STORAGE_INVALID_PATH: 請輸入包含磁碟代號與斜線的完整本機磁碟路徑（例如 D:\\BicasaData）"
                .to_string(),
        );
    }

    // 3. Canonicalize existing ancestors and re-verify network/drive safety (defeats symlinks/junctions to NAS)
    let resolved = resolve_real_path_preserving_case(target);
    if models::is_network_or_unc_path(&resolved) {
        return Err(
            "ERR_STORAGE_NETWORK_PATH: 快取與 AI 資料目錄不支援網路磁碟機（NAS）或 UNC 路徑，請改選本機硬碟或 SSD 資料夾"
                .to_string(),
        );
    }
    if !is_full_local_drive_path(&resolved) {
        return Err(
            "ERR_STORAGE_INVALID_PATH: 請輸入包含磁碟代號與斜線的完整本機磁碟路徑（例如 D:\\BicasaData）"
                .to_string(),
        );
    }

    let target_norm = thumbs::normalize_path_for_compare(&resolved);

    // 4. Reject drive roots (e.g. C:\, D:\)
    let has_normal_segment = target_norm
        .components()
        .any(|c| matches!(c, Component::Normal(_)));
    if target_norm.parent().is_none() || !has_normal_segment {
        return Err(
            "ERR_STORAGE_DRIVE_ROOT: 快取與 AI 資料目錄不能設為磁碟根目錄，請選擇專屬子資料夾（例如 D:\\BicasaData）"
                .to_string(),
        );
    }

    // 5. Reject Windows system / program directories
    if thumbs::is_windows_system_dir(&target_norm) {
        return Err(
            "ERR_STORAGE_SYSTEM_DIR: 快取與 AI 資料目錄不能設為 Windows 系統或程式目錄，請改選其他專屬子資料夾"
                .to_string(),
        );
    }

    let default_norm = thumbs::normalize_path_for_compare(&state.default_storage_dir);
    let is_default_target = target_norm == default_norm;

    // 6. Reject overlap with any library root
    for root in library_roots {
        let root_norm = thumbs::normalize_path_for_compare(Path::new(root));
        if target_norm == root_norm
            || target_norm.starts_with(&root_norm)
            || root_norm.starts_with(&target_norm)
        {
            return Err(
                "ERR_STORAGE_LIBRARY_OVERLAP: 快取與 AI 資料目錄不可與圖庫根目錄相同或互為上下層目錄"
                    .to_string(),
            );
        }
    }

    // 7. Reject overlap with default_storage_dir (bicasa.db host) and locales_dir when target != default
    //    (Note: locales_dir lives inside default_storage_dir, so restoring to default is allowed.)
    if !is_default_target {
        if target_norm == default_norm
            || target_norm.starts_with(&default_norm)
            || default_norm.starts_with(&target_norm)
        {
            return Err(
                "ERR_STORAGE_DEFAULT_OVERLAP: 自訂目錄不可與核心資料庫目錄（%LOCALAPPDATA%\\Bicasa）互為上下層巢狀目錄"
                    .to_string(),
            );
        }

        let locales_norm = thumbs::normalize_path_for_compare(&state.locales_dir);
        if target_norm == locales_norm
            || target_norm.starts_with(&locales_norm)
            || locales_norm.starts_with(&target_norm)
        {
            return Err(
                "ERR_STORAGE_LOCALES_OVERLAP: 自訂目錄不可與自訂語系資料夾（locales/）相同或互為上下層目錄"
                    .to_string(),
            );
        }
    }

    // 8. Ensure transitions do not nest (exact equality is allowed)
    check_non_nested(&state.current_storage_dir(), &resolved, "資料")?;
    check_non_nested(&state.current_cache_dir(), &resolved.join("cache"), "縮圖快取")?;
    check_non_nested(
        &state.current_face_thumbs_dir(),
        &resolved.join("face_thumbs"),
        "人臉頭像",
    )?;
    check_non_nested(&state.current_models_dir(), &resolved.join("models"), "AI 模型")?;
    check_non_nested(
        &state.current_semantic_dir(),
        &resolved.join("semantic"),
        "語意搜尋",
    )?;

    // 9. Existing directory safety: must be a folder, and if not default and unmarked, must be empty
    if resolved.exists() {
        if !resolved.is_dir() {
            return Err("ERR_STORAGE_NOT_DIR: 指定的路徑不是有效的資料夾".to_string());
        }
        if !is_default_target && !resolved.join(STORAGE_MARKER_FILE).is_file() {
            let is_non_empty = fs::read_dir(&resolved)
                .map_err(|e| format!("ERR_STORAGE_NOT_DIR: 無法讀取目標資料夾：{}", e))?
                .next()
                .is_some();
            if is_non_empty {
                return Err(
                    "ERR_STORAGE_NON_EMPTY_UNMARKED: 目標資料夾不是空的且非 Bicasa 資料目錄。為避免誤動檔案，請改選空資料夾或新建專屬子資料夾（例如 D:\\BicasaData）"
                        .to_string(),
                );
            }
        }
    }

    Ok(resolved)
}

#[derive(Debug, Clone, Copy)]
enum CopyPolicy {
    /// Rebuildable small thumbnails/avatars: atomic .tmp + size check (no per-file sync_all).
    FastSmall,
    /// Durable index files (semantic/): atomic .tmp + sync_all + size check.
    DurableSync,
    /// Critical ONNX model weights (models/): atomic .tmp + sync_all + size + SHA-256.
    ModelVerified,
}

#[derive(Debug, Clone)]
struct MigrationItem {
    src: PathBuf,
    dst: PathBuf,
    size: u64,
    policy: CopyPolicy,
    prefer_rename: bool,
}

#[derive(Default)]
pub struct StagedMigration {
    pub renamed_pairs: Vec<(PathBuf, PathBuf)>,
    pub created_dest_files: Vec<PathBuf>,
    pub created_dest_dirs: Vec<PathBuf>,
    pub sources_to_remove: Vec<PathBuf>,
    pub source_dirs_to_prune: Vec<PathBuf>,
    pub moved_files: u64,
    pub moved_bytes: u64,
    pub total_files: u64,
    pub total_bytes: u64,
}

impl StagedMigration {
    /// Best-effort rollback of same-volume renames, newly copied destination files, and empty directories.
    /// Restores every renamed file back to its original source path and leaves unmigrated sources untouched.
    pub fn rollback(&self) {
        for (src, dst) in self.renamed_pairs.iter().rev() {
            if let Some(parent) = src.parent() {
                let _ = fs::create_dir_all(parent);
            }
            if dst.exists() && !src.exists() {
                if let Err(e) = fs::rename(dst, src) {
                    eprintln!(
                        "warning: failed to rollback renamed file {} -> {}: {}",
                        dst.display(),
                        src.display(),
                        e
                    );
                }
            }
        }
        for file in self.created_dest_files.iter().rev() {
            let _ = fs::remove_file(file);
        }
        for dir in self.created_dest_dirs.iter().rev() {
            let _ = fs::remove_dir(dir);
        }
    }

    /// Best-effort cleanup of old source files after DB & in-memory state have committed.
    /// Uses parallel deletion when there are many files; failures are logged and never roll back DB.
    pub fn commit_cleanup(&self) {
        let count = self.sources_to_remove.len();
        if count > PARALLEL_CLEANUP_THRESHOLD {
            let next_idx = AtomicUsize::new(0);
            let sources = &self.sources_to_remove;
            let worker_count = CLEANUP_WORKERS.min(count);
            std::thread::scope(|s| {
                for _ in 0..worker_count {
                    s.spawn(|| loop {
                        let idx = next_idx.fetch_add(1, Ordering::Relaxed);
                        if idx >= sources.len() {
                            break;
                        }
                        let src = &sources[idx];
                        if let Err(e) = fs::remove_file(src) {
                            eprintln!(
                                "warning: failed to remove migrated source file {}: {}",
                                src.display(),
                                e
                            );
                        }
                    });
                }
            });
        } else {
            for src in &self.sources_to_remove {
                if let Err(e) = fs::remove_file(src) {
                    eprintln!(
                        "warning: failed to remove migrated source file {}: {}",
                        src.display(),
                        e
                    );
                }
            }
        }
        // `source_dirs_to_prune` is appended post-order (children before parents), so forward iteration prunes cleanly.
        for dir in &self.source_dirs_to_prune {
            let _ = fs::remove_dir(dir);
        }
    }
}

fn ensure_dir_tracked_shared(
    dir: &Path,
    created_dirs_mtx: &Mutex<Vec<PathBuf>>,
) -> Result<(), String> {
    if dir.is_dir() {
        return Ok(());
    }
    let mut created_dirs = created_dirs_mtx
        .lock()
        .map_err(|_| "ERR_STORAGE_MIGRATE_FAILED: 目錄追蹤鎖異常".to_string())?;
    if dir.is_dir() {
        return Ok(());
    }
    if dir.exists() {
        return Err(format!(
            "ERR_STORAGE_MIGRATE_FAILED: 目標路徑已存在且不是資料夾：{}",
            dir.display()
        ));
    }
    let mut missing: Vec<PathBuf> = Vec::new();
    let mut cur = Some(dir);
    while let Some(p) = cur {
        if p.exists() {
            break;
        }
        missing.push(p.to_path_buf());
        cur = p.parent();
    }
    fs::create_dir_all(dir).map_err(|e| {
        format!(
            "ERR_STORAGE_MIGRATE_FAILED: 無法建立目標子目錄 {}：{}",
            dir.display(),
            e
        )
    })?;
    for d in missing.into_iter().rev() {
        created_dirs.push(d);
    }
    Ok(())
}

/// Copies `src` to a unique `.tmp` sibling of `dst`, preserves `mtime`, verifies according to `policy`,
/// then atomically renames into `dst`. Never modifies or deletes `src`.
fn copy_file_atomic_verified(
    src: &Path,
    dst: &Path,
    policy: CopyPolicy,
) -> Result<u64, String> {
    let (src_size, src_sha) = match policy {
        CopyPolicy::ModelVerified => {
            let (sz, sha) = models::compute_file_sha256(src)
                .map_err(|e| format!("ERR_STORAGE_MIGRATE_FAILED: {}", e))?;
            (sz, Some(sha))
        }
        CopyPolicy::FastSmall | CopyPolicy::DurableSync => {
            let sz = fs::metadata(src)
                .map_err(|e| {
                    format!(
                        "ERR_STORAGE_MIGRATE_FAILED: 無法讀取來源檔案資訊 {}：{}",
                        src.display(),
                        e
                    )
                })?
                .len();
            (sz, None)
        }
    };
    let use_sync = matches!(policy, CopyPolicy::DurableSync | CopyPolicy::ModelVerified);
    let src_mtime = fs::metadata(src).ok().and_then(|m| m.modified().ok());

    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = dst.with_file_name(format!(
        ".bicasa_tmp_{}_{}_{}.tmp",
        std::process::id(),
        nanos,
        seq
    ));

    let write_and_verify = (|| -> Result<(), String> {
        let mut reader = File::open(src).map_err(|e| {
            format!(
                "ERR_STORAGE_MIGRATE_FAILED: 無法開啟來源檔案 {}：{}",
                src.display(),
                e
            )
        })?;
        let mut writer = File::create(&tmp).map_err(|e| {
            format!(
                "ERR_STORAGE_MIGRATE_FAILED: 無法建立目標暫存檔 {}：{}",
                tmp.display(),
                e
            )
        })?;
        let copied = std::io::copy(&mut reader, &mut writer).map_err(|e| {
            format!(
                "ERR_STORAGE_MIGRATE_FAILED: 複製檔案失敗 {}：{}",
                src.display(),
                e
            )
        })?;
        if let Some(mtime) = src_mtime {
            let _ = writer.set_modified(mtime);
        }
        if use_sync {
            writer.sync_all().map_err(|e| {
                format!(
                    "ERR_STORAGE_MIGRATE_FAILED: 同步目標暫存檔失敗 {}：{}",
                    tmp.display(),
                    e
                )
            })?;
        }
        drop(writer);

        if let Some(expected_sha) = src_sha {
            let (dst_size, dst_sha) = models::compute_file_sha256(&tmp)
                .map_err(|e| format!("ERR_STORAGE_MIGRATE_FAILED: {}", e))?;
            if copied != src_size || dst_size != src_size || dst_sha != expected_sha {
                return Err(format!(
                    "ERR_STORAGE_MIGRATE_FAILED: 複製檔案 SHA-256 或大小校驗不符：{}",
                    src.display()
                ));
            }
        } else {
            let dst_size = fs::metadata(&tmp)
                .map_err(|e| {
                    format!(
                        "ERR_STORAGE_MIGRATE_FAILED: 無法讀取暫存檔資訊 {}：{}",
                        tmp.display(),
                        e
                    )
                })?
                .len();
            if copied != src_size || dst_size != src_size {
                return Err(format!(
                    "ERR_STORAGE_MIGRATE_FAILED: 複製檔案大小不符（來源 {}，目標 {}）：{}",
                    src_size,
                    dst_size,
                    src.display()
                ));
            }
        }
        Ok(())
    })();

    if let Err(e) = write_and_verify {
        let _ = fs::remove_file(&tmp);
        return Err(e);
    }

    if let Err(e) = fs::rename(&tmp, dst) {
        let _ = fs::remove_file(&tmp);
        return Err(format!(
            "ERR_STORAGE_MIGRATE_FAILED: 提交目標檔案失敗 {}：{}",
            dst.display(),
            e
        ));
    }

    Ok(src_size)
}

fn scan_dir_contents_recursive(
    src_root: &Path,
    src_dir: &Path,
    dst_root: &Path,
    policy: CopyPolicy,
    prefer_rename: bool,
    items: &mut Vec<MigrationItem>,
    source_dirs_to_prune: &mut Vec<PathBuf>,
) -> Result<(), String> {
    let entries = fs::read_dir(src_dir).map_err(|e| {
        format!(
            "ERR_STORAGE_MIGRATE_FAILED: 讀取來源目錄失敗 {}：{}",
            src_dir.display(),
            e
        )
    })?;

    for entry in entries {
        let entry = entry
            .map_err(|e| format!("ERR_STORAGE_MIGRATE_FAILED: 遍歷來源目錄失敗：{}", e))?;
        let ft = entry
            .file_type()
            .map_err(|e| format!("ERR_STORAGE_MIGRATE_FAILED: 讀取項目類型失敗：{}", e))?;
        let src_path = entry.path();
        if ft.is_dir() {
            scan_dir_contents_recursive(
                src_root,
                &src_path,
                dst_root,
                policy,
                prefer_rename,
                items,
                source_dirs_to_prune,
            )?;
            source_dirs_to_prune.push(src_path);
        } else if ft.is_file() {
            if thumbs::is_temp_cache_file(&src_path) {
                continue;
            }
            let rel = src_path
                .strip_prefix(src_root)
                .map_err(|e| format!("ERR_STORAGE_MIGRATE_FAILED: 無法計算相對路徑：{}", e))?;
            let dst_path = dst_root.join(rel);
            // Skip collisions: never overwrite destination and never delete unmigrated source
            if dst_path.exists() {
                continue;
            }
            let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
            items.push(MigrationItem {
                src: src_path,
                dst: dst_path,
                size,
                policy,
                prefer_rename,
            });
        }
    }
    Ok(())
}

#[derive(Default)]
struct WorkerOutput {
    renamed_pairs: Vec<(PathBuf, PathBuf)>,
    created_dest_files: Vec<PathBuf>,
    sources_to_remove: Vec<PathBuf>,
    moved_files: u64,
    moved_bytes: u64,
}

#[allow(clippy::too_many_arguments)]
fn execute_batch(
    items: &[MigrationItem],
    worker_limit: usize,
    force_copy_mode: bool,
    created_dirs_mtx: &Mutex<Vec<PathBuf>>,
    processed_files: &AtomicU64,
    processed_bytes: &AtomicU64,
    total_files: u64,
    total_bytes: u64,
    last_emit_ms: &AtomicU64,
    app: Option<&AppHandle>,
    staged: &mut StagedMigration,
) -> Result<(), String> {
    if items.is_empty() {
        return Ok(());
    }

    let worker_count = worker_limit.max(1).min(items.len());
    let next_idx = AtomicUsize::new(0);
    let abort = AtomicBool::new(false);
    let first_err: Mutex<Option<String>> = Mutex::new(None);
    let mut outputs: Vec<WorkerOutput> = Vec::with_capacity(worker_count);

    let set_error = |err: String| {
        abort.store(true, Ordering::SeqCst);
        if let Ok(mut guard) = first_err.lock() {
            if guard.is_none() {
                *guard = Some(err);
            }
        }
    };

    if worker_count == 1 {
        let mut out = WorkerOutput::default();
        for item in items {
            if abort.load(Ordering::Relaxed) {
                break;
            }
            if let Err(e) = process_single_item(item, force_copy_mode, created_dirs_mtx, &mut out)
            {
                set_error(e);
                break;
            }
            let pf = processed_files.fetch_add(1, Ordering::Relaxed) + 1;
            let pb = processed_bytes.fetch_add(item.size, Ordering::Relaxed) + item.size;
            emit_progress_throttled(
                app,
                last_emit_ms,
                "migrating",
                pf,
                total_files,
                pb,
                total_bytes,
            );
        }
        outputs.push(out);
    } else {
        let worker_results: Vec<WorkerOutput> = std::thread::scope(|s| {
            let mut handles = Vec::with_capacity(worker_count);
            for _ in 0..worker_count {
                let next_idx_ref = &next_idx;
                let abort_ref = &abort;
                let set_error_ref = &set_error;
                let pf_ref = processed_files;
                let pb_ref = processed_bytes;
                let emit_ref = last_emit_ms;
                handles.push(s.spawn(move || {
                    let mut out = WorkerOutput::default();
                    loop {
                        if abort_ref.load(Ordering::Relaxed) {
                            break;
                        }
                        let idx = next_idx_ref.fetch_add(1, Ordering::Relaxed);
                        if idx >= items.len() {
                            break;
                        }
                        let item = &items[idx];
                        if let Err(e) =
                            process_single_item(item, force_copy_mode, created_dirs_mtx, &mut out)
                        {
                            set_error_ref(e);
                            break;
                        }
                        let pf = pf_ref.fetch_add(1, Ordering::Relaxed) + 1;
                        let pb = pb_ref.fetch_add(item.size, Ordering::Relaxed) + item.size;
                        emit_progress_throttled(
                            app,
                            emit_ref,
                            "migrating",
                            pf,
                            total_files,
                            pb,
                            total_bytes,
                        );
                    }
                    out
                }));
            }
            handles
                .into_iter()
                .map(|h| h.join().unwrap_or_default())
                .collect()
        });
        outputs = worker_results;
    }

    // Merge EVERY worker's tracked mutations BEFORE returning any error so rollback covers all work
    for out in outputs {
        staged.renamed_pairs.extend(out.renamed_pairs);
        staged.created_dest_files.extend(out.created_dest_files);
        staged.sources_to_remove.extend(out.sources_to_remove);
        staged.moved_files = staged.moved_files.saturating_add(out.moved_files);
        staged.moved_bytes = staged.moved_bytes.saturating_add(out.moved_bytes);
    }

    if let Ok(mut guard) = first_err.lock() {
        if let Some(err) = guard.take() {
            return Err(err);
        }
    }
    Ok(())
}

fn process_single_item(
    item: &MigrationItem,
    force_copy_mode: bool,
    created_dirs_mtx: &Mutex<Vec<PathBuf>>,
    out: &mut WorkerOutput,
) -> Result<(), String> {
    if let Some(parent) = item.dst.parent() {
        ensure_dir_tracked_shared(parent, created_dirs_mtx)?;
    }

    if !force_copy_mode && item.prefer_rename {
        match fs::rename(&item.src, &item.dst) {
            Ok(()) => {
                out.renamed_pairs.push((item.src.clone(), item.dst.clone()));
                out.moved_files += 1;
                out.moved_bytes = out.moved_bytes.saturating_add(item.size);
                return Ok(());
            }
            Err(e) if is_cross_device_error(&e) => {
                // Fall through to cross-volume atomic copy path
            }
            Err(e) => {
                return Err(format!(
                    "ERR_STORAGE_MIGRATE_FAILED: 搬移檔案失敗 {} -> {}：{}",
                    item.src.display(),
                    item.dst.display(),
                    e
                ));
            }
        }
    }

    let len = copy_file_atomic_verified(&item.src, &item.dst, item.policy)?;
    out.created_dest_files.push(item.dst.clone());
    out.sources_to_remove.push(item.src.clone());
    out.moved_files += 1;
    out.moved_bytes = out.moved_bytes.saturating_add(len);
    Ok(())
}

fn stage_storage_migration_internal(
    old_cache: &Path,
    old_face_thumbs: &Path,
    old_models: &Path,
    old_semantic: &Path,
    target: &Path,
    force_copy_mode: bool,
    app: Option<&AppHandle>,
) -> Result<StagedMigration, String> {
    emit_progress(app, "scanning", 0, 0, 0, 0);

    let mut small_items: Vec<MigrationItem> = Vec::new();
    let mut durable_items: Vec<MigrationItem> = Vec::new();
    let mut source_dirs_to_prune: Vec<PathBuf> = Vec::new();

    // 1. Cache (thumbs/ and previews/) — fast path / parallel copy without per-file sync_all
    let dst_cache = target.join("cache");
    if thumbs::normalize_path_for_compare(old_cache)
        != thumbs::normalize_path_for_compare(&dst_cache)
    {
        let prefer_rename = !force_copy_mode && is_same_volume(old_cache, &dst_cache);
        for sub in ["thumbs", "previews"] {
            let src_sub = old_cache.join(sub);
            if src_sub.is_dir() {
                let dst_sub = dst_cache.join(sub);
                scan_dir_contents_recursive(
                    &src_sub,
                    &src_sub,
                    &dst_sub,
                    CopyPolicy::FastSmall,
                    prefer_rename,
                    &mut small_items,
                    &mut source_dirs_to_prune,
                )?;
            }
        }
    }

    // 2. Face thumbnails — fast path / parallel copy without per-file sync_all
    let dst_face = target.join("face_thumbs");
    if old_face_thumbs.is_dir()
        && thumbs::normalize_path_for_compare(old_face_thumbs)
            != thumbs::normalize_path_for_compare(&dst_face)
    {
        let prefer_rename = !force_copy_mode && is_same_volume(old_face_thumbs, &dst_face);
        scan_dir_contents_recursive(
            old_face_thumbs,
            old_face_thumbs,
            &dst_face,
            CopyPolicy::FastSmall,
            prefer_rename,
            &mut small_items,
            &mut source_dirs_to_prune,
        )?;
    }

    // 3. AI models — sync_all + SHA-256 verification (or same-volume rename)
    let dst_models = target.join("models");
    if thumbs::normalize_path_for_compare(old_models)
        != thumbs::normalize_path_for_compare(&dst_models)
    {
        let prefer_rename = !force_copy_mode && is_same_volume(old_models, &dst_models);
        for spec in models::MODEL_PROFILES {
            let src_profile = models::profile_dir(old_models, spec.id);
            if !src_profile.is_dir() {
                continue;
            }
            let dst_profile = models::profile_dir(&dst_models, spec.id);
            for fname in [spec.det_filename, spec.rec_filename, "manifest.json"] {
                let src_file = src_profile.join(fname);
                if !src_file.is_file() {
                    continue;
                }
                let dst_file = dst_profile.join(fname);
                if dst_file.exists() {
                    continue;
                }
                let size = fs::metadata(&src_file).map(|m| m.len()).unwrap_or(0);
                durable_items.push(MigrationItem {
                    src: src_file,
                    dst: dst_file,
                    size,
                    policy: CopyPolicy::ModelVerified,
                    prefer_rename,
                });
            }
            source_dirs_to_prune.push(src_profile);
        }
    }

    // 4. Optional semantic index — ONLY staged if source exists (sync_all on cross-volume copy)
    let dst_semantic = target.join("semantic");
    let create_semantic_root = old_semantic.is_dir()
        && thumbs::normalize_path_for_compare(old_semantic)
            != thumbs::normalize_path_for_compare(&dst_semantic);
    if create_semantic_root {
        let prefer_rename = !force_copy_mode && is_same_volume(old_semantic, &dst_semantic);
        scan_dir_contents_recursive(
            old_semantic,
            old_semantic,
            &dst_semantic,
            CopyPolicy::DurableSync,
            prefer_rename,
            &mut durable_items,
            &mut source_dirs_to_prune,
        )?;
    }

    let total_files = (small_items.len() + durable_items.len()) as u64;
    let total_bytes: u64 = small_items
        .iter()
        .chain(durable_items.iter())
        .map(|i| i.size)
        .sum();

    let mut staged = StagedMigration {
        source_dirs_to_prune,
        total_files,
        total_bytes,
        ..Default::default()
    };

    emit_progress(app, "migrating", 0, total_files, 0, total_bytes);

    let created_dirs_mtx: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());
    let processed_files = AtomicU64::new(0);
    let processed_bytes = AtomicU64::new(0);
    let last_emit_ms = AtomicU64::new(now_epoch_ms());

    let run_res = (|| -> Result<(), String> {
        if create_semantic_root {
            ensure_dir_tracked_shared(&dst_semantic, &created_dirs_mtx)?;
        }
        // Small rebuildable files: parallel workers on cross-volume copy (fast sequential rename on same volume)
        let small_workers = if !force_copy_mode
            && small_items.iter().all(|i| i.prefer_rename)
        {
            1
        } else {
            SMALL_COPY_WORKERS
        };
        execute_batch(
            &small_items,
            small_workers,
            force_copy_mode,
            &created_dirs_mtx,
            &processed_files,
            &processed_bytes,
            total_files,
            total_bytes,
            &last_emit_ms,
            app,
            &mut staged,
        )?;

        // Durable files (models & semantic): sequential to avoid large-file thrashing and keep rollback deterministic
        execute_batch(
            &durable_items,
            1,
            force_copy_mode,
            &created_dirs_mtx,
            &processed_files,
            &processed_bytes,
            total_files,
            total_bytes,
            &last_emit_ms,
            app,
            &mut staged,
        )?;
        Ok(())
    })();

    if let Ok(mut dirs) = created_dirs_mtx.lock() {
        staged.created_dest_dirs.extend(dirs.drain(..));
    }

    if let Err(e) = run_res {
        staged.rollback();
        return Err(e);
    }

    Ok(staged)
}

/// Phase 1 of two-phase storage migration: moves (same-volume rename) or copies and verifies
/// all managed files into `target` with full rollback on error.
/// Does NOT create `target/semantic` when `old_semantic` does not exist.
pub fn stage_storage_migration(
    old_cache: &Path,
    old_face_thumbs: &Path,
    old_models: &Path,
    old_semantic: &Path,
    target: &Path,
    app: Option<&AppHandle>,
) -> Result<StagedMigration, String> {
    stage_storage_migration_internal(
        old_cache,
        old_face_thumbs,
        old_models,
        old_semantic,
        target,
        false,
        app,
    )
}

/// Safely migrates cache, face thumbnails, AI models, and optional semantic index to `target`.
#[cfg(test)]
pub fn migrate_storage_dir(
    old_cache: &Path,
    old_face_thumbs: &Path,
    old_models: &Path,
    old_semantic: &Path,
    target: &Path,
) -> Result<(u64, u64), String> {
    let staged = stage_storage_migration(
        old_cache,
        old_face_thumbs,
        old_models,
        old_semantic,
        target,
        None,
    )?;
    staged.commit_cleanup();
    Ok((staged.moved_files, staged.moved_bytes))
}

/// Validates concurrency guards and target path, optionally stages/verifies existing data,
/// commits `app_settings` + `RwLock` atomically, then removes old source files.
pub fn set_storage_dir_inner(
    state: &AppState,
    path: Option<&str>,
    migrate_existing: bool,
    app: Option<&AppHandle>,
) -> Result<(), String> {
    // 1. Exclusive reentrancy lock
    if state
        .storage_migration_running
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err(
            "ERR_STORAGE_MIGRATION_RUNNING: 資料目錄搬移進行中，請稍候再試".to_string(),
        );
    }
    let _migration_guard = StorageMigrationGuard(state.storage_migration_running.clone());

    // 2. Non-interruptible concurrency guards
    if state.model_download_running.load(Ordering::SeqCst) {
        return Err(
            "ERR_STORAGE_DOWNLOAD_RUNNING: AI 模型下載進行中，請先取消或等待完成後再變更資料目錄"
                .to_string(),
        );
    }
    if state.batch_export_running.load(Ordering::SeqCst) {
        return Err(
            "ERR_STORAGE_EXPORT_RUNNING: 批次匯出進行中，請先取消或等待完成後再變更資料目錄"
                .to_string(),
        );
    }
    if state.cache_prune_running.load(Ordering::SeqCst) {
        return Err(
            "ERR_STORAGE_PRUNE_RUNNING: 快取清理進行中，請稍候再變更資料目錄".to_string(),
        );
    }

    // 3. Resolve and validate target BEFORE stopping face scan or video transcodes
    let raw_target = match path.map(str::trim).filter(|s| !s.is_empty()) {
        None => state.default_storage_dir.clone(),
        Some(raw) => PathBuf::from(raw),
    };
    let library_roots: Vec<String> = {
        let conn = state.open_read_conn()?;
        queries::list_library_roots(&conn)?
            .into_iter()
            .map(|r| r.path)
            .collect()
    };
    let resolved = validate_custom_storage_dir(state, &raw_target, &library_roots)?;

    let is_default = thumbs::normalize_path_for_compare(&resolved)
        == thumbs::normalize_path_for_compare(&state.default_storage_dir);
    let (target, persist_value) = if is_default {
        (state.default_storage_dir.clone(), None)
    } else {
        let abs_str = resolved.to_string_lossy().to_string();
        (resolved, Some(abs_str))
    };

    // 4. Stop interruptible background work only after target validation succeeds
    if state.face_scan_running.load(Ordering::SeqCst) {
        state.stop_and_wait_face_scan(Duration::from_millis(1500));
        if state.face_scan_running.load(Ordering::SeqCst) {
            return Err(
                "ERR_STORAGE_FACE_SCAN_RUNNING: 人臉掃描尚未完全停止，請稍候再變更資料目錄"
                    .to_string(),
            );
        }
    }
    state.cancel_all_video_transcodes();
    state.wait_for_transcodes_to_finish(Duration::from_millis(1500));

    let old_cache = state.current_cache_dir();
    let old_face_thumbs = state.current_face_thumbs_dir();
    let old_models = state.current_models_dir();
    let old_semantic = state.current_semantic_dir();

    // 5. Ensure target layout & Phase 1 (rename on same volume or parallel copy+verify across volumes)
    ensure_storage_dir(&target)?;
    let staged = if migrate_existing {
        Some(stage_storage_migration(
            &old_cache,
            &old_face_thumbs,
            &old_models,
            &old_semantic,
            &target,
            app,
        )?)
    } else {
        None
    };

    let (total_files, total_bytes) = staged
        .as_ref()
        .map(|s| (s.total_files, s.total_bytes))
        .unwrap_or((0, 0));

    // 6. Phase 2: Commit SQLite settings in a single transaction, clearing legacy split keys
    emit_progress(app, "committing", total_files, total_files, total_bytes, total_bytes);
    let db_res = (|| -> Result<(), String> {
        let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
        conn.execute_batch("BEGIN IMMEDIATE;")
            .map_err(|e| format!("開始儲存設定交易失敗：{}", e))?;
        let tx_res = (|| -> Result<(), String> {
            match persist_value {
                None => queries::delete_setting(&conn, "storage_dir")?,
                Some(ref val) => queries::set_setting(&conn, "storage_dir", val)?,
            }
            queries::delete_setting(&conn, "cache_dir")?;
            queries::delete_setting(&conn, "ai_models_dir")?;
            Ok(())
        })();
        match tx_res {
            Ok(()) => {
                conn.execute_batch("COMMIT;")
                    .map_err(|e| format!("提交儲存設定交易失敗：{}", e))?;
                Ok(())
            }
            Err(e) => {
                let _ = conn.execute_batch("ROLLBACK;");
                Err(e)
            }
        }
    })();

    if let Err(e) = db_res {
        if let Some(ref s) = staged {
            s.rollback();
        }
        return Err(e);
    }

    // Hot-switch in-memory state
    if let Ok(mut guard) = state.storage_dir.write() {
        *guard = target;
    }
    if let Ok(mut guard) = state.legacy_cache_dir.write() {
        *guard = None;
    }
    if let Ok(mut guard) = state.legacy_models_dir.write() {
        *guard = None;
    }

    // 7. Phase 3: Best-effort cleanup of old source files/empty dirs after DB & memory commit
    if let Some(s) = staged {
        if !s.sources_to_remove.is_empty() || !s.source_dirs_to_prune.is_empty() {
            emit_progress(app, "cleaning", total_files, total_files, total_bytes, total_bytes);
        }
        s.commit_cleanup();
    }

    emit_progress(app, "done", total_files, total_files, total_bytes, total_bytes);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::{
        ensure_cache_subdirs, ensure_models_dir, CACHE_MARKER_FILE, MODELS_MARKER_FILE,
    };

    fn make_temp_base(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "bicasa_storage_test_{}_{}_{}",
            label,
            std::process::id(),
            nanos
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn fake_thumb_name(id: u64, size: u32) -> String {
        format!("{:040x}_{}.webp", id, size)
    }

    fn write_aged_file(path: &Path, bytes: &[u8], age_secs: u64) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, bytes).unwrap();
        let target_time = SystemTime::now() - Duration::from_secs(age_secs);
        let f = fs::OpenOptions::new().write(true).open(path).unwrap();
        f.set_modified(target_time).unwrap();
    }

    #[test]
    fn validate_custom_storage_dir_security_rules() {
        let root = make_temp_base("validate");
        let app_data = root.join("app_data");
        let lib_root = root.join("photos");
        fs::create_dir_all(&lib_root).unwrap();

        let state = AppState::for_test(&app_data).unwrap();
        let lib_roots = vec![lib_root.to_string_lossy().to_string()];

        // UNC / network paths
        for unc in [r"\\nas\share\bicasa", "//nas/share/bicasa"] {
            let err = validate_custom_storage_dir(&state, Path::new(unc), &lib_roots).unwrap_err();
            assert!(err.starts_with("ERR_STORAGE_NETWORK_PATH:"), "got {}", err);
        }

        // Relative and drive-relative paths (P3D-BUG-03)
        for rel in ["BicasaData", "D:BicasaData", r".\tmp", r"..\other"] {
            let err = validate_custom_storage_dir(&state, Path::new(rel), &lib_roots).unwrap_err();
            assert!(
                err.starts_with("ERR_STORAGE_INVALID_PATH:"),
                "expected ERR_STORAGE_INVALID_PATH for {:?}, got {}",
                rel,
                err
            );
        }

        // Drive roots & Windows system directories
        #[cfg(target_os = "windows")]
        {
            for root_dir in [r"C:\", r"D:\"] {
                let err = validate_custom_storage_dir(&state, Path::new(root_dir), &lib_roots)
                    .unwrap_err();
                assert!(err.starts_with("ERR_STORAGE_DRIVE_ROOT:"), "got {}", err);
            }
            for sys_dir in [r"C:\Windows", r"C:\Program Files\BicasaData"] {
                let err = validate_custom_storage_dir(&state, Path::new(sys_dir), &lib_roots)
                    .unwrap_err();
                assert!(err.starts_with("ERR_STORAGE_SYSTEM_DIR:"), "got {}", err);
            }
        }

        // Overlap with library_roots
        assert!(validate_custom_storage_dir(&state, &lib_root, &lib_roots)
            .unwrap_err()
            .starts_with("ERR_STORAGE_LIBRARY_OVERLAP:"));
        assert!(
            validate_custom_storage_dir(&state, &lib_root.join("storage"), &lib_roots)
                .unwrap_err()
                .starts_with("ERR_STORAGE_LIBRARY_OVERLAP:")
        );
        assert!(validate_custom_storage_dir(&state, &root, &lib_roots)
            .unwrap_err()
            .starts_with("ERR_STORAGE_LIBRARY_OVERLAP:"));

        // Overlap with locales_dir & default_storage_dir (when target != default)
        assert!(validate_custom_storage_dir(&state, &state.locales_dir, &lib_roots).is_err());
        assert!(
            validate_custom_storage_dir(&state, &state.locales_dir.join("sub"), &lib_roots).is_err()
        );
        assert!(
            validate_custom_storage_dir(&state, &app_data.join("nested"), &lib_roots)
                .unwrap_err()
                .starts_with("ERR_STORAGE_DEFAULT_OVERLAP:")
        );

        // Reject existing non-empty unmarked folder
        let unmarked = root.join("unmarked");
        fs::create_dir_all(&unmarked).unwrap();
        fs::write(unmarked.join("family.jpg"), b"keep").unwrap();
        assert!(validate_custom_storage_dir(&state, &unmarked, &lib_roots)
            .unwrap_err()
            .starts_with("ERR_STORAGE_NON_EMPTY_UNMARKED:"));

        // Allow empty dir, non-existent new dir, marked dir, and restoring back to default
        let empty_dir = root.join("empty_ok");
        fs::create_dir_all(&empty_dir).unwrap();
        let resolved_empty = validate_custom_storage_dir(&state, &empty_dir, &lib_roots).unwrap();
        assert!(resolved_empty.is_absolute());
        assert!(!resolved_empty.to_string_lossy().starts_with(r"\\?\"));

        let new_dir = root.join("brand_new_storage");
        assert!(!new_dir.exists());
        let resolved_new = validate_custom_storage_dir(&state, &new_dir, &lib_roots).unwrap();
        assert!(resolved_new.is_absolute());
        assert!(!new_dir.exists(), "validation must not create directories");

        fs::write(unmarked.join(STORAGE_MARKER_FILE), b"bicasa-storage-v1\n").unwrap();
        assert!(validate_custom_storage_dir(&state, &unmarked, &lib_roots).is_ok());

        assert!(
            validate_custom_storage_dir(&state, &app_data, &lib_roots).is_ok(),
            "restoring back to default_storage_dir must be allowed"
        );

        // Reject nested transition against a legacy cache path
        let legacy_cache = root.join("legacy_cache");
        ensure_cache_subdirs(&legacy_cache).unwrap();
        *state.legacy_cache_dir.write().unwrap() = Some(legacy_cache.clone());
        assert!(
            validate_custom_storage_dir(&state, &legacy_cache, &lib_roots).is_err(),
            "target/cache would nest inside legacy_cache"
        );

        drop(state);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn migrate_storage_dir_moves_all_managed_subdirs_and_keeps_isolation() {
        let root = make_temp_base("migrate");
        let src = root.join("src_storage");
        let dst = root.join("dst_storage");
        ensure_storage_dir(&src).unwrap();

        let thumb = src
            .join("cache")
            .join("thumbs")
            .join("aa")
            .join(fake_thumb_name(1, 384));
        let preview = src
            .join("cache")
            .join("previews")
            .join("bb")
            .join(format!("{:040x}_preview.jpg", 2));
        let cache_tmp = src
            .join("cache")
            .join("thumbs")
            .join("aa")
            .join("inflight.tmp");
        let face = src.join("face_thumbs").join("01").join("1.webp");
        let face_tmp = src
            .join("face_thumbs")
            .join("01")
            .join(".bicasa_tmp_1_2.tmp");
        let det = src.join("models").join("buffalo_sc").join("det_500m.onnx");
        let rec = src.join("models").join("buffalo_sc").join("w600k_mbf.onnx");
        let manifest = src.join("models").join("buffalo_sc").join("manifest.json");

        write_aged_file(&thumb, b"thumb-bytes", 3600);
        write_aged_file(&preview, b"preview-bytes", 3600);
        write_aged_file(&cache_tmp, b"tmp-bytes", 3600);
        write_aged_file(&face, b"face-webp", 3600);
        write_aged_file(&face_tmp, b"face-tmp", 3600);
        write_aged_file(&det, &vec![0x11u8; 2048], 3600);
        write_aged_file(&rec, &vec![0x22u8; 2048], 3600);
        write_aged_file(&manifest, b"{}", 3600);

        // First test without semantic/: destination semantic/ must NOT be created
        ensure_storage_dir(&dst).unwrap();
        let (moved_files, _moved_bytes) = migrate_storage_dir(
            &src.join("cache"),
            &src.join("face_thumbs"),
            &src.join("models"),
            &src.join("semantic"),
            &dst,
        )
        .unwrap();
        assert_eq!(moved_files, 6);
        assert!(
            !dst.join("semantic").exists(),
            "semantic/ must not be pre-created"
        );
        assert!(!thumb.exists());
        assert!(!preview.exists());
        assert!(!face.exists());
        assert!(!det.exists());
        assert!(cache_tmp.exists(), "cache temp file must be skipped");
        assert!(face_tmp.exists(), "face temp file must be skipped");
        assert!(dst
            .join("cache")
            .join("thumbs")
            .join("aa")
            .join(fake_thumb_name(1, 384))
            .is_file());
        assert!(dst
            .join("cache")
            .join("previews")
            .join("bb")
            .join(format!("{:040x}_preview.jpg", 2))
            .is_file());
        assert!(dst.join("face_thumbs").join("01").join("1.webp").is_file());
        assert!(dst
            .join("models")
            .join("buffalo_sc")
            .join("det_500m.onnx")
            .is_file());
        assert!(dst
            .join("models")
            .join("buffalo_sc")
            .join("w600k_mbf.onnx")
            .is_file());
        assert!(dst
            .join("models")
            .join("buffalo_sc")
            .join("manifest.json")
            .is_file());

        // Verify optional semantic/ migrates when present
        let sem_file = src.join("semantic").join("index.bin");
        write_aged_file(&sem_file, b"vec-data", 10);
        migrate_storage_dir(
            &src.join("cache"),
            &src.join("face_thumbs"),
            &src.join("models"),
            &src.join("semantic"),
            &dst,
        )
        .unwrap();
        assert!(!sem_file.exists());
        assert!(dst.join("semantic").join("index.bin").is_file());

        // Verify prune & clear on dst/cache NEVER touch sibling face_thumbs/ or models/
        let dst_cache = dst.join("cache");
        let dst_face = dst.join("face_thumbs").join("01").join("1.webp");
        let dst_det = dst.join("models").join("buffalo_sc").join("det_500m.onnx");
        assert!(dst_cache.join(CACHE_MARKER_FILE).is_file());
        assert!(dst.join("models").join(MODELS_MARKER_FILE).is_file());

        let prune_res = thumbs::prune_cache_dir(&dst_cache, 1);
        assert!(prune_res.deleted_files >= 1);
        assert!(
            dst_face.is_file(),
            "prune_cache_dir must never touch face_thumbs/"
        );
        assert!(dst_det.is_file(), "prune_cache_dir must never touch models/");

        let _ = thumbs::clear_cache_dir(&dst_cache);
        assert!(
            dst_face.is_file(),
            "clear_cache_dir must never touch face_thumbs/"
        );
        assert!(dst_det.is_file(), "clear_cache_dir must never touch models/");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn same_volume_fast_path_and_rollback() {
        let root = make_temp_base("same_vol");
        let src = root.join("src_storage");
        let dst = root.join("dst_storage");
        ensure_storage_dir(&src).unwrap();
        ensure_storage_dir(&dst).unwrap();

        let src_thumb = src
            .join("cache")
            .join("thumbs")
            .join("aa")
            .join(fake_thumb_name(10, 384));
        let src_face = src.join("face_thumbs").join("0a").join("10.webp");
        let src_det = src.join("models").join("buffalo_sc").join("det_500m.onnx");
        write_aged_file(&src_thumb, b"fast-thumb", 100);
        write_aged_file(&src_face, b"fast-face", 100);
        write_aged_file(&src_det, &vec![0x77u8; 2048], 100);

        if is_same_volume(&src, &dst) {
            let staged = stage_storage_migration(
                &src.join("cache"),
                &src.join("face_thumbs"),
                &src.join("models"),
                &src.join("semantic"),
                &dst,
                None,
            )
            .unwrap();
            assert_eq!(staged.renamed_pairs.len(), 3);
            assert!(staged.created_dest_files.is_empty());
            assert!(!src_thumb.exists());
            assert!(!src_face.exists());
            assert!(!src_det.exists());

            // Simulate DB commit failure -> rollback must move every renamed file back!
            staged.rollback();
            assert_eq!(fs::read(&src_thumb).unwrap(), b"fast-thumb");
            assert_eq!(fs::read(&src_face).unwrap(), b"fast-face");
            assert_eq!(fs::read(&src_det).unwrap().len(), 2048);
            assert!(!dst
                .join("cache")
                .join("thumbs")
                .join("aa")
                .join(fake_thumb_name(10, 384))
                .exists());
            assert!(!dst.join("face_thumbs").join("0a").join("10.webp").exists());
            assert!(!dst
                .join("models")
                .join("buffalo_sc")
                .join("det_500m.onnx")
                .exists());
        }

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn parallel_cross_volume_copy_many_files_and_rollback() {
        let root = make_temp_base("parallel");
        let src = root.join("src_storage");
        let dst = root.join("dst_storage");
        ensure_storage_dir(&src).unwrap();
        ensure_storage_dir(&dst).unwrap();

        let mut expected_thumbs: Vec<(PathBuf, PathBuf, Vec<u8>)> = Vec::new();
        for i in 0..80u64 {
            let name = fake_thumb_name(i + 1, 384);
            let sub = format!("{:02x}", i % 16);
            let payload = format!("thumb-payload-{}", i).into_bytes();
            let sp = src.join("cache").join("thumbs").join(&sub).join(&name);
            let dp = dst.join("cache").join("thumbs").join(&sub).join(&name);
            write_aged_file(&sp, &payload, 600);
            expected_thumbs.push((sp, dp, payload));
        }
        let mut expected_faces: Vec<(PathBuf, PathBuf, Vec<u8>)> = Vec::new();
        for i in 0..40u64 {
            let sub = format!("{:02x}", i % 8);
            let name = format!("{}.webp", i + 1);
            let payload = format!("face-payload-{}", i).into_bytes();
            let sp = src.join("face_thumbs").join(&sub).join(&name);
            let dp = dst.join("face_thumbs").join(&sub).join(&name);
            write_aged_file(&sp, &payload, 600);
            expected_faces.push((sp, dp, payload));
        }
        let det = src.join("models").join("buffalo_sc").join("det_500m.onnx");
        let rec = src.join("models").join("buffalo_sc").join("w600k_mbf.onnx");
        write_aged_file(&det, &vec![0xAAu8; 2048], 600);
        write_aged_file(&rec, &vec![0xBBu8; 2048], 600);

        // 1. Force parallel cross-volume copy & verify zero missing / corrupt files + parallel cleanup (>64 files)
        let staged = stage_storage_migration_internal(
            &src.join("cache"),
            &src.join("face_thumbs"),
            &src.join("models"),
            &src.join("semantic"),
            &dst,
            true,
            None,
        )
        .unwrap();
        assert_eq!(staged.moved_files, 122);
        assert!(staged.renamed_pairs.is_empty());
        assert_eq!(staged.created_dest_files.len(), 122);

        staged.commit_cleanup();
        for (sp, dp, payload) in expected_thumbs.iter().chain(expected_faces.iter()) {
            assert!(!sp.exists(), "source should be cleaned: {}", sp.display());
            assert_eq!(fs::read(dp).unwrap(), *payload);
        }
        assert!(!det.exists());
        assert!(dst
            .join("models")
            .join("buffalo_sc")
            .join("det_500m.onnx")
            .is_file());

        // 2. Parallel copy mid-migration failure must roll back all staged files and leave all sources intact
        let bad_dst = root.join("bad_dst");
        ensure_storage_dir(&bad_dst).unwrap();
        fs::write(bad_dst.join("models").join("buffalo_sc"), b"blocker").unwrap();

        let err = stage_storage_migration_internal(
            &dst.join("cache"),
            &dst.join("face_thumbs"),
            &dst.join("models"),
            &dst.join("semantic"),
            &bad_dst,
            true,
            None,
        );
        assert!(
            err.err()
                .unwrap_or_default()
                .starts_with("ERR_STORAGE_MIGRATE_FAILED:")
        );
        for (_, dp, payload) in expected_thumbs.iter().chain(expected_faces.iter()) {
            assert_eq!(
                fs::read(dp).unwrap(),
                *payload,
                "source must remain intact on rollback"
            );
        }
        assert!(!bad_dst
            .join("cache")
            .join("thumbs")
            .join("00")
            .join(fake_thumb_name(1, 384))
            .exists());
        assert!(!bad_dst.join("face_thumbs").join("00").join("1.webp").exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn migration_failure_rolls_back_and_collision_preserves_sources() {
        let root = make_temp_base("rollback");
        let app_data = root.join("app_data");
        let state = AppState::for_test(&app_data).unwrap();

        let src_thumb = app_data
            .join("cache")
            .join("thumbs")
            .join("aa")
            .join(fake_thumb_name(1, 384));
        let src_face_1 = app_data.join("face_thumbs").join("01").join("1.webp");
        let src_face_2 = app_data.join("face_thumbs").join("01").join("2.webp");
        let src_det = app_data
            .join("models")
            .join("buffalo_sc")
            .join("det_500m.onnx");
        let src_rec = app_data
            .join("models")
            .join("buffalo_sc")
            .join("w600k_mbf.onnx");
        write_aged_file(&src_thumb, b"thumb-ok", 100);
        write_aged_file(&src_face_1, b"old-src", 100);
        write_aged_file(&src_face_2, b"move-me", 100);
        write_aged_file(&src_det, &vec![0x55u8; 2048], 100);
        write_aged_file(&src_rec, &vec![0x66u8; 2048], 100);

        // 1. Mid-migration failure (same-volume rename rollback): blocking file at bad_dst/models/buffalo_sc
        let bad_dst = root.join("bad_dst");
        ensure_storage_dir(&bad_dst).unwrap();
        fs::write(bad_dst.join("models").join("buffalo_sc"), b"blocker").unwrap();
        let bad_dst_str = bad_dst.to_string_lossy().to_string();

        let err = set_storage_dir_inner(&state, Some(&bad_dst_str), true, None).unwrap_err();
        assert!(err.starts_with("ERR_STORAGE_MIGRATE_FAILED:"), "got {}", err);

        // All source files must remain 100% intact (restored from rename if same volume)
        assert_eq!(fs::read(&src_thumb).unwrap(), b"thumb-ok");
        assert_eq!(fs::read(&src_face_1).unwrap(), b"old-src");
        assert_eq!(fs::read(&src_face_2).unwrap(), b"move-me");
        assert_eq!(fs::read(&src_det).unwrap().len(), 2048);
        assert_eq!(fs::read(&src_rec).unwrap().len(), 2048);

        // Newly staged destination files must be rolled back
        assert!(!bad_dst
            .join("cache")
            .join("thumbs")
            .join("aa")
            .join(fake_thumb_name(1, 384))
            .exists());
        assert!(!bad_dst.join("face_thumbs").join("01").join("1.webp").exists());
        assert!(!bad_dst.join("face_thumbs").join("01").join("2.webp").exists());

        // State, DB & lock must remain clean / unchanged
        assert_eq!(state.current_storage_dir(), app_data);
        assert!(!state.storage_migration_running.load(Ordering::SeqCst));
        {
            let conn = state.db.lock().unwrap();
            assert!(queries::get_setting(&conn, "storage_dir").unwrap().is_none());
        }

        // 2. Destination filename collision: keep existing dst file & keep unmigrated src file
        let coll_dst = root.join("coll_dst");
        ensure_storage_dir(&coll_dst).unwrap();
        let existing_face = coll_dst.join("face_thumbs").join("01").join("1.webp");
        write_aged_file(&existing_face, b"existing-dst", 100);
        let coll_dst_str = coll_dst.to_string_lossy().to_string();

        set_storage_dir_inner(&state, Some(&coll_dst_str), true, None).unwrap();
        assert_eq!(fs::read(&existing_face).unwrap(), b"existing-dst");
        assert_eq!(fs::read(&src_face_1).unwrap(), b"old-src");
        assert!(!src_face_2.exists());
        assert_eq!(
            fs::read(coll_dst.join("face_thumbs").join("01").join("2.webp")).unwrap(),
            b"move-me"
        );
        assert!(!src_thumb.exists());
        assert!(!src_det.exists());
        assert!(coll_dst
            .join("models")
            .join("buffalo_sc")
            .join("det_500m.onnx")
            .is_file());

        drop(state);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn legacy_split_paths_load_and_converge_on_set_storage_dir() {
        let root = make_temp_base("legacy");
        let app_data = root.join("app_data");
        let legacy_cache = root.join("legacy_cache");
        let legacy_models = root.join("legacy_models");
        let custom_storage = root.join("unified_storage");

        fs::create_dir_all(&app_data).unwrap();
        ensure_cache_subdirs(&legacy_cache).unwrap();
        ensure_models_dir(&legacy_models).unwrap();

        let thumb = legacy_cache
            .join("thumbs")
            .join("aa")
            .join(fake_thumb_name(9, 384));
        let face = app_data.join("face_thumbs").join("02").join("2.webp");
        let det = legacy_models
            .join("buffalo_sc")
            .join("det_500m.onnx");
        let rec = legacy_models
            .join("buffalo_sc")
            .join("w600k_mbf.onnx");
        write_aged_file(&thumb, b"legacy-thumb", 100);
        write_aged_file(&face, b"legacy-face", 100);
        write_aged_file(&det, &vec![0x33u8; 2048], 100);
        write_aged_file(&rec, &vec![0x44u8; 2048], 100);

        // Seed bicasa.db with legacy keys ONLY (no storage_dir)
        let db_path = app_data.join("bicasa.db");
        {
            let conn = crate::db::open_connection(&db_path).unwrap();
            crate::db::schema::run_migrations(&conn).unwrap();
            queries::set_setting(&conn, "cache_dir", &legacy_cache.to_string_lossy()).unwrap();
            queries::set_setting(&conn, "ai_models_dir", &legacy_models.to_string_lossy()).unwrap();
        }

        let state = AppState::initialize_in_dir(app_data.clone(), false).unwrap();
        assert!(state.has_legacy_split_paths());
        assert_eq!(state.current_storage_dir(), app_data);
        assert_eq!(state.current_cache_dir(), legacy_cache);
        assert_eq!(state.current_models_dir(), legacy_models);
        assert_eq!(state.current_face_thumbs_dir(), app_data.join("face_thumbs"));

        // Converge into unified custom_storage
        let custom_str = custom_storage.to_string_lossy().to_string();
        set_storage_dir_inner(&state, Some(&custom_str), true, None).unwrap();

        assert!(!state.has_legacy_split_paths());
        assert_eq!(state.current_storage_dir(), custom_storage);
        assert_eq!(state.current_cache_dir(), custom_storage.join("cache"));
        assert_eq!(
            state.current_face_thumbs_dir(),
            custom_storage.join("face_thumbs")
        );
        assert_eq!(state.current_models_dir(), custom_storage.join("models"));
        assert_eq!(
            state.current_semantic_dir(),
            custom_storage.join("semantic")
        );
        assert!(custom_storage.join(STORAGE_MARKER_FILE).is_file());
        assert!(custom_storage
            .join("cache")
            .join("thumbs")
            .join("aa")
            .join(fake_thumb_name(9, 384))
            .is_file());
        assert!(custom_storage
            .join("face_thumbs")
            .join("02")
            .join("2.webp")
            .is_file());
        assert!(custom_storage
            .join("models")
            .join("buffalo_sc")
            .join("det_500m.onnx")
            .is_file());
        assert!(!thumb.exists());
        assert!(!face.exists());
        assert!(!det.exists());

        {
            let conn = state.db.lock().unwrap();
            assert_eq!(
                queries::get_setting(&conn, "storage_dir")
                    .unwrap()
                    .as_deref(),
                Some(custom_str.as_str())
            );
            assert!(queries::get_setting(&conn, "cache_dir").unwrap().is_none());
            assert!(queries::get_setting(&conn, "ai_models_dir")
                .unwrap()
                .is_none());
        }

        // Reset back to default
        set_storage_dir_inner(&state, None, true, None).unwrap();
        assert_eq!(state.current_storage_dir(), app_data);
        assert!(app_data
            .join("cache")
            .join("thumbs")
            .join("aa")
            .join(fake_thumb_name(9, 384))
            .is_file());
        assert!(app_data
            .join("face_thumbs")
            .join("02")
            .join("2.webp")
            .is_file());
        assert!(app_data
            .join("models")
            .join("buffalo_sc")
            .join("det_500m.onnx")
            .is_file());
        {
            let conn = state.db.lock().unwrap();
            assert!(queries::get_setting(&conn, "storage_dir").unwrap().is_none());
        }

        drop(state);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn concurrency_guards_block_set_storage_dir() {
        let root = make_temp_base("guards");
        let app_data = root.join("app_data");
        let target = root.join("target_storage");
        let target_str = target.to_string_lossy().to_string();
        let state = AppState::for_test(&app_data).unwrap();

        state.storage_migration_running.store(true, Ordering::SeqCst);
        let err = set_storage_dir_inner(&state, Some(&target_str), true, None).unwrap_err();
        assert!(err.starts_with("ERR_STORAGE_MIGRATION_RUNNING:"));
        assert!(!target.exists());
        state.storage_migration_running.store(false, Ordering::SeqCst);

        state.model_download_running.store(true, Ordering::SeqCst);
        let err = set_storage_dir_inner(&state, Some(&target_str), true, None).unwrap_err();
        assert!(err.starts_with("ERR_STORAGE_DOWNLOAD_RUNNING:"));
        assert!(!target.exists());
        state.model_download_running.store(false, Ordering::SeqCst);

        state.batch_export_running.store(true, Ordering::SeqCst);
        let err = set_storage_dir_inner(&state, Some(&target_str), true, None).unwrap_err();
        assert!(err.starts_with("ERR_STORAGE_EXPORT_RUNNING:"));
        assert!(!target.exists());
        state.batch_export_running.store(false, Ordering::SeqCst);

        state.cache_prune_running.store(true, Ordering::SeqCst);
        let err = set_storage_dir_inner(&state, Some(&target_str), true, None).unwrap_err();
        assert!(err.starts_with("ERR_STORAGE_PRUNE_RUNNING:"));
        assert!(!target.exists());
        state.cache_prune_running.store(false, Ordering::SeqCst);

        {
            let conn = state.db.lock().unwrap();
            assert!(queries::get_setting(&conn, "storage_dir").unwrap().is_none());
        }

        drop(state);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn invalid_path_does_not_interrupt_face_scan_or_transcodes() {
        let root = make_temp_base("no_interrupt");
        let app_data = root.join("app_data");
        let state = AppState::for_test(&app_data).unwrap();

        state.face_scan_running.store(true, Ordering::SeqCst);
        state.face_scan_cancel.store(false, Ordering::SeqCst);
        let transcode_cancel = state.register_transcode_cancel();

        for bad in [r"C:\", r"\\nas\share\bicasa", "BicasaData", "D:BicasaData"] {
            let err = set_storage_dir_inner(&state, Some(bad), true, None).unwrap_err();
            assert!(err.starts_with("ERR_STORAGE_"), "got {}", err);
            assert!(
                !state.face_scan_cancel.load(Ordering::SeqCst),
                "invalid path {:?} must not cancel face scan",
                bad
            );
            assert!(
                !transcode_cancel.load(Ordering::SeqCst),
                "invalid path {:?} must not cancel video transcodes",
                bad
            );
            assert!(
                !state.storage_migration_running.load(Ordering::SeqCst),
                "migration guard must always release on error"
            );
        }

        state.unregister_transcode_cancel(&transcode_cancel);
        state.face_scan_running.store(false, Ordering::SeqCst);
        drop(state);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn resolve_host_explorer_path_handles_msix_and_external_paths() {
        let local_app_data = Path::new(r"C:\Users\tester\AppData\Local");
        let pfn = "brandicast.Bicasa.Dev_abc123def456";

        // 1. Unpackaged (pfn = None) returns original path unchanged
        let locales = Path::new(r"C:\Users\tester\AppData\Local\Bicasa\locales");
        assert_eq!(
            resolve_host_explorer_path_with_pfn(locales, local_app_data, None),
            locales
        );

        // 2. MSIX maps %LOCALAPPDATA%\Bicasa\locales to real LocalCache\Local path (case-insensitive + verbatim prefix)
        let expected = PathBuf::from(
            r"C:\Users\tester\AppData\Local\Packages\brandicast.Bicasa.Dev_abc123def456\LocalCache\Local\Bicasa\locales",
        );
        assert_eq!(
            resolve_host_explorer_path_with_pfn(locales, local_app_data, Some(pfn)),
            expected
        );
        assert_eq!(
            resolve_host_explorer_path_with_pfn(
                Path::new(r"c:\users\TESTER\appdata\local\Bicasa\locales"),
                local_app_data,
                Some(pfn),
            ),
            expected
        );
        assert_eq!(
            resolve_host_explorer_path_with_pfn(
                Path::new(r"\\?\C:\Users\tester\AppData\Local\Bicasa\locales"),
                local_app_data,
                Some(pfn),
            ),
            expected
        );

        // 3. Does not remap already-mapped package paths, other packages, or unvirtualized Temp
        assert_eq!(
            resolve_host_explorer_path_with_pfn(&expected, local_app_data, Some(pfn)),
            expected
        );
        let other_pkg = Path::new(r"C:\Users\tester\AppData\Local\Packages\OtherPkg_xyz\LocalState");
        assert_eq!(
            resolve_host_explorer_path_with_pfn(other_pkg, local_app_data, Some(pfn)),
            other_pkg
        );
        let temp_dir = Path::new(r"C:\Users\tester\AppData\Local\Temp\bicasa-export");
        assert_eq!(
            resolve_host_explorer_path_with_pfn(temp_dir, local_app_data, Some(pfn)),
            temp_dir
        );

        // 4. Does not match sibling prefix traps like AppData\LocalEvil
        let sibling_trap = Path::new(r"C:\Users\tester\AppData\LocalEvil\Bicasa");
        assert_eq!(
            resolve_host_explorer_path_with_pfn(sibling_trap, local_app_data, Some(pfn)),
            sibling_trap
        );

        // 5. External drive paths and UNC paths remain untouched
        let ext_drive = Path::new(r"E:\BicasaCache");
        let unc_path = Path::new(r"\\nas\photos\2026");
        assert_eq!(
            resolve_host_explorer_path_with_pfn(ext_drive, local_app_data, Some(pfn)),
            ext_drive
        );
        assert_eq!(
            resolve_host_explorer_path_with_pfn(unc_path, local_app_data, Some(pfn)),
            unc_path
        );
    }
}
