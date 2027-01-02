use std::borrow::Cow;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::Arc;

use arboard::{Clipboard, ImageData};
use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::ai::{cluster, models, pipeline, runtime, worker};
use crate::db::queries::{
    self, AlbumDto, BatchRemovePersonMediaResultDto, FaceScanCountsDto, FolderAncestorDto,
    FolderCountDto, FolderDto, LibraryRootDto, LibraryRootStatusDto, LibraryStatsDto,
    MediaFaceDto, MediaItemDto, PersonDto, PersonFaceThumbDto, PersonMediaQueryResult,
    RelocateFolderResultDto, RelocateRootResultDto,
};
use crate::media::{export, memories, scanner, thumbs};
use crate::plugins::{self, crop, PluginManifestDto};
use crate::state::AppState;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeInfo {
    app_version: &'static str,
    platform: &'static str,
    mode: &'static str,
    db_path: String,
    storage_dir: String,
    cache_dir: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RefreshFolderResult {
    pub children: Vec<FolderDto>,
    pub updated_count: usize,
    pub removed: bool,
    pub parent_folder_id: Option<i64>,
    pub folder_name: Option<String>,
}

#[tauri::command]
pub fn get_runtime_info(state: State<'_, Arc<AppState>>) -> RuntimeInfo {
    RuntimeInfo {
        app_version: env!("CARGO_PKG_VERSION"),
        platform: std::env::consts::OS,
        mode: "desktop",
        db_path: state.db_path.to_string_lossy().to_string(),
        storage_dir: state.current_storage_dir().to_string_lossy().to_string(),
        cache_dir: state.current_cache_dir().to_string_lossy().to_string(),
    }
}

#[tauri::command]
pub async fn get_library_roots(
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<LibraryRootDto>, String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let conn = st.open_read_conn()?;
        queries::list_library_roots(&conn)
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub async fn add_library_root(
    path: String,
    state: State<'_, Arc<AppState>>,
) -> Result<LibraryRootDto, String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let root = {
            let conn = st.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
            queries::insert_library_root(&conn, &path)?
        };
        if let Some(rfid) = root.root_folder_id {
            let _ = scanner::scan_folder_shallow(&st, rfid, false);
        }
        let conn = st.open_read_conn()?;
        queries::list_library_roots(&conn)?
            .into_iter()
            .find(|r| r.id == root.id)
            .ok_or_else(|| "Root not found".to_string())
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub async fn remove_library_root(
    root_id: i64,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let orphan_thumbs = st.with_write_conn(|conn| {
            let res = queries::remove_library_root(conn, root_id)?;
            st.bump_persons_delete_gen();
            Ok(res)
        })?;
        st.invalidate_protocol_cache_all();
        if !orphan_thumbs.is_empty() {
            pipeline::delete_orphan_face_thumbs(&st.current_face_thumbs_dir(), &orphan_thumbs);
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub async fn check_library_roots_availability(
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<LibraryRootStatusDto>, String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || -> Result<Vec<LibraryRootStatusDto>, String> {
        use std::sync::mpsc;
        use std::time::{Duration, Instant};

        let roots = {
            let conn = st.open_read_conn()?;
            queries::list_library_roots(&conn)?
        };
        if roots.is_empty() {
            return Ok(Vec::new());
        }

        let probes: Vec<(LibraryRootDto, mpsc::Receiver<bool>)> = roots
            .into_iter()
            .map(|root| {
                let (tx, rx) = mpsc::channel();
                let path = root.path.clone();
                std::thread::spawn(move || {
                    let exists = Path::new(&path).is_dir();
                    let _ = tx.send(exists);
                });
                (root, rx)
            })
            .collect();

        let deadline = Instant::now() + Duration::from_millis(2500);
        let mut statuses = Vec::with_capacity(probes.len());
        for (root, rx) in probes {
            let remaining = deadline.saturating_duration_since(Instant::now());
            let status = match rx.recv_timeout(remaining) {
                Ok(true) => "online",
                Ok(false) => "missing",
                Err(_) => "timeout",
            };
            statuses.push(LibraryRootStatusDto {
                root_id: root.id,
                root_folder_id: root.root_folder_id,
                path: root.path,
                status: status.to_string(),
            });
        }
        Ok(statuses)
    })
    .await
    .map_err(|e| format!("檢查圖庫根目錄連線失敗：{}", e))?
}

pub(crate) fn relocate_library_root_inner(
    state: &AppState,
    root_id: i64,
    new_path: &str,
) -> Result<RelocateRootResultDto, String> {
    let check_busy = || {
        if state.index_running.load(Ordering::SeqCst)
            || state.face_scan_running.load(Ordering::SeqCst)
            || state.batch_export_running.load(Ordering::SeqCst)
            || state.storage_migration_running.load(Ordering::SeqCst)
        {
            return Err(
                "ERR_RELOCATE_BUSY: 背景掃描、人臉辨識、匯出或搬移作業進行中，請稍候再重新定位圖庫目錄"
                    .to_string(),
            );
        }
        Ok(())
    };
    check_busy()?;

    let new_norm = queries::normalize_root_path(new_path);
    if new_norm.is_empty() || !Path::new(&new_norm).is_dir() {
        return Err("ERR_RELOCATE_NOT_DIR: 所選資料夾不存在或無法存取".to_string());
    }

    let new_cmp = thumbs::normalize_path_for_compare(Path::new(&new_norm));
    let forbidden_internal_dirs = [
        state.current_storage_dir(),
        state.default_storage_dir.clone(),
        state.locales_dir.clone(),
        state.current_cache_dir(),
        state.current_face_thumbs_dir(),
        state.current_models_dir(),
        state.current_semantic_dir(),
    ];
    for dir in &forbidden_internal_dirs {
        let d_cmp = thumbs::normalize_path_for_compare(dir);
        if new_cmp == d_cmp || new_cmp.starts_with(&d_cmp) || d_cmp.starts_with(&new_cmp) {
            return Err(
                "ERR_RELOCATE_INTERNAL_OVERLAP: 不可重新定位至 Bicasa 內部資料庫、快取、模型或語言包目錄"
                    .to_string(),
            );
        }
    }

    let (old_root_path, sample_paths) = {
        let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
        check_busy()?;

        let existing_roots = queries::list_library_roots(&conn)?;
        let Some(old_root) = existing_roots.iter().find(|r| r.id == root_id) else {
            return Err("ERR_RELOCATE_NOT_FOUND: 找不到指定的圖庫根目錄".to_string());
        };
        for other in existing_roots.iter().filter(|r| r.id != root_id) {
            let other_cmp = thumbs::normalize_path_for_compare(Path::new(&other.path));
            if new_cmp == other_cmp
                || new_cmp.starts_with(&other_cmp)
                || other_cmp.starts_with(&new_cmp)
            {
                return Err(
                    "ERR_RELOCATE_ROOT_OVERLAP: 目標資料夾與其他圖庫根目錄相同或互為上下層重疊"
                        .to_string(),
                );
            }
        }

        // Guard 1: forbid relocating an online root into one of its own subfolders
        let old_cmp = thumbs::normalize_path_for_compare(Path::new(&old_root.path));
        if Path::new(&old_root.path).is_dir() && new_cmp != old_cmp && new_cmp.starts_with(&old_cmp)
        {
            return Err(
                "ERR_RELOCATE_MISMATCH: 原圖庫根目錄仍在線，不可重新定位至其自身的子資料夾；若僅為子資料夾改名或搬移，請改用該子資料夾的重新定位功能"
                    .to_string(),
            );
        }

        let mut samples: Vec<String> = Vec::new();
        if old_root.path != new_norm {
            if let Ok(mut stmt) = conn.prepare(
                "SELECT m.full_path FROM media_items m
                 JOIN folders f ON f.id = m.folder_id
                 WHERE f.root_id = ?1
                 ORDER BY m.id ASC
                 LIMIT 10",
            ) {
                if let Ok(rows) = stmt.query_map(rusqlite::params![root_id], |r| r.get::<_, String>(0))
                {
                    samples.extend(rows.flatten());
                }
            }
            if samples.is_empty() {
                if let Ok(mut stmt) = conn.prepare(
                    "SELECT full_path FROM folders
                     WHERE root_id = ?1 AND parent_id IS NOT NULL
                     ORDER BY id ASC
                     LIMIT 10",
                ) {
                    if let Ok(rows) =
                        stmt.query_map(rusqlite::params![root_id], |r| r.get::<_, String>(0))
                    {
                        samples.extend(rows.flatten());
                    }
                }
            }
        }

        (old_root.path.clone(), samples)
    };

    // Guard 2: sample existence verification outside the DB lock
    if !sample_paths.is_empty() {
        let mut hits = 0usize;
        for sp in &sample_paths {
            if let Some(remapped) = queries::remap_path_prefix(&old_root_path, &new_norm, sp) {
                if Path::new(&remapped).exists() {
                    hits += 1;
                    break;
                }
            }
        }
        if hits == 0 {
            return Err(
                "ERR_RELOCATE_MISMATCH: 在所選資料夾下找不到原本的圖庫檔案結構，請確認是否選錯層級（例如選到子資料夾而非整個根目錄）"
                    .to_string(),
            );
        }
    }

    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    check_busy()?;

    // Cancel any ongoing subtree scan or video transcode only after all validations pass.
    state.subtree_gen.fetch_add(1, Ordering::SeqCst);
    state.cancel_all_video_transcodes();

    let res = queries::relocate_library_root_tx(&conn, root_id, &new_norm)?;
    state.invalidate_protocol_cache_all();
    Ok(res)
}

#[tauri::command]
pub async fn relocate_library_root(
    root_id: i64,
    new_path: String,
    state: State<'_, Arc<AppState>>,
) -> Result<RelocateRootResultDto, String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || relocate_library_root_inner(&st, root_id, &new_path))
        .await
        .map_err(|e| format!("重新定位圖庫根目錄失敗：{}", e))?
}

pub(crate) fn relocate_folder_inner(
    state: &AppState,
    folder_id: i64,
    new_path: &str,
) -> Result<RelocateFolderResultDto, String> {
    let check_busy = || {
        if state.index_running.load(Ordering::SeqCst)
            || state.face_scan_running.load(Ordering::SeqCst)
            || state.batch_export_running.load(Ordering::SeqCst)
            || state.storage_migration_running.load(Ordering::SeqCst)
        {
            return Err(
                "ERR_RELOCATE_BUSY: 背景掃描、人臉辨識、匯出或搬移作業進行中，請稍候再重新定位資料夾"
                    .to_string(),
            );
        }
        Ok(())
    };
    check_busy()?;

    let new_norm = queries::normalize_root_path(new_path);
    if new_norm.is_empty() || !Path::new(&new_norm).is_dir() {
        return Err("ERR_RELOCATE_NOT_DIR: 所選資料夾不存在或無法存取".to_string());
    }

    let new_cmp = thumbs::normalize_path_for_compare(Path::new(&new_norm));
    let forbidden_internal_dirs = [
        state.current_storage_dir(),
        state.default_storage_dir.clone(),
        state.locales_dir.clone(),
        state.current_cache_dir(),
        state.current_face_thumbs_dir(),
        state.current_models_dir(),
        state.current_semantic_dir(),
    ];
    for dir in &forbidden_internal_dirs {
        let d_cmp = thumbs::normalize_path_for_compare(dir);
        if new_cmp == d_cmp || new_cmp.starts_with(&d_cmp) || d_cmp.starts_with(&new_cmp) {
            return Err(
                "ERR_RELOCATE_INTERNAL_OVERLAP: 不可重新定位至 Bicasa 內部資料庫、快取、模型或語言包目錄"
                    .to_string(),
            );
        }
    }

    let (old_folder_path, sample_paths) = {
        let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
        check_busy()?;

        let Some(folder) = queries::get_folder(&conn, folder_id)? else {
            return Err("ERR_FOLDER_NOT_FOUND: 找不到指定的資料夾".to_string());
        };
        if folder.parent_id.is_none() {
            return Err(
                "ERR_RELOCATE_FOLDER_IS_ROOT: 此項目為圖庫根目錄，請改用根目錄重新定位功能"
                    .to_string(),
            );
        }

        let root_path: String = conn
            .query_row(
                "SELECT path FROM library_roots WHERE id = ?1",
                rusqlite::params![folder.root_id],
                |r| r.get(0),
            )
            .map_err(|_| "ERR_RELOCATE_NOT_FOUND: 找不到所屬圖庫根目錄".to_string())?;

        let root_cmp = thumbs::normalize_path_for_compare(Path::new(&root_path));
        if new_cmp == root_cmp
            || !new_cmp.starts_with(&root_cmp)
            || queries::remap_path_prefix(&root_path, &root_path, &new_norm).is_none()
        {
            return Err(
                "ERR_RELOCATE_OUTSIDE_ROOT: 子資料夾必須位於原本的圖庫根目錄內".to_string(),
            );
        }

        let old_cmp = thumbs::normalize_path_for_compare(Path::new(&folder.full_path));
        if Path::new(&folder.full_path).is_dir()
            && new_cmp != old_cmp
            && new_cmp.starts_with(&old_cmp)
        {
            return Err(
                "ERR_RELOCATE_MISMATCH: 原資料夾仍在線，不可重新定位至其自身的子資料夾"
                    .to_string(),
            );
        }

        // Check conflict with any folder outside this subtree (ancestors are allowed)
        let other_paths: Vec<String> = {
            let mut stmt = conn
                .prepare(
                    "WITH RECURSIVE sub(id) AS (
                        SELECT ?1
                        UNION ALL
                        SELECT f.id FROM folders f JOIN sub s ON f.parent_id = s.id
                     )
                     SELECT full_path FROM folders WHERE id NOT IN (SELECT id FROM sub)",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(rusqlite::params![folder_id], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            rows.filter_map(|r| r.ok()).collect()
        };
        for other_fp in other_paths {
            let other_cmp = thumbs::normalize_path_for_compare(Path::new(&other_fp));
            if new_cmp == other_cmp || other_cmp.starts_with(&new_cmp) {
                return Err(
                    "ERR_RELOCATE_FOLDER_CONFLICT: 目標路徑已存在於目錄樹中，請先重新整理或清理重複資料夾"
                        .to_string(),
                );
            }
        }

        let mut samples: Vec<String> = Vec::new();
        if folder.full_path != new_norm {
            if let Ok(mut stmt) = conn.prepare(
                "WITH RECURSIVE sub(id) AS (
                    SELECT ?1
                    UNION ALL
                    SELECT f.id FROM folders f JOIN sub s ON f.parent_id = s.id
                 )
                 SELECT m.full_path FROM media_items m
                 WHERE m.folder_id IN (SELECT id FROM sub)
                 ORDER BY m.id ASC
                 LIMIT 10",
            ) {
                if let Ok(rows) =
                    stmt.query_map(rusqlite::params![folder_id], |r| r.get::<_, String>(0))
                {
                    samples.extend(rows.flatten());
                }
            }
            if samples.is_empty() {
                if let Ok(mut stmt) = conn.prepare(
                    "WITH RECURSIVE sub(id) AS (
                        SELECT ?1
                        UNION ALL
                        SELECT f.id FROM folders f JOIN sub s ON f.parent_id = s.id
                     )
                     SELECT f.full_path FROM folders f
                     JOIN sub s ON f.id = s.id
                     WHERE f.id != ?1
                     ORDER BY f.id ASC
                     LIMIT 10",
                ) {
                    if let Ok(rows) =
                        stmt.query_map(rusqlite::params![folder_id], |r| r.get::<_, String>(0))
                    {
                        samples.extend(rows.flatten());
                    }
                }
            }
        }

        (folder.full_path, samples)
    };

    if !sample_paths.is_empty() {
        let mut hits = 0usize;
        for sp in &sample_paths {
            if let Some(remapped) = queries::remap_path_prefix(&old_folder_path, &new_norm, sp) {
                if Path::new(&remapped).exists() {
                    hits += 1;
                    break;
                }
            }
        }
        if hits == 0 {
            return Err(
                "ERR_RELOCATE_MISMATCH: 在所選資料夾下找不到原本的檔案或子資料夾結構，請確認是否選錯資料夾"
                    .to_string(),
            );
        }
    }

    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    check_busy()?;

    state.subtree_gen.fetch_add(1, Ordering::SeqCst);
    state.cancel_all_video_transcodes();

    let res = queries::relocate_folder_tx(&conn, folder_id, &new_norm)?;
    state.invalidate_protocol_cache_all();
    Ok(res)
}

#[tauri::command]
pub async fn relocate_folder(
    folder_id: i64,
    new_path: String,
    state: State<'_, Arc<AppState>>,
) -> Result<RelocateFolderResultDto, String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || relocate_folder_inner(&st, folder_id, &new_path))
        .await
        .map_err(|e| format!("重新定位資料夾失敗：{}", e))?
}

pub(crate) fn validate_open_folder_target(
    conn: &rusqlite::Connection,
    folder_id: i64,
) -> Result<PathBuf, String> {
    use rusqlite::OptionalExtension;
    let row: Option<(String, String, i64)> = conn
        .query_row(
            "SELECT f.full_path, r.path, r.enabled
             FROM folders f
             JOIN library_roots r ON r.id = f.root_id
             WHERE f.id = ?1",
            rusqlite::params![folder_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(|e| format!("查詢資料夾路徑失敗：{}", e))?;

    let Some((folder_path, root_path, enabled)) = row else {
        return Err("ERR_FOLDER_NOT_FOUND: 找不到指定的資料夾".to_string());
    };
    if enabled == 0 {
        return Err("ERR_FOLDER_OFFLINE: 所屬圖庫根目錄已停用".to_string());
    }
    let f_path = Path::new(&folder_path);
    if !f_path.is_dir() {
        return Err("ERR_FOLDER_OFFLINE: 資料夾不存在或暫時無法存取".to_string());
    }
    let canon_folder = std::fs::canonicalize(f_path)
        .map_err(|_| "ERR_FOLDER_OFFLINE: 無法解析資料夾路徑".to_string())?;
    let canon_root = std::fs::canonicalize(Path::new(&root_path))
        .map_err(|_| "ERR_FOLDER_OFFLINE: 無法解析所屬圖庫根目錄路徑".to_string())?;

    let norm_folder = thumbs::normalize_path_for_compare(&canon_folder);
    let norm_root = thumbs::normalize_path_for_compare(&canon_root);
    if norm_folder != norm_root && !norm_folder.starts_with(&norm_root) {
        return Err("ERR_FOLDER_OFFLINE: 資料夾超出所屬圖庫根目錄範圍".to_string());
    }

    Ok(thumbs::strip_verbatim_prefix(&canon_folder))
}

#[tauri::command]
pub async fn open_folder_in_explorer(
    folder_id: i64,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let safe_dir = {
            let conn = st.open_read_conn()?;
            validate_open_folder_target(&conn, folder_id)?
        };
        crate::storage::open_dir_in_explorer(&safe_dir)
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub async fn batch_remove_media_from_person(
    person_id: i64,
    media_ids: Vec<i64>,
    state: State<'_, Arc<AppState>>,
) -> Result<BatchRemovePersonMediaResultDto, String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        st.with_write_conn(|conn| {
            let res = queries::batch_remove_media_from_person(conn, person_id, &media_ids)?;
            if res.person_deleted {
                st.bump_persons_delete_gen();
            }
            Ok(res)
        })
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub async fn backup_database_to_path(
    dest_path: String,
    state: State<'_, Arc<AppState>>,
) -> Result<crate::db::backup::DbBackupResultDto, String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        crate::db::backup::backup_database_to_path_inner(&st, Path::new(&dest_path))
    })
    .await
    .map_err(|e| format!("ERR_BACKUP_IO: 備份資料庫失敗：{}", e))?
}

#[tauri::command]
pub async fn get_folder_children(
    folder_id: Option<i64>,
    force_refresh: Option<bool>,
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<FolderDto>, String> {
    let force = force_refresh.unwrap_or(false);
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || match folder_id {
        None => {
            let roots = {
                let conn = st.open_read_conn()?;
                queries::list_root_folders(&conn)?
            };
            let mut scanned_any = false;
            // Lazily scan first level of each root folder if never scanned yet
            for r in &roots {
                if force || r.last_scanned_at.is_none() {
                    scanned_any = true;
                    let _ = scanner::scan_folder_shallow(&st, r.id, force);
                }
            }
            if !scanned_any {
                return Ok(roots);
            }
            let conn = st.open_read_conn()?;
            queries::list_root_folders(&conn)
        }
        Some(fid) => {
            let (children, _) = scanner::scan_folder_shallow(&st, fid, force)?;
            Ok(children)
        }
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub async fn get_folder_ancestors(
    folder_id: i64,
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<FolderAncestorDto>, String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let conn = st.open_read_conn()?;
        queries::get_folder_ancestors(&conn, folder_id)
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub async fn refresh_folder(
    folder_id: i64,
    state: State<'_, Arc<AppState>>,
) -> Result<RefreshFolderResult, String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let out = scanner::refresh_folder_with_cleanup(&st, folder_id)?;
        if out.removed || out.updated_count > 0 {
            st.invalidate_protocol_cache_all();
        }
        Ok(RefreshFolderResult {
            children: out.children,
            updated_count: out.updated_count,
            removed: out.removed,
            parent_folder_id: out.parent_folder_id,
            folder_name: out.folder_name,
        })
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub async fn get_media_list(
    scope: String,
    folder_id: Option<i64>,
    include_subfolders: Option<bool>,
    sort_by: Option<String>,
    limit: Option<i64>,
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<MediaItemDto>, String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let conn = st.open_read_conn()?;
        queries::list_media(
            &conn,
            &scope,
            folder_id,
            include_subfolders.unwrap_or(false),
            sort_by.as_deref().unwrap_or("date-desc"),
            limit.unwrap_or(5000).clamp(1, 20000),
        )
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub fn start_index_root(
    root_id: i64,
    mode: Option<String>,
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    let resolved_mode = mode.unwrap_or_else(|| "quick".to_string());
    scanner::spawn_background_index_root(app, state.inner().clone(), root_id, resolved_mode);
    Ok(())
}

#[tauri::command]
pub fn cancel_index_root(state: State<'_, Arc<AppState>>) {
    state.index_cancel.store(true, Ordering::SeqCst);
}

#[tauri::command]
pub fn scan_folder_subtree(
    folder_id: i64,
    max_folders: Option<usize>,
    force_refresh: Option<bool>,
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    scanner::spawn_folder_subtree_scan(
        app,
        state.inner().clone(),
        folder_id,
        max_folders.unwrap_or(40),
        force_refresh.unwrap_or(false),
    );
    Ok(())
}

#[tauri::command]
pub fn get_gentle_bg_index(state: State<'_, Arc<AppState>>) -> bool {
    state.gentle_index_enabled.load(Ordering::SeqCst)
}

#[tauri::command]
pub fn set_gentle_bg_index(
    enabled: bool,
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
) -> Result<bool, String> {
    {
        let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
        queries::set_setting(&conn, "gentle_bg_index", if enabled { "1" } else { "0" })?;
    }
    state.gentle_index_enabled.store(enabled, Ordering::SeqCst);
    if enabled {
        scanner::spawn_gentle_background_indexer(app, state.inner().clone());
    } else if !state.gentle_index_running.load(Ordering::SeqCst) {
        use tauri::Emitter;
        let _ = app.emit(
            "gentle-index-status",
            scanner::GentleIndexStatusEvent {
                enabled: false,
                active: false,
                remaining_unscanned: 0,
                current_folder: String::new(),
                media_added: 0,
            },
        );
    }
    Ok(enabled)
}

#[tauri::command]
pub fn cancel_folder_subtree_scan(state: State<'_, Arc<AppState>>) {
    state.subtree_gen.fetch_add(1, Ordering::SeqCst);
}

#[tauri::command]
pub fn cancel_video_transcodes(state: State<'_, Arc<AppState>>) {
    state.cancel_all_video_transcodes();
}

#[tauri::command]
pub fn toggle_favorite(media_id: i64, state: State<'_, Arc<AppState>>) -> Result<bool, String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    queries::toggle_favorite(&conn, media_id)
}

#[tauri::command]
pub async fn batch_set_favorite(
    media_ids: Vec<i64>,
    is_favorite: bool,
    state: State<'_, Arc<AppState>>,
) -> Result<usize, String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let updated = st.with_write_conn(|conn| {
            queries::batch_set_media_favorite(conn, &media_ids, is_favorite)
        })?;
        for id in &media_ids {
            st.invalidate_protocol_cache_media(*id);
        }
        Ok(updated)
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub fn save_edit_recipe(
    media_id: i64,
    steps_json: String,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    let res = queries::save_edit_recipe(&conn, media_id, &steps_json);
    if res.is_ok() {
        state.invalidate_protocol_cache_media(media_id);
    }
    res
}

#[tauri::command]
pub fn reset_edit_recipe(media_id: i64, state: State<'_, Arc<AppState>>) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    let res = queries::reset_edit_recipe(&conn, media_id);
    if res.is_ok() {
        state.invalidate_protocol_cache_media(media_id);
    }
    res
}

#[tauri::command]
pub async fn search_media(
    query: String,
    limit: Option<i64>,
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<MediaItemDto>, String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let conn = st.open_read_conn()?;
        queries::search_media_fts(&conn, &query, limit.unwrap_or(40).clamp(1, 200))
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

fn get_cache_settings_inner(
    st: &AppState,
    include_stats: bool,
) -> Result<thumbs::CacheStats, String> {
    let current = st.current_cache_dir();
    let default = st.default_storage_dir.join("cache");
    let (file_count, total_bytes) = if include_stats {
        thumbs::compute_cache_stats(&current)
    } else {
        (0, 0)
    };
    let limit_gb = {
        let conn = st.open_read_conn()?;
        queries::get_setting(&conn, "cache_limit_gb")?
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(8)
    };
    let is_custom = thumbs::normalize_path_for_compare(&current)
        != thumbs::normalize_path_for_compare(&default);
    Ok(thumbs::CacheStats {
        cache_dir: current.to_string_lossy().to_string(),
        default_cache_dir: default.to_string_lossy().to_string(),
        is_custom,
        file_count,
        total_bytes,
        limit_gb,
    })
}

#[tauri::command]
pub async fn get_cache_settings(
    include_stats: Option<bool>,
    state: State<'_, Arc<AppState>>,
) -> Result<thumbs::CacheStats, String> {
    let st = state.inner().clone();
    let want_stats = include_stats.unwrap_or(true);
    tokio::task::spawn_blocking(move || get_cache_settings_inner(&st, want_stats))
        .await
        .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub async fn set_storage_dir(
    path: Option<String>,
    migrate_existing: Option<bool>,
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
) -> Result<StorageOverviewDto, String> {
    let st = state.inner().clone();
    let migrate = migrate_existing.unwrap_or(false);
    tokio::task::spawn_blocking(move || {
        crate::storage::set_storage_dir_inner(&st, path.as_deref(), migrate, Some(&app))
    })
    .await
    .map_err(|e| format!("變更資料目錄失敗：{}", e))??;
    get_storage_overview(state).await
}

#[tauri::command]
pub async fn set_cache_limit_gb(
    limit_gb: u64,
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
) -> Result<thumbs::CacheStats, String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let clamped = limit_gb.clamp(1, 256);
        let prev = st.cache_limit_gb.swap(clamped, Ordering::SeqCst);
        st.with_write_conn(|conn| {
            queries::set_setting(conn, "cache_limit_gb", &clamped.to_string())
        })?;
        let stats = get_cache_settings_inner(&st, true)?;
        let limit_bytes = clamped.saturating_mul(1024 * 1024 * 1024);
        if clamped < prev || stats.total_bytes > limit_bytes {
            thumbs::spawn_cache_prune(st, Some(app));
        }
        Ok(stats)
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub async fn clear_cache(state: State<'_, Arc<AppState>>) -> Result<u64, String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let current = st.current_cache_dir();
        Ok(thumbs::clear_cache_dir(&current))
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub async fn get_library_stats(
    state: State<'_, Arc<AppState>>,
) -> Result<LibraryStatsDto, String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let conn = st.open_read_conn()?;
        queries::get_library_stats(&conn)
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub async fn save_original_copy(
    media_id: i64,
    dest_path: String,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let row = {
            let conn = st.open_read_conn()?;
            queries::get_media_protocol_row(&conn, media_id)?
                .ok_or_else(|| "找不到指定的媒體檔案".to_string())?
        };
        let src = Path::new(&row.full_path);
        let dst = Path::new(&dest_path);
        if thumbs::paths_refer_to_same_file(src, dst) {
            return Err("目標路徑不能與原始檔案相同，請選擇其他檔名或位置".to_string());
        }
        std::fs::copy(src, dst)
            .map_err(|e| format!("另存原檔副本失敗：{}", e))?;
        Ok(())
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub async fn copy_image_to_clipboard(
    media_id: i64,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let row = {
            let conn = st.open_read_conn()?;
            queries::get_media_protocol_row(&conn, media_id)?
                .ok_or_else(|| "找不到指定的影像檔案".to_string())?
        };
        if row.media_type != "image" {
            return Err("僅支援複製靜態影像至剪貼簿".to_string());
        }
        let path = PathBuf::from(&row.full_path);
        let (width, height, rgba) = thumbs::load_oriented_rgba(&path, 4096)?;
        let mut clipboard = Clipboard::new()
            .map_err(|e| format!("無法存取系統剪貼簿：{}", e))?;
        clipboard
            .set_image(ImageData {
                width,
                height,
                bytes: Cow::Owned(rgba),
            })
            .map_err(|e| format!("複製影像至剪貼簿失敗：{}", e))?;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn get_all_folder_counts(
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<FolderCountDto>, String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let conn = st.open_read_conn()?;
        queries::get_all_folder_counts(&conn)
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DragStartResultDto {
    pub dragged_count: usize,
    pub skipped_count: usize,
}

fn parse_accent_hex(hex: Option<&str>) -> [u8; 3] {
    let raw = hex.unwrap_or("#d97706").trim().trim_start_matches('#');
    if raw.len() == 6 {
        if let (Ok(r), Ok(g), Ok(b)) = (
            u8::from_str_radix(&raw[0..2], 16),
            u8::from_str_radix(&raw[2..4], 16),
            u8::from_str_radix(&raw[4..6], 16),
        ) {
            return [r, g, b];
        }
    }
    [217, 119, 6]
}

#[tauri::command]
pub async fn start_files_drag(
    media_ids: Vec<i64>,
    anchor_media_id: Option<i64>,
    accent_hex: Option<String>,
    window: tauri::WebviewWindow,
    state: State<'_, Arc<AppState>>,
) -> Result<DragStartResultDto, String> {
    if media_ids.is_empty() {
        return Ok(DragStartResultDto {
            dragged_count: 0,
            skipped_count: 0,
        });
    }

    let st = state.inner().clone();
    let (file_paths, preview_png, dragged_count, skipped_count) =
        tokio::task::spawn_blocking(move || {
            let conn = st.open_read_conn()?;
            let mut seen = std::collections::HashSet::new();
            let mut ordered_ids = Vec::with_capacity(media_ids.len());
            for id in media_ids {
                if seen.insert(id) {
                    ordered_ids.push(id);
                }
            }

            let mut file_paths = Vec::with_capacity(ordered_ids.len());
            let mut anchor_row = None;
            let mut first_valid_row = None;
            let mut skipped_count = 0usize;

            for id in &ordered_ids {
                match queries::get_media_protocol_row(&conn, *id)? {
                    Some(row) => {
                        let p = PathBuf::from(&row.full_path);
                        if p.exists() {
                            file_paths.push(p);
                            if anchor_media_id == Some(*id) {
                                anchor_row = Some(row.clone());
                            }
                            if first_valid_row.is_none() {
                                first_valid_row = Some(row);
                            }
                        } else {
                            skipped_count += 1;
                        }
                    }
                    None => {
                        skipped_count += 1;
                    }
                }
            }

            let dragged_count = file_paths.len();
            if dragged_count == 0 {
                return Ok::<_, String>((Vec::new(), Vec::new(), 0, skipped_count));
            }

            let preview_row = anchor_row.or(first_valid_row).unwrap();
            let cache_dir = st.current_cache_dir();
            let accent_rgb = parse_accent_hex(accent_hex.as_deref());
            let preview_png = thumbs::build_multi_drag_preview_png(
                &cache_dir,
                &preview_row.full_path,
                preview_row.mtime,
                preview_row.size,
                dragged_count,
                accent_rgb,
            );
            Ok((file_paths, preview_png, dragged_count, skipped_count))
        })
        .await
        .map_err(|e| format!("Task join error: {}", e))??;

    if dragged_count == 0 {
        return Ok(DragStartResultDto {
            dragged_count: 0,
            skipped_count,
        });
    }

    let win_clone = window.clone();
    window
        .run_on_main_thread(move || {
            let item = drag::DragItem::Files(file_paths);
            let preview = drag::Image::Raw(preview_png);
            let _ = drag::start_drag(
                &win_clone,
                item,
                preview,
                |_result, _cursor_pos| {},
                drag::Options::default(),
            );
        })
        .map_err(|e| format!("無法啟動系統拖曳：{}", e))?;

    Ok(DragStartResultDto {
        dragged_count,
        skipped_count,
    })
}

#[tauri::command]
pub async fn start_file_drag(
    media_id: i64,
    window: tauri::WebviewWindow,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    let st = state.inner().clone();
    let (file_path, preview_png) = tokio::task::spawn_blocking(move || {
        let row = {
            let conn = st.open_read_conn()?;
            queries::get_media_protocol_row(&conn, media_id)?
                .ok_or_else(|| "找不到指定的媒體檔案".to_string())?
        };

        let file_path = PathBuf::from(&row.full_path);
        if !file_path.exists() {
            return Err("檔案已不存在或無法存取".to_string());
        }

        let cache_dir = st.current_cache_dir();
        let preview_png =
            thumbs::build_drag_preview_png(&cache_dir, &row.full_path, row.mtime, row.size);
        Ok::<_, String>((file_path, preview_png))
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))??;

    let win_clone = window.clone();
    window
        .run_on_main_thread(move || {
            let item = drag::DragItem::Files(vec![file_path]);
            let preview = drag::Image::Raw(preview_png);
            let _ = drag::start_drag(
                &win_clone,
                item,
                preview,
                |_result, _cursor_pos| {},
                drag::Options::default(),
            );
        })
        .map_err(|e| format!("無法啟動系統拖曳：{}", e))?;

    Ok(())
}

#[tauri::command]
pub async fn get_plugins(
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<PluginManifestDto>, String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let conn = st.open_read_conn()?;
        let active = st.current_active_model_profile();
        let models_dir = st.current_models_dir();
        Ok(plugins::load_plugin_manifests(
            &conn,
            Some(&models_dir),
            &active,
        ))
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub fn toggle_plugin(
    plugin_id: String,
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<PluginManifestDto>, String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    let next = !plugins::is_plugin_enabled(&conn, &plugin_id);
    plugins::set_plugin_enabled(&conn, &plugin_id, next)?;
    state.invalidate_plugin_cache();
    let active = state.current_active_model_profile();
    let models_dir = state.current_models_dir();
    Ok(plugins::load_plugin_manifests(
        &conn,
        Some(&models_dir),
        &active,
    ))
}

#[tauri::command]
pub fn set_plugin_executable(
    plugin_id: String,
    executable_path: Option<String>,
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<PluginManifestDto>, String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    plugins::set_plugin_executable_path(&conn, &plugin_id, executable_path)?;
    state.invalidate_plugin_cache();
    let active = state.current_active_model_profile();
    let models_dir = state.current_models_dir();
    Ok(plugins::load_plugin_manifests(
        &conn,
        Some(&models_dir),
        &active,
    ))
}

// ============================================================================
// Phase 3A: AI Runtime, Model Management, Face Scan & Storage Overview
// ============================================================================

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FaceThumbsStorageDto {
    pub dir: String,
    pub file_count: u64,
    pub total_bytes: u64,
    pub total_faces: i64,
    pub scanned_images: i64,
    pub pending_images: i64,
    pub error_images: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiModelStorageEntryDto {
    pub id: String,
    pub name: String,
    pub installed: bool,
    pub active: bool,
    pub disk_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiModelsStorageDto {
    pub dir: String,
    pub default_dir: String,
    pub is_custom: bool,
    pub total_bytes: u64,
    pub active_profile: String,
    pub profiles: Vec<AiModelStorageEntryDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseStorageDto {
    pub path: String,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageOverviewDto {
    pub storage_dir: String,
    pub default_storage_dir: String,
    pub is_custom_storage_dir: bool,
    pub has_legacy_split_paths: bool,
    pub managed_total_bytes: u64,
    pub thumb_cache: thumbs::CacheStats,
    pub face_thumbs: FaceThumbsStorageDto,
    pub ai_models: AiModelsStorageDto,
    pub database: DatabaseStorageDto,
}

#[tauri::command]
pub async fn get_ai_runtime_status(
    state: State<'_, Arc<AppState>>,
) -> Result<runtime::AiProviderStatus, String> {
    if let Ok(cached) = state.cached_ai_status.lock() {
        if let Some(status) = cached.clone() {
            return Ok(status);
        }
    }
    let mode = state.current_ai_hardware_mode();
    let threads = state.ai_cpu_threads.load(Ordering::SeqCst).clamp(1, 8);
    let pause = state.ai_pause_on_browse.load(Ordering::SeqCst);
    let status = tokio::task::spawn_blocking(move || runtime::probe_runtime(&mode, threads, pause))
        .await
        .map_err(|e| format!("AI 硬體探針執行失敗：{}", e))?;
    if let Ok(mut cached) = state.cached_ai_status.lock() {
        *cached = Some(status.clone());
    }
    Ok(status)
}

#[tauri::command]
pub async fn set_ai_settings(
    hardware_mode: String,
    cpu_thread_limit: u32,
    pause_on_browse: bool,
    state: State<'_, Arc<AppState>>,
) -> Result<runtime::AiProviderStatus, String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let norm_mode = runtime::normalize_hardware_mode(&hardware_mode).to_string();
        let threads = cpu_thread_limit.clamp(1, 8);
        st.with_write_conn(|conn| {
            queries::set_setting(conn, "ai_hardware_mode", &norm_mode)?;
            queries::set_setting(conn, "ai_cpu_threads", &threads.to_string())?;
            queries::set_setting(
                conn,
                "ai_pause_on_browse",
                if pause_on_browse { "1" } else { "0" },
            )
        })?;
        if let Ok(mut guard) = st.ai_hardware_mode.write() {
            *guard = norm_mode.clone();
        }
        st.ai_cpu_threads.store(threads, Ordering::SeqCst);
        st.ai_pause_on_browse.store(pause_on_browse, Ordering::SeqCst);
        if let Ok(mut cached) = st.cached_ai_status.lock() {
            *cached = None;
        }
        let status = runtime::probe_runtime(&norm_mode, threads, pause_on_browse);
        if let Ok(mut cached) = st.cached_ai_status.lock() {
            *cached = Some(status.clone());
        }
        Ok(status)
    })
    .await
    .map_err(|e| format!("AI 硬體探針執行失敗：{}", e))?
}

#[tauri::command]
pub fn get_ai_models(
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<models::AiModelProfileDto>, String> {
    let active = state.current_active_model_profile();
    Ok(models::list_model_profiles(&state.current_models_dir(), &active))
}

#[tauri::command]
pub async fn download_ai_model(
    profile_id: String,
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    models::download_model_profile(app, state.inner().clone(), profile_id).await
}

#[tauri::command]
pub fn cancel_ai_model_download(state: State<'_, Arc<AppState>>) {
    state.model_download_cancel.store(true, Ordering::SeqCst);
}

#[tauri::command]
pub async fn import_ai_model(
    profile_id: String,
    zip_path: Option<String>,
    det_path: Option<String>,
    rec_path: Option<String>,
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<models::AiModelProfileDto>, String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        models::import_model_profile(
            &st,
            &profile_id,
            zip_path.as_deref(),
            det_path.as_deref(),
            rec_path.as_deref(),
        )
    })
    .await
    .map_err(|e| e.to_string())??;
    let active = state.current_active_model_profile();
    Ok(models::list_model_profiles(&state.current_models_dir(), &active))
}

#[tauri::command]
pub async fn remove_ai_model(
    profile_id: String,
    clear_face_data: bool,
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<models::AiModelProfileDto>, String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let res = models::remove_model_profile(&st, &profile_id, clear_face_data)?;
        if clear_face_data {
            st.persons_delete_gen.fetch_add(1, Ordering::Relaxed);
        }
        Ok::<_, String>(res)
    })
    .await
    .map_err(|e| e.to_string())??;
    let active = state.current_active_model_profile();
    Ok(models::list_model_profiles(&state.current_models_dir(), &active))
}

#[tauri::command]
pub async fn has_other_model_face_data(
    target_profile_id: String,
    state: State<'_, Arc<AppState>>,
) -> Result<bool, String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let conn = st.open_read_conn()?;
        queries::has_faces_from_other_model(&conn, &target_profile_id)
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub async fn switch_ai_model(
    target_profile_id: String,
    confirm_clear_data: bool,
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<models::AiModelProfileDto>, String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let res = models::switch_active_model_profile(&st, &target_profile_id, confirm_clear_data)?;
        if confirm_clear_data {
            st.persons_delete_gen.fetch_add(1, Ordering::Relaxed);
        }
        Ok::<_, String>(res)
    })
    .await
    .map_err(|e| e.to_string())??;
    let active = state.current_active_model_profile();
    Ok(models::list_model_profiles(&state.current_models_dir(), &active))
}

#[tauri::command]
pub fn start_face_scan(
    scope: String,
    folder_id: Option<i64>,
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    worker::spawn_face_scan(app, state.inner().clone(), scope, folder_id)
}

#[tauri::command]
pub fn pause_face_scan(state: State<'_, Arc<AppState>>) {
    state.face_scan_paused.store(true, Ordering::SeqCst);
}

#[tauri::command]
pub fn resume_face_scan(state: State<'_, Arc<AppState>>) {
    state.face_scan_paused.store(false, Ordering::SeqCst);
}

#[tauri::command]
pub fn cancel_face_scan(state: State<'_, Arc<AppState>>) {
    state.face_scan_cancel.store(true, Ordering::SeqCst);
    state.face_scan_paused.store(false, Ordering::SeqCst);
}

#[tauri::command]
pub fn notify_user_browsing_activity(state: State<'_, Arc<AppState>>) {
    state
        .last_browse_activity_ms
        .store(worker::now_epoch_ms(), Ordering::Relaxed);
}

#[tauri::command]
pub async fn reset_face_data(
    scope: Option<String>,
    state: State<'_, Arc<AppState>>,
) -> Result<u64, String> {
    let mode = scope.unwrap_or_else(|| "all".to_string());
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || -> Result<u64, String> {
        if mode == "errors_only" {
            return st.with_write_conn(|conn| queries::reset_error_face_scans(conn));
        }
        st.stop_and_wait_face_scan(std::time::Duration::from_millis(1500));
        st.with_write_conn(|conn| {
            queries::clear_all_face_data_tx(conn, None)?;
            st.bump_persons_delete_gen();
            Ok(())
        })?;
        let freed = pipeline::clear_face_thumbs_dir(&st.current_face_thumbs_dir());
        Ok(freed)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn get_face_scan_status(
    state: State<'_, Arc<AppState>>,
) -> Result<FaceScanCountsDto, String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let conn = st.open_read_conn()?;
        queries::get_face_scan_counts(&conn)
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub async fn get_media_faces(
    media_id: i64,
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<MediaFaceDto>, String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let conn = st.open_read_conn()?;
        queries::list_media_faces(&conn, media_id)
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

// ============================================================================
// Phase 3B: Faces-book Clustering, Person CRUD, AND/OR Filtering & Batch Export
// ============================================================================

#[tauri::command]
pub fn get_cluster_strictness(state: State<'_, Arc<AppState>>) -> String {
    state.current_cluster_strictness()
}

#[tauri::command]
pub fn set_cluster_strictness(
    strictness: String,
    state: State<'_, Arc<AppState>>,
) -> Result<String, String> {
    let saved = {
        let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
        cluster::set_cluster_strictness(&conn, &strictness)?
    };
    state.set_cluster_strictness_mem(&saved);
    Ok(saved)
}

#[tauri::command]
pub async fn cluster_unassigned_faces(
    state: State<'_, Arc<AppState>>,
) -> Result<cluster::ClusterStatsDto, String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let strictness = st.current_cluster_strictness();
        // Avoid fighting for SQLite write lock while background face scanning or root indexing is active
        if st.face_scan_running.load(Ordering::SeqCst) || st.index_running.load(Ordering::SeqCst) {
            let conn = st.open_read_conn()?;
            return cluster::current_cluster_stats(&conn, &strictness);
        }
        cluster::cluster_unassigned_faces_batched(
            &st.db,
            &strictness,
            cluster::CLUSTER_BATCH_SIZE,
            &st.persons_delete_gen,
            || {
                st.face_scan_running.load(Ordering::SeqCst)
                    || st.index_running.load(Ordering::SeqCst)
                    || st.shutdown_requested.load(Ordering::SeqCst)
            },
        )
    })
    .await
    .map_err(|e| format!("未分群補跑失敗：{}", e))?
}

#[tauri::command]
pub async fn recluster_faces(
    strictness: Option<String>,
    state: State<'_, Arc<AppState>>,
) -> Result<cluster::ClusterStatsDto, String> {
    if state.face_scan_running.load(Ordering::SeqCst) {
        return Err("背景人臉掃描進行中，請先暫停或停止掃描後再執行重新分群".to_string());
    }
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let next_strictness = strictness
            .as_deref()
            .map(cluster::normalize_strictness)
            .map(|s| s.to_string())
            .unwrap_or_else(|| st.current_cluster_strictness());
        let stats = {
            let conn = st.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
            if st.face_scan_running.load(Ordering::SeqCst) {
                return Err("背景人臉掃描進行中，請先暫停或停止掃描後再執行重新分群".to_string());
            }
            let res = cluster::recluster_faces(&conn, &next_strictness)?;
            st.persons_delete_gen.fetch_add(1, Ordering::Relaxed);
            res
        };
        st.set_cluster_strictness_mem(&stats.strictness);
        Ok(stats)
    })
    .await
    .map_err(|e| format!("重新分群失敗：{}", e))?
}

#[tauri::command]
pub async fn list_persons(
    include_hidden: bool,
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<PersonDto>, String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let conn = st.open_read_conn()?;
        queries::list_persons(&conn, include_hidden)
    })
    .await
    .map_err(|e| format!("載入人物清單失敗：{}", e))?
}

#[tauri::command]
pub async fn search_persons(
    query: String,
    limit: Option<u32>,
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<PersonDto>, String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let conn = st.open_read_conn()?;
        queries::search_persons(&conn, &query, limit.unwrap_or(20))
    })
    .await
    .map_err(|e| format!("搜尋人物失敗：{}", e))?
}

#[tauri::command]
pub async fn list_person_faces(
    person_id: i64,
    limit: Option<u32>,
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<PersonFaceThumbDto>, String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let conn = st.open_read_conn()?;
        queries::list_person_faces(&conn, person_id, limit.unwrap_or(80))
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub async fn rename_person(
    person_id: i64,
    name: String,
    state: State<'_, Arc<AppState>>,
) -> Result<PersonDto, String> {
    state
        .last_browse_activity_ms
        .store(worker::now_epoch_ms(), Ordering::Relaxed);
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let conn = st.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
        queries::rename_person(&conn, person_id, &name)
    })
    .await
    .map_err(|e| format!("重新命名人物失敗：{}", e))?
}

#[tauri::command]
pub async fn merge_persons(
    source_id: i64,
    target_id: i64,
    state: State<'_, Arc<AppState>>,
) -> Result<PersonDto, String> {
    state
        .last_browse_activity_ms
        .store(worker::now_epoch_ms(), Ordering::Relaxed);
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let conn = st.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let res = queries::merge_persons(&conn, source_id, target_id)?;
        st.persons_delete_gen.fetch_add(1, Ordering::Relaxed);
        Ok(res)
    })
    .await
    .map_err(|e| format!("合併人物失敗：{}", e))?
}

#[tauri::command]
pub async fn toggle_hide_person(
    person_id: i64,
    is_hidden: bool,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    state
        .last_browse_activity_ms
        .store(worker::now_epoch_ms(), Ordering::Relaxed);
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let conn = st.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
        queries::toggle_hide_person(&conn, person_id, is_hidden)
    })
    .await
    .map_err(|e| format!("切換人物隱藏狀態失敗：{}", e))?
}

#[tauri::command]
pub async fn set_person_cover_face(
    person_id: i64,
    face_id: i64,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let conn = st.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
        queries::set_person_cover_face(&conn, person_id, face_id)
    })
    .await
    .map_err(|e| format!("設定人物封面失敗：{}", e))?
}

#[tauri::command]
pub async fn assign_face_to_person(
    face_id: i64,
    target_person_id: Option<i64>,
    new_name: Option<String>,
    state: State<'_, Arc<AppState>>,
) -> Result<i64, String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let conn = st.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let res = queries::assign_face_to_person(&conn, face_id, target_person_id, new_name.as_deref())?;
        st.persons_delete_gen.fetch_add(1, Ordering::Relaxed);
        Ok(res)
    })
    .await
    .map_err(|e| format!("指派人臉失敗：{}", e))?
}

#[tauri::command]
pub async fn unassign_face(
    face_id: i64,
    state: State<'_, Arc<AppState>>,
) -> Result<i64, String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let conn = st.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let res = queries::unassign_face(&conn, face_id)?;
        st.persons_delete_gen.fetch_add(1, Ordering::Relaxed);
        Ok(res)
    })
    .await
    .map_err(|e| format!("移出人臉失敗：{}", e))?
}

#[tauri::command]
pub async fn ignore_face(
    face_id: i64,
    ignored: bool,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let conn = st.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
        queries::ignore_face(&conn, face_id, ignored)?;
        st.persons_delete_gen.fetch_add(1, Ordering::Relaxed);
        Ok(())
    })
    .await
    .map_err(|e| format!("忽略人臉失敗：{}", e))?
}

#[tauri::command]
pub async fn query_media_by_persons(
    person_ids: Vec<i64>,
    mode: String,
    sort_by: Option<String>,
    limit: Option<u32>,
    offset: Option<u32>,
    state: State<'_, Arc<AppState>>,
) -> Result<PersonMediaQueryResult, String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let conn = st.open_read_conn()?;
        queries::query_media_by_persons(
            &conn,
            &person_ids,
            &mode,
            sort_by.as_deref().unwrap_or("date-desc"),
            limit.unwrap_or(5000),
            offset.unwrap_or(0),
        )
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub async fn count_media_by_persons(
    person_ids: Vec<i64>,
    mode: String,
    state: State<'_, Arc<AppState>>,
) -> Result<u64, String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let conn = st.open_read_conn()?;
        queries::count_media_by_persons(&conn, &person_ids, &mode)
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub async fn scan_single_media_face(
    media_id: i64,
    state: State<'_, Arc<AppState>>,
) -> Result<worker::SingleMediaFaceScanResult, String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || worker::scan_single_media_face(&st, media_id))
        .await
        .map_err(|e| format!("單張人臉偵測失敗：{}", e))?
}

#[tauri::command]
pub fn preview_batch_export(
    media_ids: Vec<i64>,
    target_dir: Option<String>,
    export_structure: Option<String>,
    state: State<'_, Arc<AppState>>,
) -> Result<export::BatchExportPreviewDto, String> {
    export::preview_batch_export(
        &state,
        &media_ids,
        target_dir.as_deref(),
        export_structure.as_deref(),
    )
}

#[tauri::command]
pub fn start_batch_export(
    media_ids: Vec<i64>,
    target_dir: String,
    apply_crop_recipes: bool,
    conflict_mode: String,
    export_structure: Option<String>,
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    export::start_batch_export(
        app,
        state.inner().clone(),
        media_ids,
        target_dir,
        apply_crop_recipes,
        conflict_mode,
        export_structure,
    )
}

#[tauri::command]
pub async fn set_person_favorite(
    person_id: i64,
    is_favorite: bool,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    state
        .last_browse_activity_ms
        .store(worker::now_epoch_ms(), Ordering::Relaxed);
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let conn = st.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
        queries::set_person_favorite(&conn, person_id, is_favorite)
    })
    .await
    .map_err(|e| format!("更新珍藏人物失敗：{}", e))?
}

#[tauri::command]
pub async fn list_albums(state: State<'_, Arc<AppState>>) -> Result<Vec<AlbumDto>, String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let conn = st.open_read_conn()?;
        queries::list_albums(&conn)
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub fn create_album(
    name: String,
    initial_media_ids: Option<Vec<i64>>,
    state: State<'_, Arc<AppState>>,
) -> Result<AlbumDto, String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    queries::create_album(&conn, &name, initial_media_ids)
}

#[tauri::command]
pub fn rename_album(
    album_id: i64,
    name: String,
    state: State<'_, Arc<AppState>>,
) -> Result<AlbumDto, String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    queries::rename_album(&conn, album_id, &name)
}

#[tauri::command]
pub fn delete_album(album_id: i64, state: State<'_, Arc<AppState>>) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    queries::delete_album(&conn, album_id)
}

#[tauri::command]
pub fn set_album_cover(
    album_id: i64,
    media_id: Option<i64>,
    state: State<'_, Arc<AppState>>,
) -> Result<AlbumDto, String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    queries::set_album_cover(&conn, album_id, media_id)
}

#[tauri::command]
pub fn add_media_to_album(
    album_id: i64,
    media_ids: Vec<i64>,
    state: State<'_, Arc<AppState>>,
) -> Result<usize, String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    queries::add_media_to_album(&conn, album_id, &media_ids)
}

#[tauri::command]
pub fn remove_media_from_album(
    album_id: i64,
    media_ids: Vec<i64>,
    state: State<'_, Arc<AppState>>,
) -> Result<usize, String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    queries::remove_media_from_album(&conn, album_id, &media_ids)
}

#[tauri::command]
pub async fn list_album_media(
    album_id: i64,
    sort: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<MediaItemDto>, String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let conn = st.open_read_conn()?;
        queries::list_album_media(&conn, album_id, sort.as_deref(), limit, offset)
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub async fn list_media_albums(
    media_id: i64,
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<i64>, String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let conn = st.open_read_conn()?;
        queries::list_media_albums(&conn, media_id)
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub async fn get_memories_overview(
    seed_salt: Option<i64>,
    state: State<'_, Arc<AppState>>,
) -> Result<memories::MemoriesOverviewDto, String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let conn = st.open_read_conn()?;
        memories::get_memories_overview(&conn, seed_salt)
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub async fn get_memory_media_items(
    media_ids: Vec<i64>,
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<MediaItemDto>, String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let conn = st.open_read_conn()?;
        queries::get_media_items_by_ids_ordered(&conn, &media_ids)
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub async fn get_memories_settings(
    state: State<'_, Arc<AppState>>,
) -> Result<memories::MemoriesSettingsDto, String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let conn = st.open_read_conn()?;
        memories::get_memories_settings(&conn)
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub fn set_memories_enabled(
    enabled: bool,
    state: State<'_, Arc<AppState>>,
) -> Result<memories::MemoriesSettingsDto, String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    memories::set_memories_enabled(&conn, enabled)
}

#[tauri::command]
pub fn mark_memories_seen(
    date_key: String,
    state: State<'_, Arc<AppState>>,
) -> Result<memories::MemoriesSettingsDto, String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    memories::mark_memories_seen(&conn, &date_key)
}

#[tauri::command]
pub fn cancel_batch_export(state: State<'_, Arc<AppState>>) {
    state.batch_export_cancel.store(true, Ordering::SeqCst);
}

#[tauri::command]
pub async fn open_export_folder(
    path: String,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let lib_roots: Vec<String> = {
            let conn = st.open_read_conn()?;
            queries::list_library_roots(&conn)?
                .into_iter()
                .map(|r| r.path)
                .collect()
        };
        let internals = export::forbidden_internal_dirs(&st);
        let safe_dir = export::validate_export_target_dir(Path::new(&path), &lib_roots, &internals)?;
        if !safe_dir.is_dir() {
            return Err("目標資料夾不存在".to_string());
        }
        crate::storage::open_dir_in_explorer(&safe_dir)
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub async fn get_storage_overview(
    state: State<'_, Arc<AppState>>,
) -> Result<StorageOverviewDto, String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || -> Result<StorageOverviewDto, String> {
        let current_storage = st.current_storage_dir();
        let default_storage = st.default_storage_dir.clone();
        let is_custom_storage_dir = thumbs::normalize_path_for_compare(&current_storage)
            != thumbs::normalize_path_for_compare(&default_storage);
        let has_legacy_split_paths = st.has_legacy_split_paths();

        let current_cache = st.current_cache_dir();
        let default_cache = st.default_storage_dir.join("cache");
        let (cache_files, cache_bytes) = thumbs::compute_cache_stats(&current_cache);
        let is_custom_cache = thumbs::normalize_path_for_compare(&current_cache)
            != thumbs::normalize_path_for_compare(&default_cache);
        let limit_gb = st.cache_limit_gb.load(Ordering::SeqCst).clamp(1, 256);

        let current_face_thumbs = st.current_face_thumbs_dir();
        let (face_files, face_bytes) = pipeline::compute_dir_stats(&current_face_thumbs);
        let face_counts = {
            let conn = st.open_read_conn()?;
            queries::get_face_scan_counts(&conn)?
        };

        let active_profile = st.current_active_model_profile();
        let current_models = st.current_models_dir();
        let default_models = st.default_storage_dir.join("models");
        let is_custom_models = thumbs::normalize_path_for_compare(&current_models)
            != thumbs::normalize_path_for_compare(&default_models);
        let model_profiles = models::list_model_profiles(&current_models, &active_profile);
        let models_total_bytes = models::dir_disk_bytes(&current_models);
        let profile_entries = model_profiles
            .into_iter()
            .map(|p| AiModelStorageEntryDto {
                id: p.id,
                name: p.name,
                installed: p.installed,
                active: p.active,
                disk_bytes: p.disk_bytes,
            })
            .collect();

        let semantic_dir = st.current_semantic_dir();
        let semantic_bytes = if semantic_dir.is_dir() {
            pipeline::compute_dir_stats(&semantic_dir).1
        } else {
            0
        };
        let managed_total_bytes = cache_bytes
            .saturating_add(face_bytes)
            .saturating_add(models_total_bytes)
            .saturating_add(semantic_bytes);

        let mut db_bytes = std::fs::metadata(&st.db_path).map(|m| m.len()).unwrap_or(0);
        for suffix in ["-wal", "-shm"] {
            let sidecar = PathBuf::from(format!("{}{}", st.db_path.to_string_lossy(), suffix));
            if let Ok(m) = std::fs::metadata(&sidecar) {
                db_bytes = db_bytes.saturating_add(m.len());
            }
        }

        Ok(StorageOverviewDto {
            storage_dir: current_storage.to_string_lossy().to_string(),
            default_storage_dir: default_storage.to_string_lossy().to_string(),
            is_custom_storage_dir,
            has_legacy_split_paths,
            managed_total_bytes,
            thumb_cache: thumbs::CacheStats {
                cache_dir: current_cache.to_string_lossy().to_string(),
                default_cache_dir: default_cache.to_string_lossy().to_string(),
                is_custom: is_custom_cache,
                file_count: cache_files,
                total_bytes: cache_bytes,
                limit_gb,
            },
            face_thumbs: FaceThumbsStorageDto {
                dir: current_face_thumbs.to_string_lossy().to_string(),
                file_count: face_files,
                total_bytes: face_bytes,
                total_faces: face_counts.total_faces,
                scanned_images: face_counts.scanned_images,
                pending_images: face_counts.pending_images,
                error_images: face_counts.error_images,
            },
            ai_models: AiModelsStorageDto {
                dir: current_models.to_string_lossy().to_string(),
                default_dir: default_models.to_string_lossy().to_string(),
                is_custom: is_custom_models,
                total_bytes: models_total_bytes,
                active_profile,
                profiles: profile_entries,
            },
            database: DatabaseStorageDto {
                path: st.db_path.to_string_lossy().to_string(),
                total_bytes: db_bytes,
            },
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn export_edited_media(
    media_id: i64,
    recipe_json: String,
    dest_path: String,
    format: String,
    quality: u8,
    overwrite_original: bool,
    state: State<'_, Arc<AppState>>,
) -> Result<crop::ExportResult, String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || -> Result<crop::ExportResult, String> {
        let (row, raw_custom_exe, heic_custom_exe) = {
            let conn = st.open_read_conn()?;
            let row = queries::get_media_protocol_row(&conn, media_id)?
                .ok_or_else(|| "找不到指定的媒體檔案".to_string())?;
            let raw_custom = plugins::get_plugin_executable_path(&conn, "decoder-raw");
            let heic_custom = plugins::get_plugin_executable_path(&conn, "decoder-heic");
            (row, raw_custom, heic_custom)
        };

        if row.media_type != "image" {
            return Err("Crop 匯出目前僅支援靜態照片".to_string());
        }

        if overwrite_original {
            crop::validate_overwrite_ext(&row.ext)?;
        }

        let src_path = PathBuf::from(&row.full_path);
        let output_path = if overwrite_original {
            src_path.clone()
        } else {
            let dst = PathBuf::from(&dest_path);
            if thumbs::paths_refer_to_same_file(&src_path, &dst) {
                return Err("「另存新檔」的目標路徑不可與原檔相同；若確定要覆寫原檔，請使用下方的「覆寫原檔」選項".to_string());
            }
            dst
        };

        let ext_lower = row.ext.clone();
        let fmt = if overwrite_original {
            row.ext.trim_start_matches('.').to_lowercase()
        } else {
            format
        };

        let params = crop::parse_crop_params(&recipe_json)?;
        let oriented = thumbs::decode_full_oriented_image(
            &src_path,
            &ext_lower,
            raw_custom_exe.as_deref(),
            heic_custom_exe.as_deref(),
        )?;
        let edited = crop::CropPlugin::apply_typed(oriented, &params);
        let width = edited.width();
        let height = edited.height();
        let bytes = crop::encode_image_bytes(&edited, &fmt, quality)?;
        let size_bytes = bytes.len() as u64;
        crop::write_atomic_file(&output_path, &bytes)?;
        let result = crop::ExportResult {
            output_path: output_path.to_string_lossy().to_string(),
            width,
            height,
            size_bytes,
        };

        // If user explicitly overwrote the original file, clear its edit recipe & update size/mtime
        if overwrite_original {
            if let Ok(meta) = std::fs::metadata(&result.output_path) {
                let mtime = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_secs() as i64)
                    .unwrap_or(0);
                let _ = st.with_write_conn(|conn| {
                    let _ = queries::reset_edit_recipe(conn, media_id);
                    let _ = conn.execute(
                        "UPDATE media_items SET size = ?2, mtime = ?3, width = ?4, height = ?5, updated_at = ?6 WHERE id = ?1",
                        rusqlite::params![
                            media_id,
                            result.size_bytes as i64,
                            mtime,
                            result.width as i64,
                            result.height as i64,
                            queries::now_iso()
                        ],
                    );
                    Ok(())
                });
                st.invalidate_protocol_cache_media(media_id);
            }
        }

        Ok(result)
    })
    .await
    .map_err(|e| e.to_string())?
}

const BLOCKED_EXTERNAL_EXTS: &[&str] = &[
    ".exe", ".bat", ".cmd", ".com", ".ps1", ".psm1", ".psd1", ".vbs", ".vbe", ".js", ".jse",
    ".wsf", ".wsh", ".hta", ".url", ".reg", ".pif", ".chm", ".msc", ".cpl", ".scf", ".msi",
    ".msp", ".scr", ".lnk", ".jar", ".appx", ".msix", ".msixbundle", ".application", ".py",
    ".pyw", ".sh",
];

fn has_blocked_external_ext(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|ext| {
            let dotted = format!(".{}", ext.to_lowercase());
            BLOCKED_EXTERNAL_EXTS.contains(&dotted.as_str())
        })
        .unwrap_or(false)
}

fn has_supported_media_ext(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|ext| {
            let dotted = format!(".{}", ext.to_lowercase());
            scanner::is_supported_media_ext(&dotted)
        })
        .unwrap_or(false)
}

fn validate_external_target_path(
    conn: &rusqlite::Connection,
    raw_path: &str,
) -> Result<PathBuf, String> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return Err("檔案路徑為空".to_string());
    }
    let raw = Path::new(trimmed);
    if has_blocked_external_ext(raw) || !has_supported_media_ext(raw) {
        return Err("基於安全考量，僅允許開啟支援的照片或影片媒體檔案".to_string());
    }
    if !raw.is_file() {
        return Err("檔案不存在或無法存取".to_string());
    }
    let canonical = std::fs::canonicalize(raw)
        .map_err(|e| format!("無法解析檔案路徑：{}", e))?;
    if has_blocked_external_ext(&canonical) || !has_supported_media_ext(&canonical) {
        return Err("基於安全考量，僅允許開啟支援的照片或影片媒體檔案".to_string());
    }

    let target_norm = thumbs::normalize_path_for_compare(&canonical);
    let mut allowed_by_root = false;
    let mut stmt = conn
        .prepare("SELECT path FROM library_roots WHERE enabled = 1")
        .map_err(|e| format!("查詢圖庫根目錄失敗：{}", e))?;
    let roots = stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(|e| format!("讀取圖庫根目錄失敗：{}", e))?;
    for root_res in roots.flatten() {
        let root_norm = thumbs::normalize_path_for_compare(Path::new(&root_res));
        if target_norm.starts_with(&root_norm) {
            allowed_by_root = true;
            break;
        }
    }
    if !allowed_by_root {
        return Err("基於安全考量，僅允許開啟已啟用圖庫目錄內的媒體檔案".to_string());
    }

    Ok(thumbs::strip_verbatim_prefix(&canonical))
}

#[cfg(target_os = "windows")]
fn to_wide_null(s: &std::ffi::OsStr) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    s.encode_wide().chain(std::iter::once(0)).collect()
}

#[tauri::command]
pub async fn open_with_external_app(
    path: String,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let safe_path = {
            let conn = st.open_read_conn()?;
            validate_external_target_path(&conn, &path)?
        };
        #[cfg(target_os = "windows")]
        {
            use std::ffi::OsStr;
            use windows_sys::Win32::UI::Shell::ShellExecuteW;
            use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

            let op_w = to_wide_null(OsStr::new("open"));
            let file_w = to_wide_null(safe_path.as_os_str());
            let ret = unsafe {
                ShellExecuteW(
                    std::ptr::null_mut(),
                    op_w.as_ptr(),
                    file_w.as_ptr(),
                    std::ptr::null(),
                    std::ptr::null(),
                    SW_SHOWNORMAL,
                )
            };
            if (ret as usize) <= 32 {
                return Err(format!("無法以外部程式開啟（錯誤碼 {}）", ret as usize));
            }
            return Ok(());
        }
        #[cfg(not(target_os = "windows"))]
        {
            let _ = safe_path;
            Ok(())
        }
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub async fn reveal_in_explorer(
    path: String,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let safe_path = {
            let conn = st.open_read_conn()?;
            validate_external_target_path(&conn, &path)?
        };
        #[cfg(target_os = "windows")]
        {
            use windows_sys::Win32::System::Com::{
                CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED,
            };
            use windows_sys::Win32::UI::Shell::{ILCreateFromPathW, ILFree, SHOpenFolderAndSelectItems};

            struct ComGuard(bool);
            impl Drop for ComGuard {
                fn drop(&mut self) {
                    if self.0 {
                        unsafe { CoUninitialize() };
                    }
                }
            }

            struct PidlGuard(*mut windows_sys::Win32::UI::Shell::Common::ITEMIDLIST);
            impl Drop for PidlGuard {
                fn drop(&mut self) {
                    if !self.0.is_null() {
                        unsafe { ILFree(self.0) };
                    }
                }
            }

            let com_hr = unsafe { CoInitializeEx(std::ptr::null(), COINIT_APARTMENTTHREADED as u32) };
            let _com_guard = ComGuard(com_hr >= 0);

            let wide_path = to_wide_null(safe_path.as_os_str());
            let pidl = unsafe { ILCreateFromPathW(wide_path.as_ptr()) };
            if pidl.is_null() {
                return Err("無法建立檔案總管項目位置".to_string());
            }
            let _pidl_guard = PidlGuard(pidl);

            let hr = unsafe { SHOpenFolderAndSelectItems(pidl, 0, std::ptr::null(), 0) };
            if hr < 0 {
                return Err(format!("無法開啟檔案總管定位（HRESULT 0x{:08X}）", hr as u32));
            }
            return Ok(());
        }
        #[cfg(not(target_os = "windows"))]
        {
            let _ = safe_path;
            Ok(())
        }
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub fn list_custom_locales(
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<crate::i18n::CustomLocalePackDto>, String> {
    Ok(crate::i18n::list_custom_locales_in_dir(&state.locales_dir))
}

#[tauri::command]
pub fn import_custom_locale(
    source_path: String,
    state: State<'_, Arc<AppState>>,
) -> Result<crate::i18n::CustomLocalePackDto, String> {
    crate::i18n::import_custom_locale_in_dir(&state.locales_dir, Path::new(&source_path))
}

#[tauri::command]
pub fn delete_custom_locale(
    code: String,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    crate::i18n::delete_custom_locale_in_dir(&state.locales_dir, &code)
}

#[tauri::command]
pub async fn export_locale_template(
    dest_path: String,
    content_json: String,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let library_roots: Vec<String> = {
            let conn = st.open_read_conn()?;
            queries::list_library_roots(&conn)?
                .into_iter()
                .map(|r| r.path)
                .collect()
        };
        let forbidden_dirs = vec![
            st.default_storage_dir.clone(),
            st.locales_dir.clone(),
            st.current_storage_dir(),
            st.current_cache_dir(),
            st.current_face_thumbs_dir(),
            st.current_models_dir(),
            st.current_semantic_dir(),
        ];
        crate::i18n::export_locale_template_to_path_checked(
            Path::new(&dest_path),
            &content_json,
            &library_roots,
            &forbidden_dirs,
        )
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub async fn get_third_party_notices(app: AppHandle) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let mut candidates = Vec::new();
        if let Ok(res_dir) = app.path().resource_dir() {
            candidates.push(res_dir.join("THIRD_PARTY_NOTICES.md"));
        }
        if let Ok(exe_path) = std::env::current_exe() {
            if let Some(exe_dir) = exe_path.parent() {
                candidates.push(exe_dir.join("THIRD_PARTY_NOTICES.md"));
            }
        }
        candidates.push(
            PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("..")
                .join("THIRD_PARTY_NOTICES.md"),
        );

        for path in candidates {
            if path.is_file() {
                return std::fs::read_to_string(&path)
                    .map_err(|e| format!("Failed to read THIRD_PARTY_NOTICES.md: {}", e));
            }
        }
        Err("THIRD_PARTY_NOTICES.md not found".to_string())
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub fn open_locales_dir(state: State<'_, Arc<AppState>>) -> Result<(), String> {
    crate::i18n::open_locales_dir_in_explorer(&state.locales_dir)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn validate_external_target_path_blocks_executables_and_outside_paths() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let base = std::env::temp_dir().join(format!(
            "bicasa_ext_guard_{}_{}",
            std::process::id(),
            nanos
        ));
        let enabled_root = base.join("enabled_lib");
        let disabled_root = base.join("disabled_lib");
        let outside_dir = base.join("outside");
        std::fs::create_dir_all(&enabled_root).unwrap();
        std::fs::create_dir_all(&disabled_root).unwrap();
        std::fs::create_dir_all(&outside_dir).unwrap();

        let state = AppState::for_test(&base).unwrap();
        {
            let conn = state.db.lock().unwrap();
            let _ = queries::insert_library_root(&conn, &enabled_root.to_string_lossy()).unwrap();
            let dis = queries::insert_library_root(&conn, &disabled_root.to_string_lossy()).unwrap();
            conn.execute(
                "UPDATE library_roots SET enabled = 0 WHERE id = ?1",
                rusqlite::params![dis.id],
            )
            .unwrap();
        }

        let conn = state.open_read_conn().unwrap();

        // Dangerous extensions inside enabled library must all be rejected
        for ext in BLOCKED_EXTERNAL_EXTS {
            let bad = enabled_root.join(format!("payload{}", ext));
            std::fs::write(&bad, b"x").unwrap();
            assert!(
                validate_external_target_path(&conn, &bad.to_string_lossy()).is_err(),
                "expected {} to be blocked",
                ext
            );
        }

        // Non-media files inside enabled library must be rejected by strict allowlist
        for ext in [".txt", ".pdf", ".doc", ".zip", ".svg"] {
            let non_media = enabled_root.join(format!("note{}", ext));
            std::fs::write(&non_media, b"data").unwrap();
            assert!(
                validate_external_target_path(&conn, &non_media.to_string_lossy()).is_err(),
                "expected non-media {} to be blocked",
                ext
            );
        }

        // Valid jpg outside library or inside disabled library (even if indexed in media_items) must be rejected
        let outside_jpg = outside_dir.join("photo.jpg");
        let disabled_jpg = disabled_root.join("photo.jpg");
        std::fs::write(&outside_jpg, b"jpg").unwrap();
        std::fs::write(&disabled_jpg, b"jpg").unwrap();
        {
            let write_conn = state.db.lock().unwrap();
            let dis_folder_id: i64 = write_conn
                .query_row(
                    "SELECT id FROM folders WHERE full_path = ?1",
                    rusqlite::params![queries::normalize_root_path(&disabled_root.to_string_lossy())],
                    |r| r.get(0),
                )
                .unwrap();
            write_conn
                .execute(
                    "INSERT INTO media_items (folder_id, full_path, filename, ext, media_type, size, mtime, updated_at)
                     VALUES (?1, ?2, 'photo.jpg', '.jpg', 'image', 3, 0, ?3)",
                    rusqlite::params![
                        dis_folder_id,
                        disabled_jpg.to_string_lossy().to_string(),
                        queries::now_iso()
                    ],
                )
                .unwrap();
        }
        assert!(validate_external_target_path(&conn, &outside_jpg.to_string_lossy()).is_err());
        assert!(validate_external_target_path(&conn, &disabled_jpg.to_string_lossy()).is_err());

        // Valid media files inside enabled library with shell metacharacters, comma, spaces & CJK must pass
        let safe_jpg = enabled_root.join("Mom & Dad ^ %1, 旅遊照片.jpg");
        let safe_mp4 = enabled_root.join("clip.mp4");
        std::fs::write(&safe_jpg, b"jpg").unwrap();
        std::fs::write(&safe_mp4, b"mp4").unwrap();
        let validated = validate_external_target_path(&conn, &safe_jpg.to_string_lossy()).unwrap();
        assert!(validated.is_file());
        assert!(!validated.to_string_lossy().starts_with(r"\\?\"));
        assert!(validate_external_target_path(&conn, &safe_mp4.to_string_lossy()).is_ok());

        drop(conn);
        drop(state);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn relocate_library_root_updates_paths_fts_and_preserves_metadata_and_guards() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let base = std::env::temp_dir().join(format!(
            "bicasa_reloc_{}_{}",
            std::process::id(),
            nanos
        ));
        let app_dir = base.join("app");
        let old_root_dir = base.join("OldLibrary");
        let old_sub_dir = old_root_dir.join("2026");
        let other_root_dir = base.join("OtherLibrary");
        let new_root_dir = base.join("新圖庫備份");
        std::fs::create_dir_all(&old_sub_dir).unwrap();
        std::fs::create_dir_all(&other_root_dir).unwrap();
        std::fs::create_dir_all(&new_root_dir).unwrap();

        let state = AppState::for_test(&app_dir).unwrap();
        let (root_id, mid, pid, fid_sub) = {
            let conn = state.db.lock().unwrap();
            let root = queries::insert_library_root(&conn, &old_root_dir.to_string_lossy()).unwrap();
            let _other =
                queries::insert_library_root(&conn, &other_root_dir.to_string_lossy()).unwrap();
            let rfid = root.root_folder_id.unwrap();
            conn.execute(
                "INSERT INTO folders (root_id, parent_id, name, full_path) VALUES (?1, ?2, '2026', ?3)",
                rusqlite::params![root.id, rfid, old_sub_dir.to_string_lossy().to_string()],
            )
            .unwrap();
            let fid_sub = conn.last_insert_rowid();
            let media_fp = old_sub_dir.join("family.jpg").to_string_lossy().to_string();
            conn.execute(
                "INSERT INTO media_items (folder_id, full_path, filename, ext, media_type, size, mtime, is_favorite, updated_at)
                 VALUES (?1, ?2, 'family.jpg', '.jpg', 'image', 2048, 100, 1, '2026-12-29')",
                rusqlite::params![fid_sub, media_fp],
            )
            .unwrap();
            let mid = conn.last_insert_rowid();
            conn.execute(
                "INSERT INTO media_fts (media_id, filename, folder_path, camera_model, tags_text, ai_caption)
                 VALUES (?1, 'family.jpg', ?2, 'Canon R6', '', '')",
                rusqlite::params![mid.to_string(), old_sub_dir.to_string_lossy().to_string()],
            )
            .unwrap();
            queries::save_edit_recipe(&conn, mid, r#"{"x":0.1,"y":0.1,"w":0.8,"h":0.8,"rotate90":0}"#)
                .unwrap();
            conn.execute(
                "INSERT INTO persons (name, is_unnamed, created_at) VALUES ('爸爸', 0, '2026-12-29')",
                [],
            )
            .unwrap();
            let pid = conn.last_insert_rowid();
            conn.execute(
                "INSERT INTO faces (media_id, person_id, bbox_json, confidence, is_manual, is_ignored)
                 VALUES (?1, ?2, '{\"x\":0.1,\"y\":0.1,\"w\":0.2,\"h\":0.2}', 0.95, 1, 0)",
                rusqlite::params![mid, pid],
            )
            .unwrap();
            (root.id, mid, pid, fid_sub)
        };

        // 1. Concurrency guard blocks relocation when face_scan_running is true
        state.face_scan_running.store(true, Ordering::SeqCst);
        let busy_err =
            relocate_library_root_inner(&state, root_id, &new_root_dir.to_string_lossy())
                .unwrap_err();
        assert!(busy_err.starts_with("ERR_RELOCATE_BUSY:"));
        state.face_scan_running.store(false, Ordering::SeqCst);

        // 2. Missing target, other root overlap, and internal dir overlaps rejected
        //    without cancelling ongoing subtree scan or video transcodes.
        let initial_subtree_gen = state.subtree_gen.load(Ordering::SeqCst);
        let transcode_cancel = state.register_transcode_cancel();
        assert!(
            relocate_library_root_inner(&state, root_id, &base.join("DoesNotExist").to_string_lossy())
                .unwrap_err()
                .starts_with("ERR_RELOCATE_NOT_DIR:")
        );
        assert!(
            relocate_library_root_inner(&state, root_id, &other_root_dir.to_string_lossy())
                .unwrap_err()
                .starts_with("ERR_RELOCATE_ROOT_OVERLAP:")
        );
        assert!(
            relocate_library_root_inner(&state, root_id, &app_dir.to_string_lossy())
                .unwrap_err()
                .starts_with("ERR_RELOCATE_INTERNAL_OVERLAP:")
        );
        assert!(
            relocate_library_root_inner(&state, root_id, &state.locales_dir.to_string_lossy())
                .unwrap_err()
                .starts_with("ERR_RELOCATE_INTERNAL_OVERLAP:")
        );
        assert_eq!(state.subtree_gen.load(Ordering::SeqCst), initial_subtree_gen);
        assert!(!transcode_cancel.load(Ordering::SeqCst));

        // 2b. Online root cannot be relocated into its own subfolder, and missing structure is rejected without modifying DB
        assert!(
            relocate_library_root_inner(&state, root_id, &old_sub_dir.to_string_lossy())
                .unwrap_err()
                .starts_with("ERR_RELOCATE_MISMATCH:")
        );
        assert!(
            relocate_library_root_inner(&state, root_id, &new_root_dir.to_string_lossy())
                .unwrap_err()
                .starts_with("ERR_RELOCATE_MISMATCH:")
        );
        assert_eq!(state.subtree_gen.load(Ordering::SeqCst), initial_subtree_gen);
        assert!(!transcode_cancel.load(Ordering::SeqCst));

        // Create matching structure inside new_root_dir so sample verification passes
        std::fs::create_dir_all(new_root_dir.join("2026")).unwrap();
        std::fs::write(new_root_dir.join("2026").join("family.jpg"), b"img").unwrap();

        // 3. Valid relocation cancels ongoing subtree scan/transcodes and updates paths, labels & FTS while preserving IDs, favorites, recipes, faces, persons
        let res =
            relocate_library_root_inner(&state, root_id, &new_root_dir.to_string_lossy()).unwrap();
        assert_eq!(state.subtree_gen.load(Ordering::SeqCst), initial_subtree_gen + 1);
        assert!(transcode_cancel.load(Ordering::SeqCst));
        state.unregister_transcode_cancel(&transcode_cancel);
        assert_eq!(res.updated_folders, 2);
        assert_eq!(res.updated_media, 1);

        let conn = state.open_read_conn().unwrap();
        let (r_path, r_label): (String, String) = conn
            .query_row(
                "SELECT path, label FROM library_roots WHERE id = ?1",
                rusqlite::params![root_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(r_path, queries::normalize_root_path(&new_root_dir.to_string_lossy()));
        assert_eq!(r_label, "新圖庫備份");

        let sub_path: String = conn
            .query_row(
                "SELECT full_path FROM folders WHERE id = ?1",
                rusqlite::params![fid_sub],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(
            sub_path,
            queries::normalize_root_path(&new_root_dir.join("2026").to_string_lossy())
        );

        let (m_path, m_fav): (String, i64) = conn
            .query_row(
                "SELECT full_path, is_favorite FROM media_items WHERE id = ?1",
                rusqlite::params![mid],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(
            m_path,
            queries::normalize_root_path(&new_root_dir.join("2026").join("family.jpg").to_string_lossy())
        );
        assert_eq!(m_fav, 1);
        assert!(queries::get_edit_recipe_json(&conn, mid).unwrap().is_some());

        let face_pid: i64 = conn
            .query_row(
                "SELECT person_id FROM faces WHERE media_id = ?1",
                rusqlite::params![mid],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(face_pid, pid);

        let fts_hits = queries::search_media_fts(&conn, "新圖庫備份", 10).unwrap();
        assert_eq!(fts_hits.len(), 1);
        assert_eq!(fts_hits[0].id, mid);
        let cam_hits = queries::search_media_fts(&conn, "Canon", 10).unwrap();
        assert_eq!(cam_hits.len(), 1);

        drop(conn);
        drop(state);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn relocate_folder_updates_subtree_only_and_enforces_guards() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let base = std::env::temp_dir().join(format!(
            "bicasa_reloc_folder_{}_{}",
            std::process::id(),
            nanos
        ));
        let app_dir = base.join("app");
        let root_dir = base.join("MyAlbums");
        let f_2024_dir = root_dir.join("2024");
        let f_2025_dir = root_dir.join("2025");
        let f_2026_dir = root_dir.join("2026");
        let f_2023_dir = root_dir.join("2023");
        let outside_dir = base.join("Outside");
        std::fs::create_dir_all(&f_2024_dir).unwrap();
        std::fs::create_dir_all(&f_2025_dir).unwrap();
        std::fs::create_dir_all(&f_2026_dir).unwrap();
        std::fs::create_dir_all(&f_2023_dir).unwrap();
        std::fs::create_dir_all(&outside_dir).unwrap();

        let state = AppState::for_test(&app_dir).unwrap();
        let (root_fid, fid_2024, fid_2025, mid_2024, mid_2025, pid) = {
            let conn = state.db.lock().unwrap();
            let root = queries::insert_library_root(&conn, &root_dir.to_string_lossy()).unwrap();
            let rfid = root.root_folder_id.unwrap();
            let insert_sub = |name: &str, path: &Path| {
                conn.execute(
                    "INSERT INTO folders (root_id, parent_id, name, full_path) VALUES (?1, ?2, ?3, ?4)",
                    rusqlite::params![root.id, rfid, name, path.to_string_lossy().to_string()],
                )
                .unwrap();
                conn.last_insert_rowid()
            };
            let f24 = insert_sub("2024", &f_2024_dir);
            let f25 = insert_sub("2025", &f_2025_dir);
            let _f26 = insert_sub("2026", &f_2026_dir);

            let m24_path = f_2024_dir.join("kyoto.jpg").to_string_lossy().to_string();
            conn.execute(
                "INSERT INTO media_items (folder_id, full_path, filename, ext, media_type, size, mtime, is_favorite, updated_at)
                 VALUES (?1, ?2, 'kyoto.jpg', '.jpg', 'image', 100, 100, 1, '2026-12-30')",
                rusqlite::params![f24, m24_path],
            )
            .unwrap();
            let m24 = conn.last_insert_rowid();
            conn.execute(
                "INSERT INTO media_fts (media_id, filename, folder_path, camera_model, tags_text, ai_caption)
                 VALUES (?1, 'kyoto.jpg', ?2, 'Sony A7', '', '')",
                rusqlite::params![m24.to_string(), f_2024_dir.to_string_lossy().to_string()],
            )
            .unwrap();
            queries::save_edit_recipe(&conn, m24, r#"{"x":0.1,"y":0.1,"w":0.8,"h":0.8,"rotate90":0}"#)
                .unwrap();

            conn.execute(
                "INSERT INTO persons (name, is_unnamed, created_at) VALUES ('媽媽', 0, '2026-12-30')",
                [],
            )
            .unwrap();
            let pid = conn.last_insert_rowid();
            conn.execute(
                "INSERT INTO faces (media_id, person_id, bbox_json, confidence, is_manual, is_ignored)
                 VALUES (?1, ?2, '{\"x\":0.1,\"y\":0.1,\"w\":0.2,\"h\":0.2}', 0.95, 1, 0)",
                rusqlite::params![m24, pid],
            )
            .unwrap();

            let m25_path = f_2025_dir.join("osaka.jpg").to_string_lossy().to_string();
            conn.execute(
                "INSERT INTO media_items (folder_id, full_path, filename, ext, media_type, size, mtime, is_favorite, updated_at)
                 VALUES (?1, ?2, 'osaka.jpg', '.jpg', 'image', 100, 100, 0, '2026-12-30')",
                rusqlite::params![f25, m25_path],
            )
            .unwrap();
            let m25 = conn.last_insert_rowid();
            (rfid, f24, f25, m24, m25, pid)
        };

        // Guards: root rejected, outside root rejected, existing sibling conflict rejected, mismatch rejected
        assert!(relocate_folder_inner(&state, root_fid, &f_2023_dir.to_string_lossy())
            .unwrap_err()
            .starts_with("ERR_RELOCATE_FOLDER_IS_ROOT:"));
        assert!(relocate_folder_inner(&state, fid_2024, &outside_dir.to_string_lossy())
            .unwrap_err()
            .starts_with("ERR_RELOCATE_OUTSIDE_ROOT:"));
        assert!(relocate_folder_inner(&state, fid_2024, &f_2025_dir.to_string_lossy())
            .unwrap_err()
            .starts_with("ERR_RELOCATE_FOLDER_CONFLICT:"));
        assert!(relocate_folder_inner(&state, fid_2024, &f_2023_dir.to_string_lossy())
            .unwrap_err()
            .starts_with("ERR_RELOCATE_MISMATCH:"));

        // Place expected file inside 2023 and remove old 2024 dir -> valid relocate succeeds
        std::fs::remove_dir_all(&f_2024_dir).unwrap();
        std::fs::write(f_2023_dir.join("kyoto.jpg"), b"img").unwrap();
        let res = relocate_folder_inner(&state, fid_2024, &f_2023_dir.to_string_lossy()).unwrap();
        assert_eq!(res.updated_folders, 1);
        assert_eq!(res.updated_media, 1);

        let conn = state.open_read_conn().unwrap();
        let (f24_name, f24_path): (String, String) = conn
            .query_row(
                "SELECT name, full_path FROM folders WHERE id = ?1",
                rusqlite::params![fid_2024],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(f24_name, "2023");
        assert_eq!(f24_path, queries::normalize_root_path(&f_2023_dir.to_string_lossy()));

        // Sibling 2025 is completely untouched
        let f25_path: String = conn
            .query_row(
                "SELECT full_path FROM folders WHERE id = ?1",
                rusqlite::params![fid_2025],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(f25_path, queries::normalize_root_path(&f_2025_dir.to_string_lossy()));
        let m25_path: String = conn
            .query_row(
                "SELECT full_path FROM media_items WHERE id = ?1",
                rusqlite::params![mid_2025],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(
            m25_path,
            queries::normalize_root_path(&f_2025_dir.join("osaka.jpg").to_string_lossy())
        );

        // Relocated media metadata & FTS preserved/updated
        let (m24_path, m24_fav): (String, i64) = conn
            .query_row(
                "SELECT full_path, is_favorite FROM media_items WHERE id = ?1",
                rusqlite::params![mid_2024],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(
            m24_path,
            queries::normalize_root_path(&f_2023_dir.join("kyoto.jpg").to_string_lossy())
        );
        assert_eq!(m24_fav, 1);
        assert!(queries::get_edit_recipe_json(&conn, mid_2024).unwrap().is_some());
        let face_pid: i64 = conn
            .query_row(
                "SELECT person_id FROM faces WHERE media_id = ?1",
                rusqlite::params![mid_2024],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(face_pid, pid);
        let fts_hits = queries::search_media_fts(&conn, "2023", 10).unwrap();
        assert_eq!(fts_hits.len(), 1);
        assert_eq!(fts_hits[0].id, mid_2024);

        drop(conn);
        drop(state);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn validate_open_folder_target_checks_db_enabled_and_disk() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let base = std::env::temp_dir().join(format!(
            "bicasa_open_dir_{}_{}",
            std::process::id(),
            nanos
        ));
        let app_dir = base.join("app");
        let enabled_root = base.join("Enabled");
        let enabled_sub = enabled_root.join("Sub");
        let disabled_root = base.join("Disabled");
        std::fs::create_dir_all(&enabled_sub).unwrap();
        std::fs::create_dir_all(&disabled_root).unwrap();

        let state = AppState::for_test(&app_dir).unwrap();
        let (sub_fid, dis_fid) = {
            let conn = state.db.lock().unwrap();
            let er = queries::insert_library_root(&conn, &enabled_root.to_string_lossy()).unwrap();
            let dr = queries::insert_library_root(&conn, &disabled_root.to_string_lossy()).unwrap();
            conn.execute(
                "UPDATE library_roots SET enabled = 0 WHERE id = ?1",
                rusqlite::params![dr.id],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO folders (root_id, parent_id, name, full_path) VALUES (?1, ?2, 'Sub', ?3)",
                rusqlite::params![
                    er.id,
                    er.root_folder_id.unwrap(),
                    enabled_sub.to_string_lossy().to_string()
                ],
            )
            .unwrap();
            (conn.last_insert_rowid(), dr.root_folder_id.unwrap())
        };

        let conn = state.open_read_conn().unwrap();
        assert!(validate_open_folder_target(&conn, 999_999)
            .unwrap_err()
            .starts_with("ERR_FOLDER_NOT_FOUND:"));
        assert!(validate_open_folder_target(&conn, dis_fid)
            .unwrap_err()
            .starts_with("ERR_FOLDER_OFFLINE:"));
        let ok_dir = validate_open_folder_target(&conn, sub_fid).unwrap();
        assert!(ok_dir.is_dir());

        std::fs::remove_dir_all(&enabled_sub).unwrap();
        assert!(validate_open_folder_target(&conn, sub_fid)
            .unwrap_err()
            .starts_with("ERR_FOLDER_OFFLINE:"));

        drop(conn);
        drop(state);
        let _ = std::fs::remove_dir_all(&base);
    }

    /// Automated Architecture Guard #2:
    /// Parses every `#[tauri::command]` block in `commands/mod.rs` and blocks:
    /// 1) Synchronous disk/DB I/O or un-whitelisted `.db.lock()` / `with_write_conn` on the UI thread.
    /// 2) Calling `.db.lock()` / `.open_read_conn()` / `.with_write_conn(` inside an `async fn` BEFORE `spawn_blocking`.
    #[test]
    fn arch_guard_no_sync_io_commands() {
        const LEGACY_SMALL_SYNC_COMMANDS: &[&str] = &[
            "set_gentle_bg_index",
            "toggle_favorite",
            "save_edit_recipe",
            "reset_edit_recipe",
            "toggle_plugin",
            "set_plugin_executable",
            "set_cluster_strictness",
            "create_album",
            "rename_album",
            "delete_album",
            "set_album_cover",
            "add_media_to_album",
            "remove_media_from_album",
            "set_memories_enabled",
            "mark_memories_seen",
        ];
        // Hard ceiling: do NOT grow this whitelist; convert new DB/I/O commands to `async + spawn_blocking`.
        assert!(
            LEGACY_SMALL_SYNC_COMMANDS.len() <= 15,
            "LEGACY_SMALL_SYNC_COMMANDS must not grow beyond 15 entries"
        );

        let mod_path = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/commands/mod.rs");
        let raw = std::fs::read_to_string(&mod_path).expect("read commands/mod.rs");
        let prod = match raw.find("#[cfg(test)]") {
            Some(pos) => &raw[..pos],
            None => &raw,
        };
        let lines: Vec<&str> = prod.lines().collect();

        let io_markers = [
            "open_read_conn",
            "std::fs",
            "fs::",
            "canonicalize",
            "scan_folder_shallow",
            "refresh_folder_with_cleanup",
            "compute_cache_stats",
            "clear_cache_dir",
            "build_drag_preview_png",
        ];
        let lock_markers = [".db.lock()", "with_write_conn"];

        let mut checked = 0usize;
        let mut violations = Vec::new();

        let mut i = 0;
        while i < lines.len() {
            if lines[i].trim() != "#[tauri::command]" {
                i += 1;
                continue;
            }
            let mut j = i + 1;
            while j < lines.len() && !lines[j].contains("pub fn ") && !lines[j].contains("pub async fn ") {
                j += 1;
            }
            if j >= lines.len() {
                break;
            }
            let sig_line = lines[j].trim();
            let is_async = sig_line.contains("pub async fn ");
            let name_start = sig_line
                .find("fn ")
                .map(|p| p + 3)
                .unwrap_or(0);
            let fn_name: String = sig_line[name_start..]
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric() || *c == '_')
                .collect();

            // Collect function body by brace depth starting at signature line
            let mut depth: i32 = 0;
            let mut started = false;
            let mut body_lines: Vec<String> = Vec::new();
            let mut k = j;
            while k < lines.len() {
                let raw_line = lines[k];
                let code_part = match raw_line.find("//") {
                    Some(pos) => &raw_line[..pos],
                    None => raw_line,
                };
                for ch in code_part.chars() {
                    if ch == '{' {
                        depth += 1;
                        started = true;
                    } else if ch == '}' {
                        depth -= 1;
                    }
                }
                body_lines.push(code_part.to_string());
                if started && depth == 0 {
                    break;
                }
                k += 1;
            }
            let body = body_lines.join("\n");
            checked += 1;

            let has_io = io_markers.iter().any(|m| body.contains(m));
            let has_lock = lock_markers.iter().any(|m| body.contains(m));
            let has_spawn_blocking = body.contains("spawn_blocking");

            if has_io && !(is_async && has_spawn_blocking) {
                violations.push(format!(
                    "{}: touches I/O or read conn without `pub async fn` + `spawn_blocking`",
                    fn_name
                ));
            }
            if has_lock && !LEGACY_SMALL_SYNC_COMMANDS.contains(&fn_name.as_str()) {
                if !(is_async && has_spawn_blocking) {
                    violations.push(format!(
                        "{}: acquires DB write lock synchronously (not in LEGACY_SMALL_SYNC_COMMANDS)",
                        fn_name
                    ));
                }
            }
            if is_async && has_spawn_blocking {
                let sb_pos = body.find("spawn_blocking").unwrap();
                let before_sb = &body[..sb_pos];
                if before_sb.contains(".db.lock()")
                    || before_sb.contains("open_read_conn")
                    || before_sb.contains("with_write_conn")
                {
                    violations.push(format!(
                        "{}: acquires DB lock/read conn BEFORE `spawn_blocking`",
                        fn_name
                    ));
                }
            }

            i = k + 1;
        }

        assert!(checked >= 50, "Parser found too few commands ({})", checked);
        assert!(
            violations.is_empty(),
            "Architecture Guard #2 failed:\n{}",
            violations.join("\n")
        );
    }
}
