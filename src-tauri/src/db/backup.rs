use std::fs::{self, OpenOptions};
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::params;
use serde::{Deserialize, Serialize};

use crate::ai::models;
use crate::db::queries;
use crate::media::{export, thumbs};
use crate::state::AppState;

const MIN_SQLITE_FILE_BYTES: u64 = 4096;
const SQLITE_HEADER_MAGIC: &[u8; 16] = b"SQLite format 3\0";
const BACKUP_SPACE_MARGIN_BYTES: u64 = 16 * 1024 * 1024;

static BACKUP_SEQ: AtomicU64 = AtomicU64::new(0);
static BACKUP_RUNNING: AtomicBool = AtomicBool::new(false);

struct BackupRunningGuard;

impl Drop for BackupRunningGuard {
    fn drop(&mut self) {
        BACKUP_RUNNING.store(false, Ordering::SeqCst);
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbBackupResultDto {
    pub path: String,
    pub size_bytes: u64,
}

struct TempFileGuard {
    path: PathBuf,
    armed: bool,
}

impl TempFileGuard {
    fn new(path: PathBuf) -> Self {
        Self { path, armed: true }
    }

    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        if self.armed {
            let _ = fs::remove_file(&self.path);
        }
    }
}

fn is_full_local_drive_path(path: &Path) -> bool {
    #[cfg(target_os = "windows")]
    {
        let stripped = thumbs::strip_verbatim_prefix(path);
        let s = stripped.to_string_lossy();
        let bytes = s.trim().as_bytes();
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

pub fn validate_backup_dest_path(
    state: &AppState,
    dest_path: &Path,
    library_roots: &[String],
) -> Result<PathBuf, String> {
    if dest_path.to_string_lossy().trim().is_empty() {
        return Err("ERR_BACKUP_INVALID_PATH: 請選擇或輸入有效的備份檔案路徑".to_string());
    }

    if models::is_network_or_unc_path(dest_path) {
        return Err(
            "ERR_BACKUP_NETWORK_PATH: 資料庫備份不支援網路磁碟機（NAS）或 UNC 路徑，請改選本機硬碟或外接 USB 磁碟"
                .to_string(),
        );
    }

    if !is_full_local_drive_path(dest_path) {
        return Err(
            "ERR_BACKUP_INVALID_PATH: 請輸入包含磁碟代號與斜線的完整本機檔案路徑（例如 D:\\bicasa-backup.db）"
                .to_string(),
        );
    }

    if dest_path.is_dir() {
        return Err("ERR_BACKUP_IS_DIR: 備份目標不可為資料夾，請指定 .db 檔案路徑".to_string());
    }

    let has_db_ext = dest_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("db"))
        .unwrap_or(false);
    if !has_db_ext {
        return Err("ERR_BACKUP_INVALID_EXT: 備份檔案副檔名必須為 .db".to_string());
    }

    let resolved = resolve_real_path_preserving_case(dest_path);
    if models::is_network_or_unc_path(&resolved) {
        return Err(
            "ERR_BACKUP_NETWORK_PATH: 資料庫備份不支援網路磁碟機（NAS）或 UNC 路徑，請改選本機硬碟或外接 USB 磁碟"
                .to_string(),
        );
    }
    if !is_full_local_drive_path(&resolved) {
        return Err(
            "ERR_BACKUP_INVALID_PATH: 請輸入包含磁碟代號與斜線的完整本機檔案路徑（例如 D:\\bicasa-backup.db）"
                .to_string(),
        );
    }
    if resolved.is_dir() {
        return Err("ERR_BACKUP_IS_DIR: 備份目標不可為資料夾，請指定 .db 檔案路徑".to_string());
    }

    let parent = resolved
        .parent()
        .filter(|p| p.is_dir())
        .ok_or_else(|| "ERR_BACKUP_PARENT_MISSING: 備份目標的父資料夾不存在或無法存取".to_string())?;
    let _ = parent;

    let dest_norm = thumbs::normalize_path_for_compare(&resolved);
    if thumbs::is_windows_system_dir(&dest_norm) {
        return Err(
            "ERR_BACKUP_SYSTEM_DIR: 不可將資料庫備份寫入 Windows 系統或程式目錄".to_string(),
        );
    }

    for root in library_roots {
        let root_norm = thumbs::normalize_path_for_compare(Path::new(root));
        if dest_norm == root_norm || dest_norm.starts_with(&root_norm) {
            return Err("ERR_BACKUP_LIBRARY_OVERLAP: 不可將資料庫備份寫入圖庫根目錄內".to_string());
        }
    }

    let forbidden_internal_dirs = [
        state.default_storage_dir.clone(),
        state.current_storage_dir(),
        state.current_cache_dir(),
        state.current_face_thumbs_dir(),
        state.current_models_dir(),
        state.current_semantic_dir(),
        state.locales_dir.clone(),
    ];
    for dir in &forbidden_internal_dirs {
        let dir_norm = thumbs::normalize_path_for_compare(dir);
        if dest_norm == dir_norm || dest_norm.starts_with(&dir_norm) {
            return Err(
                "ERR_BACKUP_INTERNAL_OVERLAP: 不可將資料庫備份寫入 Bicasa 內部資料庫、快取、模型或語言包目錄"
                    .to_string(),
            );
        }
    }

    let src_db_norm = thumbs::normalize_path_for_compare(&state.db_path);
    if dest_norm == src_db_norm || thumbs::paths_refer_to_same_file(&resolved, &state.db_path) {
        return Err("ERR_BACKUP_SAME_AS_SOURCE: 備份目標不可與正在使用的主資料庫相同".to_string());
    }

    Ok(resolved)
}

pub fn backup_database_to_path_inner(
    state: &AppState,
    dest_path: &Path,
) -> Result<DbBackupResultDto, String> {
    if BACKUP_RUNNING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("ERR_BACKUP_BUSY: 資料庫備份正在進行中，請稍候再試".to_string());
    }
    let _running_guard = BackupRunningGuard;

    let library_roots: Vec<String> = {
        let conn = state.open_read_conn()?;
        queries::list_library_roots(&conn)?
            .into_iter()
            .map(|r| r.path)
            .collect()
    };

    let resolved = validate_backup_dest_path(state, dest_path, &library_roots)?;
    let parent = resolved
        .parent()
        .filter(|p| p.is_dir())
        .ok_or_else(|| "ERR_BACKUP_PARENT_MISSING: 備份目標的父資料夾不存在或無法存取".to_string())?;

    let db_size = fs::metadata(&state.db_path).map(|m| m.len()).unwrap_or(0);
    let wal_path = PathBuf::from(format!("{}-wal", state.db_path.to_string_lossy()));
    let wal_size = fs::metadata(&wal_path).map(|m| m.len()).unwrap_or(0);
    let required_bytes = db_size
        .saturating_add(wal_size)
        .saturating_add(BACKUP_SPACE_MARGIN_BYTES);

    if let Some(free_bytes) = export::get_free_disk_bytes(parent) {
        if free_bytes < required_bytes {
            return Err(format!(
                "ERR_BACKUP_INSUFFICIENT_SPACE: 目標磁碟剩餘空間不足（需要至少 {} bytes，可用 {} bytes）",
                required_bytes, free_bytes
            ));
        }
    }

    let seq = BACKUP_SEQ.fetch_add(1, Ordering::Relaxed);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_path = parent.join(format!(
        ".bicasa-backup-{}-{}-{}.tmp",
        std::process::id(),
        seq,
        nanos
    ));
    let mut tmp_guard = TempFileGuard::new(tmp_path.clone());

    // Note: Do NOT pre-create `tmp_path` — SQLite `VACUUM INTO` fails if target already exists.
    let tmp_str = tmp_path.to_string_lossy().to_string();
    {
        let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
        conn.execute("VACUUM INTO ?1", params![tmp_str])
            .map_err(|e| format!("ERR_BACKUP_IO: SQLite 備份快照失敗：{}", e))?;
    }

    // Verify file size, SQLite header magic, and flush to disk after releasing `state.db` lock.
    let size_bytes = {
        let mut file = OpenOptions::new()
            .read(true)
            .write(true)
            .open(&tmp_path)
            .map_err(|e| format!("ERR_BACKUP_IO: 無法開啟備份暫存檔校驗：{}", e))?;
        let len = file
            .metadata()
            .map_err(|e| format!("ERR_BACKUP_IO: 無法讀取備份暫存檔資訊：{}", e))?
            .len();
        if len < MIN_SQLITE_FILE_BYTES {
            return Err("ERR_BACKUP_IO: 備份檔大小異常，未通過完整性校驗".to_string());
        }
        let mut header = [0u8; 16];
        file.read_exact(&mut header)
            .map_err(|e| format!("ERR_BACKUP_IO: 無法讀取備份檔頭：{}", e))?;
        if &header != SQLITE_HEADER_MAGIC {
            return Err("ERR_BACKUP_IO: 備份檔頭不符 SQLite 格式".to_string());
        }
        file.sync_all()
            .map_err(|e| format!("ERR_BACKUP_IO: 同步備份檔落盤失敗：{}", e))?;
        len
    };

    // Safely replace existing destination file so failure never destroys an earlier backup.
    if resolved.exists() {
        if !resolved.is_file() {
            return Err("ERR_BACKUP_IS_DIR: 備份目標已存在且不是檔案".to_string());
        }
        let prev_bak = parent.join(format!(
            ".bicasa-backup-prev-{}-{}-{}.bak",
            std::process::id(),
            seq,
            nanos
        ));
        fs::rename(&resolved, &prev_bak)
            .map_err(|e| format!("ERR_BACKUP_IO: 無法暫存舊備份檔以安全覆寫：{}", e))?;
        if let Err(e) = fs::rename(&tmp_path, &resolved) {
            let _ = fs::rename(&prev_bak, &resolved);
            return Err(format!("ERR_BACKUP_IO: 寫入最終備份檔失敗：{}", e));
        }
        tmp_guard.disarm();
        let _ = fs::remove_file(&prev_bak);
    } else {
        fs::rename(&tmp_path, &resolved)
            .map_err(|e| format!("ERR_BACKUP_IO: 寫入最終備份檔失敗：{}", e))?;
        tmp_guard.disarm();
    }

    Ok(DbBackupResultDto {
        path: resolved.to_string_lossy().to_string(),
        size_bytes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::{Connection, OpenFlags};

    fn make_temp_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "bicasa_backup_test_{}_{}_{}",
            tag,
            std::process::id(),
            nanos
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn validate_backup_dest_path_blocks_unsafe_targets() {
        let app_dir = make_temp_dir("app");
        let lib_dir = make_temp_dir("lib");
        let out_dir = make_temp_dir("out");
        let state = AppState::for_test(&app_dir).unwrap();
        let libs = vec![lib_dir.to_string_lossy().to_string()];

        assert!(validate_backup_dest_path(&state, Path::new(""), &libs).is_err());
        assert!(validate_backup_dest_path(&state, Path::new("relative.db"), &libs).is_err());
        assert!(validate_backup_dest_path(&state, &out_dir.join("backup.txt"), &libs).is_err());
        assert!(validate_backup_dest_path(&state, &out_dir, &libs).is_err());
        assert!(
            validate_backup_dest_path(&state, Path::new(r"\\server\share\b.db"), &libs).is_err()
        );
        #[cfg(target_os = "windows")]
        assert!(validate_backup_dest_path(&state, Path::new(r"C:\Windows\b.db"), &libs).is_err());
        assert!(validate_backup_dest_path(&state, &lib_dir.join("b.db"), &libs).is_err());
        assert!(validate_backup_dest_path(&state, &app_dir.join("b.db"), &libs).is_err());
        assert!(validate_backup_dest_path(&state, &state.locales_dir.join("b.db"), &libs).is_err());
        assert!(validate_backup_dest_path(&state, &state.db_path, &libs).is_err());

        let valid = out_dir.join("bicasa-backup.db");
        assert!(validate_backup_dest_path(&state, &valid, &libs).is_ok());

        drop(state);
        let _ = fs::remove_dir_all(&app_dir);
        let _ = fs::remove_dir_all(&lib_dir);
        let _ = fs::remove_dir_all(&out_dir);
    }

    #[test]
    fn backup_database_to_path_creates_valid_sqlite_snapshot_and_replaces_existing() {
        let app_dir = make_temp_dir("snap_app");
        let lib_dir = make_temp_dir("snap_lib");
        let out_dir = make_temp_dir("snap_out");
        let state = AppState::for_test(&app_dir).unwrap();

        {
            let conn = state.db.lock().unwrap();
            let root = queries::insert_library_root(&conn, &lib_dir.to_string_lossy()).unwrap();
            let fid = root.root_folder_id.unwrap();
            conn.execute(
                "INSERT INTO media_items (folder_id, full_path, filename, ext, media_type, size, mtime, is_favorite, updated_at)
                 VALUES (?1, ?2, 'hero.jpg', '.jpg', 'image', 4096, 100, 1, '2026-12-29')",
                params![fid, lib_dir.join("hero.jpg").to_string_lossy().to_string()],
            )
            .unwrap();
            let mid = conn.last_insert_rowid();
            queries::save_edit_recipe(&conn, mid, r#"{"x":0.1,"y":0.1,"w":0.8,"h":0.8,"rotate90":0}"#)
                .unwrap();
            conn.execute(
                "INSERT INTO persons (name, is_unnamed, created_at) VALUES ('王小明', 0, '2026-12-29')",
                [],
            )
            .unwrap();
        }

        let backup_path = out_dir.join("bicasa-backup-20261229-2200.db");
        // Verify concurrency guard blocks overlapping backups cleanly
        BACKUP_RUNNING.store(true, Ordering::SeqCst);
        let busy_err = backup_database_to_path_inner(&state, &backup_path).unwrap_err();
        assert!(busy_err.starts_with("ERR_BACKUP_BUSY:"));
        BACKUP_RUNNING.store(false, Ordering::SeqCst);

        let res1 = backup_database_to_path_inner(&state, &backup_path).unwrap();
        assert!(res1.size_bytes >= MIN_SQLITE_FILE_BYTES);
        assert!(backup_path.is_file());

        // Inspect backup snapshot read-only
        let ro = Connection::open_with_flags(&backup_path, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let integrity: String = ro
            .query_row("PRAGMA integrity_check;", [], |r| r.get(0))
            .unwrap();
        assert_eq!(integrity, "ok");
        let fav_cnt: i64 = ro
            .query_row(
                "SELECT COUNT(*) FROM media_items WHERE is_favorite = 1 AND filename = 'hero.jpg'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(fav_cnt, 1);
        let recipe_cnt: i64 = ro
            .query_row("SELECT COUNT(*) FROM edit_recipes", [], |r| r.get(0))
            .unwrap();
        assert_eq!(recipe_cnt, 1);
        let person_name: String = ro
            .query_row("SELECT name FROM persons LIMIT 1", [], |r| r.get(0))
            .unwrap();
        assert_eq!(person_name, "王小明");
        drop(ro);

        // Mutate DB and run a second backup overwriting the same destination
        {
            let conn = state.db.lock().unwrap();
            conn.execute(
                "INSERT INTO persons (name, is_unnamed, created_at) VALUES ('林小美', 0, '2026-12-29')",
                [],
            )
            .unwrap();
        }
        let res2 = backup_database_to_path_inner(&state, &backup_path).unwrap();
        assert!(res2.size_bytes >= MIN_SQLITE_FILE_BYTES);

        let ro2 = Connection::open_with_flags(&backup_path, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let person_cnt: i64 = ro2
            .query_row("SELECT COUNT(*) FROM persons", [], |r| r.get(0))
            .unwrap();
        assert_eq!(person_cnt, 2);
        drop(ro2);

        // No stray .tmp or .bak files left in output directory
        let entries: Vec<String> = fs::read_dir(&out_dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .collect();
        assert_eq!(entries, vec!["bicasa-backup-20261229-2200.db"]);

        drop(state);
        let _ = fs::remove_dir_all(&app_dir);
        let _ = fs::remove_dir_all(&lib_dir);
        let _ = fs::remove_dir_all(&out_dir);
    }
}
