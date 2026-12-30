use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::OnceLock;
use std::time::UNIX_EPOCH;

static SCAN_POOL: OnceLock<rayon::ThreadPool> = OnceLock::new();

fn scan_rayon_pool() -> &'static rayon::ThreadPool {
    SCAN_POOL.get_or_init(|| {
        rayon::ThreadPoolBuilder::new()
            .num_threads(4)
            .build()
            .expect("Failed to initialize shared scan Rayon pool")
    })
}

use chrono::{DateTime, Local};
use rayon::prelude::*;
use rusqlite::params;
use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::db::queries::{self, FolderDto};
use crate::media::exif::read_image_meta;
use crate::state::AppState;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanProgressEvent {
    pub root_id: i64,
    pub scanned_folders: usize,
    pub total_known_folders: usize,
    pub indexed_media: usize,
    pub current_folder: String,
    pub done: bool,
    pub cancelled: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SubtreeUpdatedEvent {
    pub folder_id: i64,
    pub scanned_subfolders: usize,
    pub media_added: usize,
    pub done: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GentleIndexStatusEvent {
    pub enabled: bool,
    pub active: bool,
    pub remaining_unscanned: i64,
    pub current_folder: String,
    pub media_added: usize,
}

#[derive(Debug, Clone, Copy)]
struct MediaClassification {
    media_type: &'static str,
    decoder_plugin_id: Option<&'static str>,
    is_readable_image: bool,
}

fn classify_extension(ext_lower: &str) -> Option<MediaClassification> {
    match ext_lower {
        ".jpg" | ".jpeg" | ".png" | ".webp" | ".gif" | ".bmp" | ".tif" | ".tiff" => {
            Some(MediaClassification {
                media_type: "image",
                decoder_plugin_id: None,
                is_readable_image: true,
            })
        }
        ".heic" | ".heif" => Some(MediaClassification {
            media_type: "image",
            decoder_plugin_id: Some("decoder-heic"),
            is_readable_image: false,
        }),
        ".cr2" | ".cr3" | ".arw" | ".nef" | ".dng" | ".raf" => Some(MediaClassification {
            media_type: "image",
            decoder_plugin_id: Some("decoder-raw"),
            is_readable_image: false,
        }),
        ".mp4" | ".webm" => Some(MediaClassification {
            media_type: "video",
            decoder_plugin_id: None,
            is_readable_image: false,
        }),
        ext if crate::plugins::external::is_legacy_video_ext(ext) => Some(MediaClassification {
            media_type: "video",
            decoder_plugin_id: Some("decoder-ffmpeg"),
            is_readable_image: false,
        }),
        _ => None,
    }
}

pub fn is_supported_media_ext(ext_lower: &str) -> bool {
    classify_extension(ext_lower).is_some()
}

fn is_ignored_dir_name(name: &str) -> bool {
    name.starts_with('.')
        || name.starts_with('$')
        || name.starts_with("~$")
        || name.eq_ignore_ascii_case("system volume information")
}

fn directory_has_subfolders(path: &Path) -> bool {
    let Ok(entries) = std::fs::read_dir(path) else {
        return false;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if is_ignored_dir_name(&name) {
            continue;
        }
        if entry.file_type().map(|ft| ft.is_dir()).unwrap_or(false) {
            return true;
        }
    }
    false
}

fn mtime_to_iso(mtime_secs: i64) -> String {
    DateTime::from_timestamp(mtime_secs, 0)
        .map(|dt| dt.with_timezone(&Local).format("%Y-%m-%dT%H:%M:%S").to_string())
        .unwrap_or_else(|| "1970-01-01T00:00:00".to_string())
}

struct DiscoveredFile {
    full_path: PathBuf,
    full_path_str: String,
    filename: String,
    ext_lower: String,
    class: MediaClassification,
    size: i64,
    mtime: i64,
}

/// Scans ONLY immediate children of `folder_id` (lazy expansion, NAS-safe).
/// Returns updated child folders and number of newly added/updated media files.
pub fn scan_folder_shallow(
    state: &AppState,
    folder_id: i64,
    force_refresh: bool,
) -> Result<(Vec<FolderDto>, usize), String> {
    scan_folder_shallow_with_threads(state, folder_id, force_refresh, 4)
}

pub fn scan_folder_shallow_with_threads(
    state: &AppState,
    folder_id: i64,
    force_refresh: bool,
    num_threads: usize,
) -> Result<(Vec<FolderDto>, usize), String> {
    let folder = {
        let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
        queries::get_folder(&conn, folder_id)?
            .ok_or_else(|| "ERR_FOLDER_NOT_FOUND: 找不到指定的資料夾".to_string())?
    };

    if !force_refresh && folder.last_scanned_at.is_some() {
        let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let children = queries::list_child_folders(&conn, folder_id)?;
        return Ok((children, 0));
    }

    let dir_path = PathBuf::from(&folder.full_path);
    let read_dir = std::fs::read_dir(&dir_path)
        .map_err(|e| format!("無法讀取資料夾 {}：{}", dir_path.display(), e))?;

    let mut discovered_dirs: Vec<(String, String, bool)> = Vec::new();
    let mut discovered_files: Vec<DiscoveredFile> = Vec::new();

    for entry in read_dir.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if is_ignored_dir_name(&name) {
            continue;
        }
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        let path = entry.path();
        let path_str = path.to_string_lossy().to_string();

        if ft.is_dir() {
            let has_sub = directory_has_subfolders(&path);
            discovered_dirs.push((name, path_str, has_sub));
        } else if ft.is_file() {
            let ext_lower = path
                .extension()
                .map(|e| format!(".{}", e.to_string_lossy().to_lowercase()))
                .unwrap_or_default();
            let Some(class) = classify_extension(&ext_lower) else {
                continue;
            };
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            let size = meta.len() as i64;
            let mtime = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_secs() as i64)
                .unwrap_or(0);
            discovered_files.push(DiscoveredFile {
                full_path: path,
                full_path_str: path_str,
                filename: name,
                ext_lower,
                class,
                size,
                mtime,
            });
        }
    }

    // Fetch existing media rows in this folder so we skip unchanged files!
    let existing_media: HashMap<String, (i64, i64, i64)> = {
        let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let mut stmt = conn
            .prepare("SELECT full_path, id, size, mtime FROM media_items WHERE folder_id = ?1")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![folder_id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    (row.get::<_, i64>(1)?, row.get::<_, i64>(2)?, row.get::<_, i64>(3)?),
                ))
            })
            .map_err(|e| e.to_string())?;
        rows.filter_map(|r| r.ok()).collect()
    };

    let files_to_index: Vec<DiscoveredFile> = discovered_files
        .iter()
        .filter(|f| match existing_media.get(&f.full_path_str) {
            Some((_, sz, mt)) => *sz != f.size || *mt != f.mtime,
            None => true,
        })
        .map(|f| DiscoveredFile {
            full_path: f.full_path.clone(),
            full_path_str: f.full_path_str.clone(),
            filename: f.filename.clone(),
            ext_lower: f.ext_lower.clone(),
            class: f.class,
            size: f.size,
            mtime: f.mtime,
        })
        .collect();

    // Extract dimensions + EXIF sequentially for gentle mode (1 thread),
    // or using the shared persistent 4-thread Rayon pool for normal/manual scans.
    fn extract_meta(
        f: &DiscoveredFile,
    ) -> (&DiscoveredFile, Option<i64>, Option<i64>, String, Option<String>, Option<String>) {
        let meta = if f.class.is_readable_image {
            read_image_meta(&f.full_path)
        } else {
            Default::default()
        };
        let taken_at = meta.taken_at.unwrap_or_else(|| mtime_to_iso(f.mtime));
        (f, meta.width, meta.height, taken_at, meta.camera_model, meta.exif_json)
    }
    let indexed_payloads: Vec<_> = if num_threads <= 1 {
        files_to_index.iter().map(extract_meta).collect()
    } else {
        scan_rayon_pool().install(|| files_to_index.par_iter().map(extract_meta).collect())
    };

    let seen_dir_paths: HashSet<String> = discovered_dirs.iter().map(|d| d.1.clone()).collect();
    let seen_file_paths: HashSet<String> =
        discovered_files.iter().map(|f| f.full_path_str.clone()).collect();

    let updated_count = indexed_payloads.len();
    let now = queries::now_iso();

    let mut orphan_thumbs: Vec<String> = Vec::new();
    let children = {
        let mut conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;

        // Upsert child folders
        for (name, path_str, has_sub) in &discovered_dirs {
            tx.execute(
                "INSERT INTO folders (root_id, parent_id, name, full_path, has_subfolders)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(full_path) DO UPDATE SET
                    name = excluded.name,
                    has_subfolders = excluded.has_subfolders",
                params![folder.root_id, folder_id, name, path_str, if *has_sub { 1 } else { 0 }],
            )
            .map_err(|e| e.to_string())?;
        }

        // Remove stale child folders deleted from disk
        if force_refresh {
            let existing_dirs: Vec<(i64, String)> = {
                let mut stmt = tx
                    .prepare("SELECT id, full_path FROM folders WHERE parent_id = ?1")
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map(params![folder_id], |r| Ok((r.get(0)?, r.get(1)?)))
                    .map_err(|e| e.to_string())?;
                rows.filter_map(|r| r.ok()).collect()
            };
            for (cid, cpath) in existing_dirs {
                if !seen_dir_paths.contains(&cpath) {
                    {
                        let mut thumb_stmt = tx
                            .prepare(
                                "WITH RECURSIVE sub(id) AS (
                                    SELECT ?1
                                    UNION ALL
                                    SELECT f.id FROM folders f JOIN sub s ON f.parent_id = s.id
                                 )
                                 SELECT fc.thumb_path
                                 FROM faces fc
                                 JOIN media_items m ON m.id = fc.media_id
                                 WHERE m.folder_id IN (SELECT id FROM sub)
                                   AND fc.thumb_path IS NOT NULL AND fc.thumb_path != ''",
                            )
                            .map_err(|e| e.to_string())?;
                        let rows = thumb_stmt
                            .query_map(params![cid], |r| r.get::<_, String>(0))
                            .map_err(|e| e.to_string())?;
                        for r in rows.flatten() {
                            orphan_thumbs.push(r);
                        }
                    }
                    tx.execute(
                        "WITH RECURSIVE sub(id) AS (
                            SELECT ?1
                            UNION ALL
                            SELECT f.id FROM folders f JOIN sub s ON f.parent_id = s.id
                         )
                         DELETE FROM media_fts WHERE CAST(media_id AS INTEGER) IN (
                            SELECT id FROM media_items WHERE folder_id IN (SELECT id FROM sub)
                         )",
                        params![cid],
                    )
                    .map_err(|e| e.to_string())?;
                    tx.execute("DELETE FROM folders WHERE id = ?1", params![cid])
                        .map_err(|e| e.to_string())?;
                }
            }
        }

        // Upsert new / changed media items and keep FTS5 in sync
        for (f, width, height, taken_at, camera_model, exif_json) in &indexed_payloads {
            tx.execute(
                "INSERT INTO media_items (
                    folder_id, full_path, filename, ext, media_type, decoder_plugin_id,
                    size, mtime, width, height, taken_at, exif_json, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
                 ON CONFLICT(full_path) DO UPDATE SET
                    filename = excluded.filename,
                    ext = excluded.ext,
                    media_type = excluded.media_type,
                    decoder_plugin_id = excluded.decoder_plugin_id,
                    size = excluded.size,
                    mtime = excluded.mtime,
                    width = COALESCE(excluded.width, media_items.width),
                    height = COALESCE(excluded.height, media_items.height),
                    taken_at = excluded.taken_at,
                    exif_json = COALESCE(excluded.exif_json, media_items.exif_json),
                    updated_at = excluded.updated_at",
                params![
                    folder_id,
                    f.full_path_str,
                    f.filename,
                    f.ext_lower,
                    f.class.media_type,
                    f.class.decoder_plugin_id,
                    f.size,
                    f.mtime,
                    width,
                    height,
                    taken_at,
                    exif_json,
                    now
                ],
            )
            .map_err(|e| e.to_string())?;

            let media_id: i64 = tx
                .query_row(
                    "SELECT id FROM media_items WHERE full_path = ?1",
                    params![f.full_path_str],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;

            let media_id_str = media_id.to_string();
            tx.execute(
                "DELETE FROM media_fts WHERE media_id = ?1",
                params![media_id_str],
            )
            .map_err(|e| e.to_string())?;
            tx.execute(
                "INSERT INTO media_fts (media_id, filename, folder_path, camera_model, tags_text, ai_caption)
                 VALUES (?1, ?2, ?3, ?4, '', '')",
                params![
                    media_id_str,
                    f.filename,
                    folder.full_path,
                    camera_model.as_deref().unwrap_or("")
                ],
            )
            .map_err(|e| e.to_string())?;
        }

        // Remove stale files deleted from disk
        if force_refresh {
            for (epath, (mid, _, _)) in &existing_media {
                if !seen_file_paths.contains(epath) {
                    {
                        let mut thumb_stmt = tx
                            .prepare(
                                "SELECT thumb_path FROM faces
                                 WHERE media_id = ?1 AND thumb_path IS NOT NULL AND thumb_path != ''",
                            )
                            .map_err(|e| e.to_string())?;
                        let rows = thumb_stmt
                            .query_map(params![mid], |r| r.get::<_, String>(0))
                            .map_err(|e| e.to_string())?;
                        for r in rows.flatten() {
                            orphan_thumbs.push(r);
                        }
                    }
                    tx.execute(
                        "DELETE FROM media_fts WHERE media_id = ?1",
                        params![mid.to_string()],
                    )
                    .map_err(|e| e.to_string())?;
                    tx.execute("DELETE FROM media_items WHERE id = ?1", params![mid])
                        .map_err(|e| e.to_string())?;
                }
            }
        }

        // Update folder scan timestamp and subfolder hint
        tx.execute(
            "UPDATE folders SET last_scanned_at = ?2, has_subfolders = ?3 WHERE id = ?1",
            params![folder_id, now, if !discovered_dirs.is_empty() { 1 } else { 0 }],
        )
        .map_err(|e| e.to_string())?;

        tx.commit().map_err(|e| e.to_string())?;

        queries::list_child_folders(&conn, folder_id)?
    };

    if !orphan_thumbs.is_empty() {
        crate::ai::pipeline::delete_orphan_face_thumbs(
            &state.current_face_thumbs_dir(),
            &orphan_thumbs,
        );
    }

    Ok((children, updated_count))
}

pub struct RefreshFolderOutcome {
    pub children: Vec<FolderDto>,
    pub updated_count: usize,
    pub removed: bool,
    pub parent_folder_id: Option<i64>,
    pub folder_name: Option<String>,
}

/// Deletes a non-root folder subtree's `media_fts` rows and `folders` rows (cascading `media_items`,
/// `faces`, `edit_recipes`), returning orphan `face_thumbs` relative paths to clean up outside the DB lock.
pub fn delete_folder_subtree_tx(
    conn: &rusqlite::Connection,
    folder_id: i64,
) -> Result<Vec<String>, String> {
    let orphan_thumbs: Vec<String> = {
        let mut stmt = conn
            .prepare(
                "WITH RECURSIVE sub(id) AS (
                    SELECT ?1
                    UNION ALL
                    SELECT f.id FROM folders f JOIN sub s ON f.parent_id = s.id
                 )
                 SELECT fc.thumb_path
                 FROM faces fc
                 JOIN media_items m ON m.id = fc.media_id
                 WHERE m.folder_id IN (SELECT id FROM sub)
                   AND fc.thumb_path IS NOT NULL AND fc.thumb_path != ''",
            )
            .map_err(|e| format!("查詢子資料夾頭像快取失敗：{}", e))?;
        let rows = stmt
            .query_map(params![folder_id], |r| r.get::<_, String>(0))
            .map_err(|e| format!("讀取子資料夾頭像快取失敗：{}", e))?;
        rows.filter_map(|r| r.ok()).collect()
    };

    conn.execute(
        "WITH RECURSIVE sub(id) AS (
            SELECT ?1
            UNION ALL
            SELECT f.id FROM folders f JOIN sub s ON f.parent_id = s.id
         )
         DELETE FROM media_fts WHERE CAST(media_id AS INTEGER) IN (
            SELECT id FROM media_items WHERE folder_id IN (SELECT id FROM sub)
         )",
        params![folder_id],
    )
    .map_err(|e| format!("清除子資料夾搜尋索引失敗：{}", e))?;

    conn.execute("DELETE FROM folders WHERE id = ?1", params![folder_id])
        .map_err(|e| format!("刪除失效子資料夾失敗：{}", e))?;

    Ok(orphan_thumbs)
}

/// Refreshes a folder with structured handling for missing/deleted subfolders and offline roots.
/// - Missing DB row -> `ERR_FOLDER_NOT_FOUND`
/// - Missing root dir (`parent_id IS NULL`) -> `ERR_ROOT_OFFLINE` (never deletes root DB data!)
/// - Missing subfolder while parent/root is online -> deletes stale subtree + orphan face thumbs, returns `removed = true`
pub fn refresh_folder_with_cleanup(
    state: &AppState,
    folder_id: i64,
) -> Result<RefreshFolderOutcome, String> {
    let info = {
        let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let Some(folder) = queries::get_folder(&conn, folder_id)? else {
            return Err("ERR_FOLDER_NOT_FOUND: 找不到指定的資料夾".to_string());
        };
        let root_path: Option<String> = conn
            .query_row(
                "SELECT path FROM library_roots WHERE id = ?1",
                params![folder.root_id],
                |r| r.get(0),
            )
            .ok();
        let parent_path: Option<String> = match folder.parent_id {
            Some(pid) => conn
                .query_row(
                    "SELECT full_path FROM folders WHERE id = ?1",
                    params![pid],
                    |r| r.get(0),
                )
                .ok(),
            None => None,
        };
        (folder, root_path, parent_path)
    };

    let (folder, root_path_opt, parent_path_opt) = info;
    if !Path::new(&folder.full_path).is_dir() {
        let Some(parent_id) = folder.parent_id else {
            return Err(format!(
                "ERR_ROOT_OFFLINE: 無法存取圖庫根目錄「{}」",
                folder.full_path
            ));
        };
        let parent_online = parent_path_opt
            .as_deref()
            .map(|p| Path::new(p).is_dir())
            .unwrap_or(false);
        let root_online = root_path_opt
            .as_deref()
            .map(|p| Path::new(p).is_dir())
            .unwrap_or(false);
        if !parent_online && !root_online {
            return Err(
                "ERR_ROOT_OFFLINE: 所屬圖庫根目錄目前離線或無法存取".to_string(),
            );
        }

        let orphan_thumbs = {
            let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
            conn.execute_batch("BEGIN IMMEDIATE;")
                .map_err(|e| format!("開始清理失效資料夾交易失敗：{}", e))?;
            let tx_res = (|| -> Result<Vec<String>, String> {
                let orphans = delete_folder_subtree_tx(&conn, folder_id)?;
                let has_sub: i64 = conn
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM folders WHERE parent_id = ?1)",
                        params![parent_id],
                        |r| r.get(0),
                    )
                    .unwrap_or(0);
                conn.execute(
                    "UPDATE folders SET has_subfolders = ?2 WHERE id = ?1",
                    params![parent_id, has_sub],
                )
                .map_err(|e| format!("更新父層資料夾標記失敗：{}", e))?;
                Ok(orphans)
            })();
            match tx_res {
                Ok(o) => {
                    conn.execute_batch("COMMIT;")
                        .map_err(|e| format!("提交清理失效資料夾交易失敗：{}", e))?;
                    o
                }
                Err(e) => {
                    let _ = conn.execute_batch("ROLLBACK;");
                    return Err(e);
                }
            }
        };

        if !orphan_thumbs.is_empty() {
            crate::ai::pipeline::delete_orphan_face_thumbs(
                &state.current_face_thumbs_dir(),
                &orphan_thumbs,
            );
        }

        return Ok(RefreshFolderOutcome {
            children: Vec::new(),
            updated_count: 0,
            removed: true,
            parent_folder_id: Some(parent_id),
            folder_name: Some(folder.name),
        });
    }

    let (children, updated_count) = scan_folder_shallow(state, folder_id, true)?;
    Ok(RefreshFolderOutcome {
        children,
        updated_count,
        removed: false,
        parent_folder_id: folder.parent_id,
        folder_name: Some(folder.name),
    })
}

/// Optional background recursive BFS indexer for a library root.
/// Emits `scan-progress` events without blocking UI navigation.
pub fn spawn_background_index_root(app: AppHandle, state: std::sync::Arc<AppState>, root_id: i64) {
    if state
        .index_running
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return;
    }
    state.index_cancel.store(false, Ordering::SeqCst);

    std::thread::spawn(move || {
        let start_folder_id = {
            let Ok(conn) = state.db.lock() else {
                state.index_running.store(false, Ordering::SeqCst);
                return;
            };
            conn.query_row(
                "SELECT id FROM folders WHERE root_id = ?1 AND parent_id IS NULL LIMIT 1",
                params![root_id],
                |r| r.get::<_, i64>(0),
            )
            .ok()
        };

        let Some(root_fid) = start_folder_id else {
            state.index_running.store(false, Ordering::SeqCst);
            return;
        };

        let mut queue: VecDeque<i64> = VecDeque::new();
        queue.push_back(root_fid);
        let mut scanned_folders = 0usize;
        let mut total_known = 1usize;
        let mut indexed_media = 0usize;
        let mut cancelled = false;

        while let Some(fid) = queue.pop_front() {
            if state.index_cancel.load(Ordering::SeqCst) {
                cancelled = true;
                break;
            }

            let folder_name = state
                .db
                .lock()
                .ok()
                .and_then(|conn| queries::get_folder(&conn, fid).ok().flatten())
                .map(|f| f.full_path)
                .unwrap_or_default();

            if let Ok((children, updated)) = scan_folder_shallow(&state, fid, true) {
                scanned_folders += 1;
                indexed_media += updated;
                for c in children {
                    total_known += 1;
                    queue.push_back(c.id);
                }
            }

            let _ = app.emit(
                "scan-progress",
                ScanProgressEvent {
                    root_id,
                    scanned_folders,
                    total_known_folders: total_known,
                    indexed_media,
                    current_folder: folder_name,
                    done: false,
                    cancelled: false,
                },
            );
        }

        let _ = app.emit(
            "scan-progress",
            ScanProgressEvent {
                root_id,
                scanned_folders,
                total_known_folders: total_known,
                indexed_media,
                current_folder: String::new(),
                done: true,
                cancelled,
            },
        );

        state.checkpoint_wal_passive();
        state.index_running.store(false, Ordering::SeqCst);
    });
}

/// Automatically scans unscanned subfolders beneath a non-root parent folder (capped at `max_folders`)
/// so empty parent folders like `1963` immediately reveal photos from `1963\06`, `1963\07`, etc.
/// Uses a generation token so navigating away cleanly supersedes any previous auto-scan.
pub fn spawn_folder_subtree_scan(
    app: AppHandle,
    state: std::sync::Arc<AppState>,
    folder_id: i64,
    max_folders: usize,
    force_refresh: bool,
) {
    let my_gen = state.subtree_gen.fetch_add(1, Ordering::SeqCst) + 1;
    let cap = max_folders.clamp(1, 5000);

    std::thread::spawn(move || {
        let initial_children = match scan_folder_shallow(&state, folder_id, force_refresh) {
            Ok((children, _)) => children,
            Err(_) => {
                let _ = app.emit(
                    "folder-subtree-updated",
                    SubtreeUpdatedEvent {
                        folder_id,
                        scanned_subfolders: 0,
                        media_added: 0,
                        done: true,
                    },
                );
                return;
            }
        };

        let mut queue: VecDeque<i64> = initial_children.into_iter().map(|c| c.id).collect();
        let mut scanned = 0usize;
        let mut total_added = 0usize;

        while let Some(child_id) = queue.pop_front() {
            if state.subtree_gen.load(Ordering::SeqCst) != my_gen || scanned >= cap {
                break;
            }

            let was_unscanned = state
                .db
                .lock()
                .ok()
                .and_then(|conn| queries::get_folder(&conn, child_id).ok().flatten())
                .map(|f| f.last_scanned_at.is_none())
                .unwrap_or(false);

            if let Ok((grandchildren, added)) = scan_folder_shallow(&state, child_id, force_refresh) {
                if force_refresh || was_unscanned {
                    scanned += 1;
                }
                total_added += added;
                for gc in grandchildren {
                    queue.push_back(gc.id);
                }

                if added > 0 || ((force_refresh || was_unscanned) && scanned % 3 == 0) {
                    let _ = app.emit(
                        "folder-subtree-updated",
                        SubtreeUpdatedEvent {
                            folder_id,
                            scanned_subfolders: scanned,
                            media_added: total_added,
                            done: false,
                        },
                    );
                }
            }
        }

        if state.subtree_gen.load(Ordering::SeqCst) == my_gen {
            let _ = app.emit(
                "folder-subtree-updated",
                SubtreeUpdatedEvent {
                    folder_id,
                    scanned_subfolders: scanned,
                    media_added: total_added,
                    done: true,
                },
            );
        }
    });
}

/// Low-I/O single-threaded throttled background indexer that slowly populates unscanned folders
/// without spiking disk or NAS utilization. Yields automatically while a full manual index runs.
pub fn spawn_gentle_background_indexer(app: AppHandle, state: std::sync::Arc<AppState>) {
    if state
        .gentle_index_running
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return;
    }

    std::thread::spawn(move || {
        let mut was_active = false;
        while state.gentle_index_enabled.load(Ordering::SeqCst) {
            if state.index_running.load(Ordering::SeqCst) {
                std::thread::sleep(std::time::Duration::from_millis(800));
                continue;
            }

            let next_target = state
                .open_read_conn()
                .ok()
                .and_then(|conn| queries::next_unscanned_folder(&conn).ok().flatten());

            let Some((fid, full_path)) = next_target else {
                if was_active {
                    was_active = false;
                    state.checkpoint_wal_passive();
                    let _ = app.emit(
                        "gentle-index-status",
                        GentleIndexStatusEvent {
                            enabled: true,
                            active: false,
                            remaining_unscanned: 0,
                            current_folder: String::new(),
                            media_added: 0,
                        },
                    );
                }
                for _ in 0..15 {
                    if !state.gentle_index_enabled.load(Ordering::SeqCst) {
                        break;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(200));
                }
                continue;
            };

            was_active = true;
            let media_added = scan_folder_shallow_with_threads(&state, fid, false, 1)
                .map(|(_, added)| added)
                .unwrap_or(0);

            // If scanning a folder failed or didn't mark last_scanned_at, mark it so the worker doesn't spin forever
            if let Ok(conn) = state.db.lock() {
                let _ = conn.execute(
                    "UPDATE folders SET last_scanned_at = COALESCE(last_scanned_at, ?2) WHERE id = ?1",
                    params![fid, queries::now_iso()],
                );
            }

            let remaining = state
                .open_read_conn()
                .ok()
                .and_then(|conn| queries::count_unscanned_folders(&conn).ok())
                .unwrap_or(0);

            let _ = app.emit(
                "gentle-index-status",
                GentleIndexStatusEvent {
                    enabled: state.gentle_index_enabled.load(Ordering::SeqCst),
                    active: remaining > 0,
                    remaining_unscanned: remaining,
                    current_folder: full_path,
                    media_added,
                },
            );

            // Gentle 450ms throttle between folders (sliced into 90ms sleeps for instant pause/shutdown)
            for _ in 0..5 {
                if !state.gentle_index_enabled.load(Ordering::SeqCst) {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(90));
            }
        }

        let _ = app.emit(
            "gentle-index-status",
            GentleIndexStatusEvent {
                enabled: false,
                active: false,
                remaining_unscanned: 0,
                current_folder: String::new(),
                media_added: 0,
            },
        );
        state.gentle_index_running.store(false, Ordering::SeqCst);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ignores_windows_system_and_recycle_dirs() {
        assert!(is_ignored_dir_name("$Recycle.Bin"));
        assert!(is_ignored_dir_name("$RECYCLE.BIN"));
        assert!(is_ignored_dir_name("System Volume Information"));
        assert!(is_ignored_dir_name("system volume information"));
        assert!(is_ignored_dir_name(".git"));
        assert!(is_ignored_dir_name("~$temp"));
        assert!(!is_ignored_dir_name("2026"));
        assert!(!is_ignored_dir_name("旅遊照片"));
    }

    #[test]
    fn lazy_scan_and_force_refresh_lifecycle() {
        let nanos = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let temp_base = std::env::temp_dir().join(format!(
            "bicasa_scan_test_{}_{}",
            std::process::id(),
            nanos
        ));
        let lib_dir = temp_base.join("library");
        let zh_sub = lib_dir.join("旅遊照片");
        std::fs::create_dir_all(&zh_sub).unwrap();

        let img_a = lib_dir.join("a.jpg");
        let img_b = zh_sub.join("b.png");
        image::RgbImage::from_pixel(32, 24, image::Rgb([100, 150, 200]))
            .save(&img_a)
            .unwrap();
        image::RgbImage::from_pixel(16, 16, image::Rgb([200, 100, 50]))
            .save(&img_b)
            .unwrap();

        let state = AppState::for_test(&temp_base).unwrap();
        let root = {
            let conn = state.db.lock().unwrap();
            queries::insert_library_root(&conn, &lib_dir.to_string_lossy()).unwrap()
        };
        let root_fid = root.root_folder_id.unwrap();

        // 1. First lazy scan finds 1 file + 1 Chinese subfolder
        let (children, added_1) = scan_folder_shallow(&state, root_fid, false).unwrap();
        assert_eq!(added_1, 1);
        assert_eq!(children.len(), 1);
        assert_eq!(children[0].name, "旅遊照片");

        // 2. Second non-force scan skips (0 newly indexed)
        let (_, added_2) = scan_folder_shallow(&state, root_fid, false).unwrap();
        assert_eq!(added_2, 0);

        // Scan subfolder
        let (_, sub_added) = scan_folder_shallow(&state, children[0].id, false).unwrap();
        assert_eq!(sub_added, 1);

        // 3. Delete root image and Chinese subfolder, then force_refresh
        std::fs::remove_file(&img_a).unwrap();
        std::fs::remove_dir_all(&zh_sub).unwrap();

        let (children_after, _) = scan_folder_shallow(&state, root_fid, true).unwrap();
        assert!(children_after.is_empty(), "deleted subfolder should be removed");

        let conn = state.db.lock().unwrap();
        let media_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM media_items", [], |r| r.get(0))
            .unwrap();
        let fts_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM media_fts", [], |r| r.get(0))
            .unwrap();
        let folder_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM folders WHERE parent_id IS NOT NULL", [], |r| r.get(0))
            .unwrap();
        assert_eq!(media_count, 0);
        assert_eq!(fts_count, 0);
        assert_eq!(folder_count, 0);
        drop(conn);
        drop(state);

        let _ = std::fs::remove_dir_all(&temp_base);
    }

    #[test]
    fn force_refresh_cleans_nested_subtree_media_fts() {
        let nanos = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let temp_base = std::env::temp_dir().join(format!(
            "bicasa_fts_cascade_{}_{}",
            std::process::id(),
            nanos
        ));
        let lib_dir = temp_base.join("root");
        let day1 = lib_dir.join("trip").join("day1");
        std::fs::create_dir_all(&day1).unwrap();
        image::RgbImage::from_pixel(24, 24, image::Rgb([30, 120, 210]))
            .save(day1.join("pic.jpg"))
            .unwrap();

        let state = AppState::for_test(&temp_base).unwrap();
        let root = {
            let conn = state.db.lock().unwrap();
            queries::insert_library_root(&conn, &lib_dir.to_string_lossy()).unwrap()
        };
        let root_fid = root.root_folder_id.unwrap();

        let (root_children, _) = scan_folder_shallow(&state, root_fid, false).unwrap();
        let trip_id = root_children[0].id;
        let (trip_children, _) = scan_folder_shallow(&state, trip_id, false).unwrap();
        let day1_id = trip_children[0].id;
        let (_, added) = scan_folder_shallow(&state, day1_id, false).unwrap();
        assert_eq!(added, 1);

        // Delete entire nested folder `trip/` and refresh `root`
        std::fs::remove_dir_all(lib_dir.join("trip")).unwrap();
        scan_folder_shallow(&state, root_fid, true).unwrap();

        let conn = state.db.lock().unwrap();
        let sub_folders: i64 = conn
            .query_row("SELECT COUNT(*) FROM folders WHERE parent_id IS NOT NULL", [], |r| r.get(0))
            .unwrap();
        let media_cnt: i64 = conn
            .query_row("SELECT COUNT(*) FROM media_items", [], |r| r.get(0))
            .unwrap();
        let fts_cnt: i64 = conn
            .query_row("SELECT COUNT(*) FROM media_fts", [], |r| r.get(0))
            .unwrap();
        assert_eq!((sub_folders, media_cnt, fts_cnt), (0, 0, 0));
        drop(conn);
        drop(state);

        let _ = std::fs::remove_dir_all(&temp_base);
    }

    #[test]
    fn refresh_folder_with_cleanup_removes_deleted_subfolder_and_preserves_parent_and_root() {
        let nanos = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let temp_base = std::env::temp_dir().join(format!(
            "bicasa_refresh_clean_{}_{}",
            std::process::id(),
            nanos
        ));
        let lib_dir = temp_base.join("library");
        let sub_dir = lib_dir.join("DeletedSub");
        std::fs::create_dir_all(&sub_dir).unwrap();
        image::RgbImage::from_pixel(16, 16, image::Rgb([10, 20, 30]))
            .save(sub_dir.join("x.png"))
            .unwrap();

        let state = AppState::for_test(&temp_base).unwrap();
        let root = {
            let conn = state.db.lock().unwrap();
            queries::insert_library_root(&conn, &lib_dir.to_string_lossy()).unwrap()
        };
        let root_fid = root.root_folder_id.unwrap();
        let (children, _) = scan_folder_shallow(&state, root_fid, true).unwrap();
        let sub_fid = children[0].id;
        let _ = scan_folder_shallow(&state, sub_fid, true).unwrap();

        // Delete subfolder from disk, parent/root remains online
        std::fs::remove_dir_all(&sub_dir).unwrap();
        let out = refresh_folder_with_cleanup(&state, sub_fid).unwrap();
        assert!(out.removed);
        assert_eq!(out.folder_name.as_deref(), Some("DeletedSub"));
        assert_eq!(out.parent_folder_id, Some(root_fid));

        {
            let conn = state.db.lock().unwrap();
            assert!(queries::get_folder(&conn, sub_fid).unwrap().is_none());
            assert!(queries::get_folder(&conn, root_fid).unwrap().is_some());
            let media_cnt: i64 = conn
                .query_row("SELECT COUNT(*) FROM media_items", [], |r| r.get(0))
                .unwrap();
            let fts_cnt: i64 = conn
                .query_row("SELECT COUNT(*) FROM media_fts", [], |r| r.get(0))
                .unwrap();
            assert_eq!((media_cnt, fts_cnt), (0, 0));
        }

        // Calling on deleted folder ID returns ERR_FOLDER_NOT_FOUND
        assert!(refresh_folder_with_cleanup(&state, sub_fid)
            .err()
            .unwrap()
            .starts_with("ERR_FOLDER_NOT_FOUND:"));

        // Deleting root directory itself must NEVER delete root row from DB
        std::fs::remove_dir_all(&lib_dir).unwrap();
        assert!(refresh_folder_with_cleanup(&state, root_fid)
            .err()
            .unwrap()
            .starts_with("ERR_ROOT_OFFLINE:"));
        {
            let conn = state.db.lock().unwrap();
            assert!(queries::get_folder(&conn, root_fid).unwrap().is_some());
        }

        drop(state);
        let _ = std::fs::remove_dir_all(&temp_base);
    }
}
