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

pub(crate) fn read_dir_mtime_secs(path: &Path) -> Option<i64> {
    std::fs::metadata(path)
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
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

pub struct CancellableScanOutcome {
    pub children: Vec<FolderDto>,
    pub child_ids: Vec<i64>,
    pub updated_count: usize,
    pub cancelled: bool,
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
    let out = scan_folder_shallow_cancellable(state, folder_id, force_refresh, num_threads, || false)?;
    Ok((out.children, out.updated_count))
}

/// Lightweight shallow folder scanner for background BFS loops.
/// Skips `queries::list_child_folders` (avoiding expensive `get_all_folder_counts` on every folder)
/// and populates `child_ids` only via `queries::list_child_folder_ids`.
pub fn scan_folder_shallow_for_bfs<F>(
    state: &AppState,
    folder_id: i64,
    force_refresh: bool,
    num_threads: usize,
    cancel_check: F,
) -> Result<CancellableScanOutcome, String>
where
    F: Fn() -> bool + Sync,
{
    scan_folder_shallow_inner(state, folder_id, force_refresh, num_threads, false, cancel_check)
}

/// Cancellable shallow folder scanner.
/// - Periodically polls `cancel_check()` inside `read_dir` and EXIF extraction loops (single-thread and Rayon).
/// - When cancelled, returns `cancelled: true` immediately WITHOUT updating `last_scanned_at` or committing partial data.
/// - Routes all `media_fts` mutations through `db::fts_store` and skips deletion for brand-new media rows.
pub fn scan_folder_shallow_cancellable<F>(
    state: &AppState,
    folder_id: i64,
    force_refresh: bool,
    num_threads: usize,
    cancel_check: F,
) -> Result<CancellableScanOutcome, String>
where
    F: Fn() -> bool + Sync,
{
    scan_folder_shallow_inner(state, folder_id, force_refresh, num_threads, true, cancel_check)
}

fn scan_folder_shallow_inner<F>(
    state: &AppState,
    folder_id: i64,
    force_refresh: bool,
    num_threads: usize,
    include_full_child_dtos: bool,
    cancel_check: F,
) -> Result<CancellableScanOutcome, String>
where
    F: Fn() -> bool + Sync,
{
    if cancel_check() {
        return Ok(CancellableScanOutcome {
            children: Vec::new(),
            child_ids: Vec::new(),
            updated_count: 0,
            cancelled: true,
        });
    }

    let folder = {
        let conn = state.open_read_conn()?;
        queries::get_folder(&conn, folder_id)?
            .ok_or_else(|| "ERR_FOLDER_NOT_FOUND: 找不到指定的資料夾".to_string())?
    };

    if !force_refresh && folder.last_scanned_at.is_some() {
        let conn = state.open_read_conn()?;
        return if include_full_child_dtos {
            let children = queries::list_child_folders(&conn, folder_id)?;
            let child_ids = children.iter().map(|c| c.id).collect();
            Ok(CancellableScanOutcome {
                children,
                child_ids,
                updated_count: 0,
                cancelled: false,
            })
        } else {
            let child_ids = queries::list_child_folder_ids(&conn, folder_id)?;
            Ok(CancellableScanOutcome {
                children: Vec::new(),
                child_ids,
                updated_count: 0,
                cancelled: false,
            })
        };
    }

    let dir_path = PathBuf::from(&folder.full_path);
    let current_dir_mtime = read_dir_mtime_secs(&dir_path);

    // Preload known child folders `(has_subfolders, is_scanned)` to avoid redundant SMB read_dir pre-probes.
    let existing_child_has_sub: HashMap<String, (bool, bool)> = {
        let conn = state.open_read_conn()?;
        let mut stmt = conn
            .prepare("SELECT full_path, has_subfolders, last_scanned_at IS NOT NULL FROM folders WHERE parent_id = ?1")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![folder_id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    (r.get::<_, i64>(1)? != 0, r.get::<_, i64>(2)? != 0),
                ))
            })
            .map_err(|e| e.to_string())?;
        rows.filter_map(|r| r.ok()).collect()
    };

    let read_dir = std::fs::read_dir(&dir_path)
        .map_err(|e| format!("無法讀取資料夾 {}：{}", dir_path.display(), e))?;

    let mut discovered_dirs: Vec<(String, String, bool)> = Vec::new();
    let mut discovered_files: Vec<DiscoveredFile> = Vec::new();

    for entry in read_dir.flatten() {
        if cancel_check() {
            return Ok(CancellableScanOutcome {
                children: Vec::new(),
                child_ids: Vec::new(),
                updated_count: 0,
                cancelled: true,
            });
        }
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
            let has_sub = match existing_child_has_sub.get(&path_str) {
                // Already scanned in DB -> reuse stored flag (0 extra SMB read_dir)
                Some(&(known_has_sub, true)) => known_has_sub,
                // Background BFS will visit this child folder itself -> skip pre-probe (cuts 50% NAS read_dir!)
                Some(&(known_has_sub, false)) if !include_full_child_dtos => known_has_sub,
                None if !include_full_child_dtos => false,
                // Foreground interactive expand of unscanned subfolder -> probe once so expand arrow shows immediately
                _ => directory_has_subfolders(&path),
            };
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

    if cancel_check() {
        return Ok(CancellableScanOutcome {
            children: Vec::new(),
            child_ids: Vec::new(),
            updated_count: 0,
            cancelled: true,
        });
    }

    // Fetch existing media rows in this folder so we skip unchanged files!
    let existing_media: HashMap<String, (i64, i64, i64)> = {
        let conn = state.open_read_conn()?;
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

    // Extract dimensions + EXIF respecting the unified per-root NAS/disk I/O budget.
    // Remote NAS folders use at most `IO_REMOTE_ROOT_LIMIT` (2) permits via `io_budget`.
    fn extract_meta<'a>(
        state: &AppState,
        f: &'a DiscoveredFile,
    ) -> (&'a DiscoveredFile, Option<i64>, Option<i64>, String, Option<String>, Option<String>) {
        let meta = if f.class.is_readable_image {
            let _permit = state
                .io_budget
                .acquire_blocking(&f.full_path_str, crate::state::IO_PRIO_INDEX);
            read_image_meta(&f.full_path)
        } else {
            Default::default()
        };
        let taken_at = meta.taken_at.unwrap_or_else(|| mtime_to_iso(f.mtime));
        (f, meta.width, meta.height, taken_at, meta.camera_model, meta.exif_json)
    }

    let is_remote = state.io_budget.is_remote_path(&folder.full_path);
    let effective_threads = if is_remote {
        num_threads.min(crate::state::IO_REMOTE_ROOT_LIMIT)
    } else {
        num_threads
    };

    let indexed_payloads: Vec<_> = if effective_threads <= 1 {
        let mut out = Vec::with_capacity(files_to_index.len());
        for f in &files_to_index {
            if cancel_check() {
                return Ok(CancellableScanOutcome {
                    children: Vec::new(),
                    child_ids: Vec::new(),
                    updated_count: 0,
                    cancelled: true,
                });
            }
            out.push(extract_meta(state, f));
        }
        out
    } else {
        let was_cancelled = std::sync::atomic::AtomicBool::new(false);
        let out: Vec<_> = scan_rayon_pool().install(|| {
            files_to_index
                .par_iter()
                .filter_map(|f| {
                    if was_cancelled.load(Ordering::Relaxed) || cancel_check() {
                        was_cancelled.store(true, Ordering::Relaxed);
                        return None;
                    }
                    Some(extract_meta(state, f))
                })
                .collect()
        });
        if was_cancelled.load(Ordering::Relaxed) || cancel_check() {
            return Ok(CancellableScanOutcome {
                children: Vec::new(),
                child_ids: Vec::new(),
                updated_count: 0,
                cancelled: true,
            });
        }
        out
    };

    if cancel_check() {
        return Ok(CancellableScanOutcome {
            children: Vec::new(),
            child_ids: Vec::new(),
            updated_count: 0,
            cancelled: true,
        });
    }

    let seen_dir_paths: HashSet<String> = discovered_dirs.iter().map(|d| d.1.clone()).collect();
    let seen_file_paths: HashSet<String> =
        discovered_files.iter().map(|f| f.full_path_str.clone()).collect();

    let updated_count = indexed_payloads.len();
    let now = queries::now_iso();

    let mut orphan_thumbs: Vec<String> = Vec::new();
    let (children, child_ids) = state.with_write_conn(|conn| {
        let tx = conn.transaction().map_err(|e| e.to_string())?;

        // Upsert child folders
        for (name, path_str, has_sub) in &discovered_dirs {
            tx.execute(
                "INSERT INTO folders (root_id, parent_id, name, full_path, has_subfolders)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(full_path) DO UPDATE SET
                    name = excluded.name,
                    has_subfolders = excluded.has_subfolders
                 WHERE folders.name != excluded.name
                    OR folders.has_subfolders != excluded.has_subfolders",
                params![folder.root_id, folder_id, name, path_str, if *has_sub { 1 } else { 0 }],
            )
            .map_err(|e| e.to_string())?;
        }

        let mut deleted_any_dirs = false;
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
                    deleted_any_dirs = true;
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
                    crate::db::fts_store::delete_fts_for_folder_subtree(&tx, cid)?;
                    tx.execute("DELETE FROM folders WHERE id = ?1", params![cid])
                        .map_err(|e| e.to_string())?;
                }
            }
        }

        // Upsert new / changed media items and batch FTS5 sync via single gateway:
        // brand-new media rows skip deletion; modified/deleted rows share chunked IN (...) deletes.
        let mut fts_delete_ids: Vec<i64> = Vec::new();
        let mut fts_inserts: Vec<(i64, &str, &str)> = Vec::with_capacity(indexed_payloads.len());

        for (f, width, height, taken_at, camera_model, exif_json) in &indexed_payloads {
            let is_existing = existing_media.contains_key(&f.full_path_str);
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

            if is_existing {
                fts_delete_ids.push(media_id);
            }
            fts_inserts.push((
                media_id,
                f.filename.as_str(),
                camera_model.as_deref().unwrap_or(""),
            ));
        }

        // Remove stale files deleted from disk
        let mut stale_media_ids: Vec<i64> = Vec::new();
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
                    fts_delete_ids.push(*mid);
                    stale_media_ids.push(*mid);
                }
            }
        }

        // Single chunked DELETE pass for modified + deleted media rows
        crate::db::fts_store::delete_fts_by_media_ids(&tx, &fts_delete_ids)?;

        for mid in stale_media_ids {
            tx.execute("DELETE FROM media_items WHERE id = ?1", params![mid])
                .map_err(|e| e.to_string())?;
        }

        for (media_id, filename, camera_model) in fts_inserts {
            crate::db::fts_store::insert_fts_row(&tx, media_id, filename, &folder.full_path, camera_model, "", "")?;
        }

        // Update folder scan timestamp, subfolder hint, and directory mtime (for Stage 4B quick incremental sync)
        tx.execute(
            "UPDATE folders SET last_scanned_at = ?2, has_subfolders = ?3, dir_mtime = ?4 WHERE id = ?1",
            params![
                folder_id,
                now,
                if !discovered_dirs.is_empty() { 1 } else { 0 },
                current_dir_mtime
            ],
        )
        .map_err(|e| e.to_string())?;

        tx.commit().map_err(|e| e.to_string())?;

        if deleted_any_dirs {
            state.invalidate_protocol_cache_all();
        } else if !fts_delete_ids.is_empty() {
            for mid in &fts_delete_ids {
                state.invalidate_protocol_cache_media(*mid);
            }
        }

        if include_full_child_dtos {
            let children = queries::list_child_folders(conn, folder_id)?;
            let child_ids = children.iter().map(|c| c.id).collect();
            Ok((children, child_ids))
        } else {
            let child_ids = queries::list_child_folder_ids(conn, folder_id)?;
            Ok((Vec::new(), child_ids))
        }
    })?;

    if !orphan_thumbs.is_empty() {
        crate::ai::pipeline::delete_orphan_face_thumbs(
            &state.current_face_thumbs_dir(),
            &orphan_thumbs,
        );
    }

    Ok(CancellableScanOutcome {
        children,
        child_ids,
        updated_count,
        cancelled: false,
    })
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

    crate::db::fts_store::delete_fts_for_folder_subtree(conn, folder_id)?;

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
        let conn = state.open_read_conn()?;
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

/// Evaluates whether `folder_id` should be scanned in `"quick"` mode using stored `dir_mtime`.
/// Returns `(should_scan, force_refresh)`.
pub(crate) fn decide_quick_folder_action(
    last_scanned_at: Option<&str>,
    stored_dir_mtime: Option<i64>,
    current_dir_mtime: Option<i64>,
    root_has_unscanned: bool,
) -> (bool, bool) {
    if last_scanned_at.is_none() {
        return (true, false);
    }
    match (stored_dir_mtime, current_dir_mtime) {
        (Some(prev), Some(curr)) if prev == curr => (false, false),
        (Some(_), Some(_)) => (true, true),
        // Legacy pre-v5 folder with no recorded dir_mtime: prioritize finishing unscanned folders first
        (None, _) if root_has_unscanned => (false, false),
        (None, _) => (true, true),
        // Cannot read dir mtime cleanly -> skip unless deep mode requested
        (Some(_), None) => (false, false),
    }
}

/// Optional background recursive BFS indexer for a library root.
/// Supports `"quick"` (default NAS-friendly incremental sync using `dir_mtime`) and
/// `"deep"` (full `force_refresh = true` audit ignoring `dir_mtime`).
/// Emits `scan-progress` events without blocking UI navigation.
pub fn spawn_background_index_root(
    app: AppHandle,
    state: std::sync::Arc<AppState>,
    root_id: i64,
    mode: String,
) {
    if state
        .index_running
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return;
    }
    state.index_cancel.store(false, Ordering::SeqCst);
    let is_deep = mode.eq_ignore_ascii_case("deep");

    std::thread::spawn(move || {
        let (start_folder_id, root_has_unscanned) = {
            let Ok(conn) = state.open_read_conn() else {
                state.index_running.store(false, Ordering::SeqCst);
                return;
            };
            let start = conn
                .query_row(
                    "SELECT id FROM folders WHERE root_id = ?1 AND parent_id IS NULL LIMIT 1",
                    params![root_id],
                    |r| r.get::<_, i64>(0),
                )
                .ok();
            let has_unscanned: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM folders WHERE root_id = ?1 AND last_scanned_at IS NULL)",
                    params![root_id],
                    |r| r.get::<_, i64>(0),
                )
                .map(|v| v != 0)
                .unwrap_or(false);
            (start, has_unscanned)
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
        let mut last_progress_emit = std::time::Instant::now();

        while let Some(fid) = queue.pop_front() {
            if state.index_cancel.load(Ordering::SeqCst)
                || state.shutdown_requested.load(Ordering::SeqCst)
            {
                cancelled = true;
                break;
            }

            let folder_info: Option<(String, Option<String>, Option<i64>)> = state
                .open_read_conn()
                .ok()
                .and_then(|conn| {
                    conn.query_row(
                        "SELECT full_path, last_scanned_at, dir_mtime FROM folders WHERE id = ?1",
                        params![fid],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                    )
                    .ok()
                });

            let Some((folder_name, last_scanned_at, stored_dir_mtime)) = folder_info else {
                continue;
            };

            let (should_scan, force_refresh) = if is_deep {
                (true, true)
            } else {
                let curr_mtime = if last_scanned_at.is_some() && stored_dir_mtime.is_some() {
                    read_dir_mtime_secs(Path::new(&folder_name))
                } else {
                    None
                };
                decide_quick_folder_action(
                    last_scanned_at.as_deref(),
                    stored_dir_mtime,
                    curr_mtime,
                    root_has_unscanned,
                )
            };

            if !should_scan {
                if let Ok(conn) = state.open_read_conn() {
                    if let Ok(cids) = queries::list_child_folder_ids(&conn, fid) {
                        for cid in cids {
                            total_known += 1;
                            queue.push_back(cid);
                        }
                    }
                }
                scanned_folders += 1;
            } else if let Ok(outcome) =
                scan_folder_shallow_for_bfs(&state, fid, force_refresh, 4, || {
                    state.index_cancel.load(Ordering::SeqCst)
                        || state.shutdown_requested.load(Ordering::SeqCst)
                })
            {
                if outcome.cancelled {
                    cancelled = true;
                    break;
                }
                scanned_folders += 1;
                indexed_media += outcome.updated_count;
                for cid in outcome.child_ids {
                    total_known += 1;
                    queue.push_back(cid);
                }
            }

            if scanned_folders == 1 || last_progress_emit.elapsed() >= std::time::Duration::from_millis(250) {
                last_progress_emit = std::time::Instant::now();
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

        // Release index_running FIRST so callers/gentle indexer immediately know indexing stopped,
        // then run passive WAL checkpoint.
        state.index_running.store(false, Ordering::SeqCst);
        state.checkpoint_wal_passive();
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
        // Yield immediately if a full manual root index is running
        if state.index_running.load(Ordering::SeqCst)
            || state.shutdown_requested.load(Ordering::SeqCst)
        {
            if state.subtree_gen.load(Ordering::SeqCst) == my_gen {
                let _ = app.emit(
                    "folder-subtree-updated",
                    SubtreeUpdatedEvent {
                        folder_id,
                        scanned_subfolders: 0,
                        media_added: 0,
                        done: true,
                    },
                );
            }
            return;
        }

        let initial_outcome = match scan_folder_shallow_for_bfs(
            &state,
            folder_id,
            force_refresh,
            4,
            || {
                state.subtree_gen.load(Ordering::SeqCst) != my_gen
                    || state.index_running.load(Ordering::SeqCst)
                    || state.shutdown_requested.load(Ordering::SeqCst)
            },
        ) {
            Ok(out) => out,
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
        if initial_outcome.cancelled {
            if state.subtree_gen.load(Ordering::SeqCst) == my_gen {
                let _ = app.emit(
                    "folder-subtree-updated",
                    SubtreeUpdatedEvent {
                        folder_id,
                        scanned_subfolders: 0,
                        media_added: 0,
                        done: true,
                    },
                );
            }
            return;
        }

        let mut queue: VecDeque<i64> = initial_outcome.child_ids.into_iter().collect();
        let mut scanned = 0usize;
        let mut total_added = 0usize;

        while let Some(child_id) = queue.pop_front() {
            if state.subtree_gen.load(Ordering::SeqCst) != my_gen
                || state.index_running.load(Ordering::SeqCst)
                || state.shutdown_requested.load(Ordering::SeqCst)
                || scanned >= cap
            {
                break;
            }

            let was_unscanned = state
                .open_read_conn()
                .ok()
                .and_then(|conn| queries::get_folder(&conn, child_id).ok().flatten())
                .map(|f| f.last_scanned_at.is_none())
                .unwrap_or(false);

            if let Ok(outcome) = scan_folder_shallow_for_bfs(
                &state,
                child_id,
                force_refresh,
                4,
                || {
                    state.subtree_gen.load(Ordering::SeqCst) != my_gen
                        || state.index_running.load(Ordering::SeqCst)
                        || state.shutdown_requested.load(Ordering::SeqCst)
                },
            ) {
                if outcome.cancelled {
                    break;
                }
                if force_refresh || was_unscanned {
                    scanned += 1;
                }
                total_added += outcome.updated_count;
                for gc_id in outcome.child_ids {
                    queue.push_back(gc_id);
                }

                if outcome.updated_count > 0 || ((force_refresh || was_unscanned) && scanned % 3 == 0) {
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
        while state.gentle_index_enabled.load(Ordering::SeqCst)
            && !state.shutdown_requested.load(Ordering::SeqCst)
        {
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
                    if !state.gentle_index_enabled.load(Ordering::SeqCst)
                        || state.shutdown_requested.load(Ordering::SeqCst)
                    {
                        break;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(200));
                }
                continue;
            };

            was_active = true;
            let scan_res = scan_folder_shallow_for_bfs(&state, fid, false, 1, || {
                !state.gentle_index_enabled.load(Ordering::SeqCst)
                    || state.index_running.load(Ordering::SeqCst)
                    || state.shutdown_requested.load(Ordering::SeqCst)
            });

            let (media_added, was_cancelled) = match scan_res {
                Ok(out) => (out.updated_count, out.cancelled),
                Err(_) => (0, false),
            };

            // If cancelled mid-folder, do NOT stamp last_scanned_at so it resumes properly next time.
            if was_cancelled {
                continue;
            }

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

    #[test]
    fn batch_fts_sync_new_modified_deleted_and_cancellable_preserves_null_timestamp() {
        let nanos = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let temp_base = std::env::temp_dir().join(format!(
            "bicasa_fts_batch_cancel_{}_{}",
            std::process::id(),
            nanos
        ));
        let lib_dir = temp_base.join("library");
        std::fs::create_dir_all(&lib_dir).unwrap();
        let img1 = lib_dir.join("one.jpg");
        let img2 = lib_dir.join("two.png");
        image::RgbImage::from_pixel(32, 24, image::Rgb([10, 20, 30])).save(&img1).unwrap();
        image::RgbImage::from_pixel(32, 24, image::Rgb([40, 50, 60])).save(&img2).unwrap();

        let state = AppState::for_test(&temp_base).unwrap();
        let root = {
            let conn = state.db.lock().unwrap();
            queries::insert_library_root(&conn, &lib_dir.to_string_lossy()).unwrap()
        };
        let root_fid = root.root_folder_id.unwrap();

        // 1. Cancelling mid-scan aborts cleanly and keeps last_scanned_at NULL
        let cancelled_out = scan_folder_shallow_cancellable(&state, root_fid, false, 1, || true).unwrap();
        assert!(cancelled_out.cancelled);
        assert_eq!(cancelled_out.updated_count, 0);
        {
            let conn = state.db.lock().unwrap();
            let f = queries::get_folder(&conn, root_fid).unwrap().unwrap();
            assert!(f.last_scanned_at.is_none());
            let cnt: i64 = conn.query_row("SELECT COUNT(*) FROM media_items", [], |r| r.get(0)).unwrap();
            assert_eq!(cnt, 0);
        }

        // 2. Normal scan inserts brand-new files into media_items & media_fts (no DELETE needed)
        let out1 = scan_folder_shallow_cancellable(&state, root_fid, false, 4, || false).unwrap();
        assert!(!out1.cancelled);
        assert_eq!(out1.updated_count, 2);
        {
            let conn = state.db.lock().unwrap();
            let fts_cnt: i64 = conn.query_row("SELECT COUNT(*) FROM media_fts", [], |r| r.get(0)).unwrap();
            assert_eq!(fts_cnt, 2);
        }

        // 3. Modify img1 size so force_refresh re-indexes it, delete img2 -> batch DELETE + INSERT leaves 1 clean FTS row
        image::RgbImage::from_pixel(64, 48, image::Rgb([200, 100, 50])).save(&img1).unwrap();
        std::fs::remove_file(&img2).unwrap();
        let out2 = scan_folder_shallow_cancellable(&state, root_fid, true, 4, || false).unwrap();
        assert!(!out2.cancelled);
        assert_eq!(out2.updated_count, 1);
        {
            let conn = state.db.lock().unwrap();
            let media_cnt: i64 = conn.query_row("SELECT COUNT(*) FROM media_items", [], |r| r.get(0)).unwrap();
            let fts_cnt: i64 = conn.query_row("SELECT COUNT(*) FROM media_fts", [], |r| r.get(0)).unwrap();
            assert_eq!((media_cnt, fts_cnt), (1, 1));
        }

        drop(state);
        let _ = std::fs::remove_dir_all(&temp_base);
    }

    #[test]
    fn quick_mode_dir_mtime_decision_and_persistence() {
        // Unscanned -> always scan (non-force)
        assert_eq!(decide_quick_folder_action(None, None, None, true), (true, false));
        assert_eq!(decide_quick_folder_action(None, Some(100), Some(100), false), (true, false));

        // Scanned with matching dir_mtime -> skip read_dir completely
        assert_eq!(
            decide_quick_folder_action(Some("2026-01-01"), Some(1000), Some(1000), false),
            (false, false)
        );
        // Scanned with changed dir_mtime -> force_refresh to sync add/modify/delete
        assert_eq!(
            decide_quick_folder_action(Some("2026-01-01"), Some(1000), Some(1001), false),
            (true, true)
        );
        // Legacy pre-v5 (dir_mtime = None): prioritize unscanned folders if root still has any
        assert_eq!(
            decide_quick_folder_action(Some("2026-01-01"), None, Some(1000), true),
            (false, false)
        );
        // Legacy pre-v5 once all folders are scanned -> run once to record dir_mtime
        assert_eq!(
            decide_quick_folder_action(Some("2026-01-01"), None, Some(1000), false),
            (true, true)
        );

        // Verify scan persists non-null dir_mtime into SQLite folders table
        let nanos = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let temp_base = std::env::temp_dir().join(format!(
            "bicasa_dir_mtime_test_{}_{}",
            std::process::id(),
            nanos
        ));
        let lib_dir = temp_base.join("library");
        std::fs::create_dir_all(&lib_dir).unwrap();
        let state = AppState::for_test(&temp_base).unwrap();
        let root = {
            let conn = state.db.lock().unwrap();
            queries::insert_library_root(&conn, &lib_dir.to_string_lossy()).unwrap()
        };
        let root_fid = root.root_folder_id.unwrap();
        let out = scan_folder_shallow_for_bfs(&state, root_fid, false, 1, || false).unwrap();
        assert!(!out.cancelled);
        let stored_mtime: Option<i64> = {
            let conn = state.open_read_conn().unwrap();
            conn.query_row(
                "SELECT dir_mtime FROM folders WHERE id = ?1",
                params![root_fid],
                |r| r.get(0),
            )
            .unwrap()
        };
        assert!(stored_mtime.is_some(), "scan must record folders.dir_mtime");
        assert_eq!(stored_mtime, read_dir_mtime_secs(&lib_dir));

        drop(state);
        let _ = std::fs::remove_dir_all(&temp_base);
    }
}
