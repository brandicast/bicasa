use std::borrow::Cow;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::Arc;

use arboard::{Clipboard, ImageData};
use serde::Serialize;
use tauri::{AppHandle, State};

use crate::db::queries::{
    self, FolderAncestorDto, FolderCountDto, FolderDto, LibraryRootDto, LibraryStatsDto,
    MediaItemDto,
};
use crate::media::{scanner, thumbs};
use crate::plugins::{self, crop, PluginManifestDto};
use crate::state::{ensure_cache_subdirs, AppState};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeInfo {
    app_version: &'static str,
    platform: &'static str,
    mode: &'static str,
    db_path: String,
    cache_dir: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RefreshFolderResult {
    pub children: Vec<FolderDto>,
    pub updated_count: usize,
}

#[tauri::command]
pub fn get_runtime_info(state: State<'_, Arc<AppState>>) -> RuntimeInfo {
    RuntimeInfo {
        app_version: env!("CARGO_PKG_VERSION"),
        platform: std::env::consts::OS,
        mode: "phase-2-plugins-core",
        db_path: state.db_path.to_string_lossy().to_string(),
        cache_dir: state.current_cache_dir().to_string_lossy().to_string(),
    }
}

#[tauri::command]
pub fn get_library_roots(state: State<'_, Arc<AppState>>) -> Result<Vec<LibraryRootDto>, String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    queries::list_library_roots(&conn)
}

#[tauri::command]
pub fn add_library_root(
    path: String,
    state: State<'_, Arc<AppState>>,
) -> Result<LibraryRootDto, String> {
    let root = {
        let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
        queries::insert_library_root(&conn, &path)?
    };
    if let Some(rfid) = root.root_folder_id {
        let _ = scanner::scan_folder_shallow(&state, rfid, false);
    }
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    queries::list_library_roots(&conn)?
        .into_iter()
        .find(|r| r.id == root.id)
        .ok_or_else(|| "Root not found".to_string())
}

#[tauri::command]
pub fn remove_library_root(root_id: i64, state: State<'_, Arc<AppState>>) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    queries::remove_library_root(&conn, root_id)
}

#[tauri::command]
pub fn get_folder_children(
    folder_id: Option<i64>,
    force_refresh: Option<bool>,
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<FolderDto>, String> {
    let force = force_refresh.unwrap_or(false);
    match folder_id {
        None => {
            let roots = {
                let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
                queries::list_root_folders(&conn)?
            };
            // Lazily scan first level of each root folder if never scanned yet
            for r in &roots {
                if force || r.last_scanned_at.is_none() {
                    let _ = scanner::scan_folder_shallow(&state, r.id, force);
                }
            }
            let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
            queries::list_root_folders(&conn)
        }
        Some(fid) => {
            let (children, _) = scanner::scan_folder_shallow(&state, fid, force)?;
            Ok(children)
        }
    }
}

#[tauri::command]
pub fn get_folder_ancestors(
    folder_id: i64,
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<FolderAncestorDto>, String> {
    let conn = state.open_read_conn()?;
    queries::get_folder_ancestors(&conn, folder_id)
}

#[tauri::command]
pub fn refresh_folder(
    folder_id: i64,
    state: State<'_, Arc<AppState>>,
) -> Result<RefreshFolderResult, String> {
    let (children, updated_count) = scanner::scan_folder_shallow(&state, folder_id, true)?;
    Ok(RefreshFolderResult {
        children,
        updated_count,
    })
}

#[tauri::command]
pub fn get_media_list(
    scope: String,
    folder_id: Option<i64>,
    include_subfolders: Option<bool>,
    sort_by: Option<String>,
    limit: Option<i64>,
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<MediaItemDto>, String> {
    let conn = state.open_read_conn()?;
    queries::list_media(
        &conn,
        &scope,
        folder_id,
        include_subfolders.unwrap_or(false),
        sort_by.as_deref().unwrap_or("date-desc"),
        limit.unwrap_or(5000).clamp(1, 20000),
    )
}

#[tauri::command]
pub fn start_index_root(
    root_id: i64,
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    scanner::spawn_background_index_root(app, state.inner().clone(), root_id);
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
    } else {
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
pub fn save_edit_recipe(
    media_id: i64,
    steps_json: String,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    queries::save_edit_recipe(&conn, media_id, &steps_json)
}

#[tauri::command]
pub fn reset_edit_recipe(media_id: i64, state: State<'_, Arc<AppState>>) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    queries::reset_edit_recipe(&conn, media_id)
}

#[tauri::command]
pub fn search_media(
    query: String,
    limit: Option<i64>,
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<MediaItemDto>, String> {
    let conn = state.open_read_conn()?;
    queries::search_media_fts(&conn, &query, limit.unwrap_or(40).clamp(1, 200))
}

#[tauri::command]
pub fn get_cache_settings(state: State<'_, Arc<AppState>>) -> Result<thumbs::CacheStats, String> {
    let current = state.current_cache_dir();
    let default = state.default_cache_dir.clone();
    let (file_count, total_bytes) = thumbs::compute_cache_stats(&current);
    let limit_gb = {
        let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
        queries::get_setting(&conn, "cache_limit_gb")?
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(8)
    };
    Ok(thumbs::CacheStats {
        cache_dir: current.to_string_lossy().to_string(),
        default_cache_dir: default.to_string_lossy().to_string(),
        is_custom: current != default,
        file_count,
        total_bytes,
        limit_gb,
    })
}

#[tauri::command]
pub async fn set_cache_dir(
    path: Option<String>,
    migrate_existing: Option<bool>,
    state: State<'_, Arc<AppState>>,
) -> Result<thumbs::CacheStats, String> {
    let old_dir = state.current_cache_dir();
    let (target, persist_value) = match path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        None => (state.default_cache_dir.clone(), None),
        Some(raw) => {
            let p = PathBuf::from(raw);
            let normalized = p.to_string_lossy().to_string();
            (p, Some(normalized))
        }
    };

    // Always validate nested/overlapping paths BEFORE creating any subdirectories on disk
    thumbs::validate_cache_dir_transition(&old_dir, &target)?;
    ensure_cache_subdirs(&target)?;

    if migrate_existing.unwrap_or(false) && old_dir != target {
        let from = old_dir.clone();
        let to = target.clone();
        tokio::task::spawn_blocking(move || thumbs::migrate_cache_dir(&from, &to))
            .await
            .map_err(|e| format!("搬移快取工作失敗：{}", e))??;
    }

    {
        let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
        match persist_value {
            None => queries::delete_setting(&conn, "cache_dir")?,
            Some(ref normalized) => queries::set_setting(&conn, "cache_dir", normalized)?,
        }
    }

    if let Ok(mut guard) = state.cache_dir.write() {
        *guard = target;
    }
    get_cache_settings(state)
}

#[tauri::command]
pub fn set_cache_limit_gb(
    limit_gb: u64,
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
) -> Result<thumbs::CacheStats, String> {
    let clamped = limit_gb.clamp(1, 256);
    let prev = state.cache_limit_gb.swap(clamped, Ordering::SeqCst);
    {
        let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
        queries::set_setting(&conn, "cache_limit_gb", &clamped.to_string())?;
    }
    let stats = get_cache_settings(state.clone())?;
    let limit_bytes = clamped.saturating_mul(1024 * 1024 * 1024);
    if clamped < prev || stats.total_bytes > limit_bytes {
        thumbs::spawn_cache_prune(state.inner().clone(), Some(app));
    }
    Ok(stats)
}

#[tauri::command]
pub fn clear_cache(state: State<'_, Arc<AppState>>) -> Result<u64, String> {
    let current = state.current_cache_dir();
    Ok(thumbs::clear_cache_dir(&current))
}

#[tauri::command]
pub fn get_library_stats(state: State<'_, Arc<AppState>>) -> Result<LibraryStatsDto, String> {
    let conn = state.open_read_conn()?;
    queries::get_library_stats(&conn)
}

#[tauri::command]
pub fn save_original_copy(
    media_id: i64,
    dest_path: String,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    let row = {
        let conn = state.open_read_conn()?;
        queries::get_media_protocol_row(&conn, media_id)?
            .ok_or_else(|| "找不到指定的媒體檔案".to_string())?
    };
    let src = Path::new(&row.full_path);
    let dst = Path::new(&dest_path);
    std::fs::copy(src, dst)
        .map_err(|e| format!("另存原檔副本失敗：{}", e))?;
    Ok(())
}

#[tauri::command]
pub async fn copy_image_to_clipboard(
    media_id: i64,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    let row = {
        let conn = state.open_read_conn()?;
        queries::get_media_protocol_row(&conn, media_id)?
            .ok_or_else(|| "找不到指定的影像檔案".to_string())?
    };
    if row.media_type != "image" {
        return Err("僅支援複製靜態影像至剪貼簿".to_string());
    }
    let path = PathBuf::from(&row.full_path);
    let (width, height, rgba) = tokio::task::spawn_blocking(move || {
        thumbs::load_oriented_rgba(&path, 4096)
    })
    .await
    .map_err(|e| e.to_string())??;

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
}

#[tauri::command]
pub fn get_all_folder_counts(
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<FolderCountDto>, String> {
    let conn = state.open_read_conn()?;
    queries::get_all_folder_counts(&conn)
}

#[tauri::command]
pub async fn start_file_drag(
    media_id: i64,
    window: tauri::WebviewWindow,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    let row = {
        let conn = state.open_read_conn()?;
        queries::get_media_protocol_row(&conn, media_id)?
            .ok_or_else(|| "找不到指定的媒體檔案".to_string())?
    };

    let file_path = PathBuf::from(&row.full_path);
    if !file_path.exists() {
        return Err("檔案已不存在或無法存取".to_string());
    }

    let cache_dir = state.current_cache_dir();
    let preview_png = thumbs::build_drag_preview_png(&cache_dir, &row.full_path, row.mtime, row.size);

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
pub fn get_plugins(state: State<'_, Arc<AppState>>) -> Result<Vec<PluginManifestDto>, String> {
    let conn = state.open_read_conn()?;
    Ok(plugins::load_plugin_manifests(&conn))
}

#[tauri::command]
pub fn toggle_plugin(
    plugin_id: String,
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<PluginManifestDto>, String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    let next = !plugins::is_plugin_enabled(&conn, &plugin_id);
    plugins::set_plugin_enabled(&conn, &plugin_id, next)?;
    Ok(plugins::load_plugin_manifests(&conn))
}

#[tauri::command]
pub fn set_plugin_executable(
    plugin_id: String,
    executable_path: Option<String>,
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<PluginManifestDto>, String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    plugins::set_plugin_executable_path(&conn, &plugin_id, executable_path)?;
    Ok(plugins::load_plugin_manifests(&conn))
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
    let (row, raw_custom_exe, heic_custom_exe) = {
        let conn = state.open_read_conn()?;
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

    let output_path = if overwrite_original {
        PathBuf::from(&row.full_path)
    } else {
        PathBuf::from(&dest_path)
    };

    let src_path = PathBuf::from(&row.full_path);
    let ext_lower = row.ext.clone();
    let fmt = if overwrite_original {
        row.ext.trim_start_matches('.').to_lowercase()
    } else {
        format
    };

    let result = tokio::task::spawn_blocking(move || -> Result<crop::ExportResult, String> {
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
        Ok(crop::ExportResult {
            output_path: output_path.to_string_lossy().to_string(),
            width,
            height,
            size_bytes,
        })
    })
    .await
    .map_err(|e| e.to_string())??;

    // If user explicitly overwrote the original file, clear its edit recipe & update size/mtime
    if overwrite_original {
        if let Ok(meta) = std::fs::metadata(&result.output_path) {
            let mtime = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs() as i64)
                .unwrap_or(0);
            if let Ok(conn) = state.db.lock() {
                let _ = queries::reset_edit_recipe(&conn, media_id);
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
            }
        }
    }

    Ok(result)
}

#[tauri::command]
pub fn open_with_external_app(path: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("cmd")
            .creation_flags(0x0800_0000)
            .args(["/C", "start", "", &path])
            .spawn()
            .map_err(|e| format!("無法以外部程式開啟：{}", e))?;
        return Ok(());
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = path;
        Ok(())
    }
}

#[tauri::command]
pub fn reveal_in_explorer(path: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer.exe")
            .arg(format!("/select,{}", path))
            .spawn()
            .map_err(|e| format!("無法開啟檔案總管：{}", e))?;
        return Ok(());
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = path;
        Ok(())
    }
}
