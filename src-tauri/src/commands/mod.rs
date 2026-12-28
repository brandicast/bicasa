use std::borrow::Cow;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::Arc;

use arboard::{Clipboard, ImageData};
use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::ai::{cluster, models, pipeline, runtime, worker};
use crate::db::queries::{
    self, FaceScanCountsDto, FolderAncestorDto, FolderCountDto, FolderDto, LibraryRootDto,
    LibraryStatsDto, MediaFaceDto, MediaItemDto, PersonDto, PersonFaceThumbDto,
    PersonMediaQueryResult,
};
use crate::media::{export, scanner, thumbs};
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
    let orphan_thumbs = {
        let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
        queries::remove_library_root(&conn, root_id)?
    };
    if !orphan_thumbs.is_empty() {
        pipeline::delete_orphan_face_thumbs(&state.current_face_thumbs_dir(), &orphan_thumbs);
    }
    Ok(())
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
    let default = state.default_storage_dir.join("cache");
    let (file_count, total_bytes) = thumbs::compute_cache_stats(&current);
    let limit_gb = {
        let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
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
    if thumbs::paths_refer_to_same_file(src, dst) {
        return Err("目標路徑不能與原始檔案相同，請選擇其他檔名或位置".to_string());
    }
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
    let active = state.current_active_model_profile();
    let models_dir = state.current_models_dir();
    Ok(plugins::load_plugin_manifests(
        &conn,
        Some(&models_dir),
        &active,
    ))
}

#[tauri::command]
pub fn toggle_plugin(
    plugin_id: String,
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<PluginManifestDto>, String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    let next = !plugins::is_plugin_enabled(&conn, &plugin_id);
    plugins::set_plugin_enabled(&conn, &plugin_id, next)?;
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
    let norm_mode = runtime::normalize_hardware_mode(&hardware_mode).to_string();
    let threads = cpu_thread_limit.clamp(1, 8);
    {
        let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
        queries::set_setting(&conn, "ai_hardware_mode", &norm_mode)?;
        queries::set_setting(&conn, "ai_cpu_threads", &threads.to_string())?;
        queries::set_setting(
            &conn,
            "ai_pause_on_browse",
            if pause_on_browse { "1" } else { "0" },
        )?;
    }
    if let Ok(mut guard) = state.ai_hardware_mode.write() {
        *guard = norm_mode.clone();
    }
    state.ai_cpu_threads.store(threads, Ordering::SeqCst);
    state.ai_pause_on_browse.store(pause_on_browse, Ordering::SeqCst);
    if let Ok(mut cached) = state.cached_ai_status.lock() {
        *cached = None;
    }

    let status = tokio::task::spawn_blocking(move || {
        runtime::probe_runtime(&norm_mode, threads, pause_on_browse)
    })
    .await
    .map_err(|e| format!("AI 硬體探針執行失敗：{}", e))?;
    if let Ok(mut cached) = state.cached_ai_status.lock() {
        *cached = Some(status.clone());
    }
    Ok(status)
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
        models::remove_model_profile(&st, &profile_id, clear_face_data)
    })
    .await
    .map_err(|e| e.to_string())??;
    let active = state.current_active_model_profile();
    Ok(models::list_model_profiles(&state.current_models_dir(), &active))
}

#[tauri::command]
pub fn has_other_model_face_data(
    target_profile_id: String,
    state: State<'_, Arc<AppState>>,
) -> Result<bool, String> {
    let conn = state.open_read_conn()?;
    queries::has_faces_from_other_model(&conn, &target_profile_id)
}

#[tauri::command]
pub async fn switch_ai_model(
    target_profile_id: String,
    confirm_clear_data: bool,
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<models::AiModelProfileDto>, String> {
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        models::switch_active_model_profile(&st, &target_profile_id, confirm_clear_data)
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
    if mode == "errors_only" {
        let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
        return queries::reset_error_face_scans(&conn);
    }
    let st = state.inner().clone();
    tokio::task::spawn_blocking(move || -> Result<u64, String> {
        st.stop_and_wait_face_scan(std::time::Duration::from_millis(1500));
        {
            let conn = st.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
            queries::clear_all_face_data_tx(&conn, None)?;
        }
        let freed = pipeline::clear_face_thumbs_dir(&st.current_face_thumbs_dir());
        Ok(freed)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn get_face_scan_status(state: State<'_, Arc<AppState>>) -> Result<FaceScanCountsDto, String> {
    let conn = state.open_read_conn()?;
    queries::get_face_scan_counts(&conn)
}

#[tauri::command]
pub fn get_media_faces(
    media_id: i64,
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<MediaFaceDto>, String> {
    let conn = state.open_read_conn()?;
    queries::list_media_faces(&conn, media_id)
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
        let conn = st.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
        cluster::cluster_unassigned_faces(&conn, &strictness)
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
            cluster::recluster_faces(&conn, &next_strictness)?
        };
        st.set_cluster_strictness_mem(&stats.strictness);
        Ok(stats)
    })
    .await
    .map_err(|e| format!("重新分群失敗：{}", e))?
}

#[tauri::command]
pub fn list_persons(
    include_hidden: bool,
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<PersonDto>, String> {
    let conn = state.open_read_conn()?;
    queries::list_persons(&conn, include_hidden)
}

#[tauri::command]
pub fn search_persons(
    query: String,
    limit: Option<u32>,
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<PersonDto>, String> {
    let conn = state.open_read_conn()?;
    queries::search_persons(&conn, &query, limit.unwrap_or(20))
}

#[tauri::command]
pub fn list_person_faces(
    person_id: i64,
    limit: Option<u32>,
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<PersonFaceThumbDto>, String> {
    let conn = state.open_read_conn()?;
    queries::list_person_faces(&conn, person_id, limit.unwrap_or(80))
}

#[tauri::command]
pub fn rename_person(
    person_id: i64,
    name: String,
    state: State<'_, Arc<AppState>>,
) -> Result<PersonDto, String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    queries::rename_person(&conn, person_id, &name)
}

#[tauri::command]
pub fn merge_persons(
    source_id: i64,
    target_id: i64,
    state: State<'_, Arc<AppState>>,
) -> Result<PersonDto, String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    queries::merge_persons(&conn, source_id, target_id)
}

#[tauri::command]
pub fn toggle_hide_person(
    person_id: i64,
    is_hidden: bool,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    queries::toggle_hide_person(&conn, person_id, is_hidden)
}

#[tauri::command]
pub fn set_person_cover_face(
    person_id: i64,
    face_id: i64,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    queries::set_person_cover_face(&conn, person_id, face_id)
}

#[tauri::command]
pub fn assign_face_to_person(
    face_id: i64,
    target_person_id: Option<i64>,
    new_name: Option<String>,
    state: State<'_, Arc<AppState>>,
) -> Result<i64, String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    queries::assign_face_to_person(&conn, face_id, target_person_id, new_name.as_deref())
}

#[tauri::command]
pub fn unassign_face(
    face_id: i64,
    state: State<'_, Arc<AppState>>,
) -> Result<i64, String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    queries::unassign_face(&conn, face_id)
}

#[tauri::command]
pub fn ignore_face(
    face_id: i64,
    ignored: bool,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|_| "DB lock poisoned".to_string())?;
    queries::ignore_face(&conn, face_id, ignored)
}

#[tauri::command]
pub fn query_media_by_persons(
    person_ids: Vec<i64>,
    mode: String,
    sort_by: Option<String>,
    limit: Option<u32>,
    offset: Option<u32>,
    state: State<'_, Arc<AppState>>,
) -> Result<PersonMediaQueryResult, String> {
    let conn = state.open_read_conn()?;
    queries::query_media_by_persons(
        &conn,
        &person_ids,
        &mode,
        sort_by.as_deref().unwrap_or("date-desc"),
        limit.unwrap_or(5000),
        offset.unwrap_or(0),
    )
}

#[tauri::command]
pub fn count_media_by_persons(
    person_ids: Vec<i64>,
    mode: String,
    state: State<'_, Arc<AppState>>,
) -> Result<u64, String> {
    let conn = state.open_read_conn()?;
    queries::count_media_by_persons(&conn, &person_ids, &mode)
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
    state: State<'_, Arc<AppState>>,
) -> Result<export::BatchExportPreviewDto, String> {
    export::preview_batch_export(&state, &media_ids, target_dir.as_deref())
}

#[tauri::command]
pub fn start_batch_export(
    media_ids: Vec<i64>,
    target_dir: String,
    apply_crop_recipes: bool,
    conflict_mode: String,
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
    )
}

#[tauri::command]
pub fn cancel_batch_export(state: State<'_, Arc<AppState>>) {
    state.batch_export_cancel.store(true, Ordering::SeqCst);
}

#[tauri::command]
pub fn open_export_folder(
    path: String,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    let lib_roots: Vec<String> = {
        let conn = state.open_read_conn()?;
        queries::list_library_roots(&conn)?
            .into_iter()
            .map(|r| r.path)
            .collect()
    };
    let internals = export::forbidden_internal_dirs(&state);
    let safe_dir = export::validate_export_target_dir(Path::new(&path), &lib_roots, &internals)?;
    if !safe_dir.is_dir() {
        return Err("目標資料夾不存在".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        use std::ffi::OsStr;
        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

        let op_w = to_wide_null(OsStr::new("explore"));
        let dir_w = to_wide_null(safe_dir.as_os_str());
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
            return Err(format!("無法開啟目標資料夾（錯誤碼 {}）", ret as usize));
        }
        return Ok(());
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = safe_dir;
        Ok(())
    }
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
pub fn open_with_external_app(
    path: String,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    let safe_path = {
        let conn = state.open_read_conn()?;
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
}

#[tauri::command]
pub fn reveal_in_explorer(
    path: String,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    let safe_path = {
        let conn = state.open_read_conn()?;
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
pub fn export_locale_template(
    dest_path: String,
    content_json: String,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    let library_roots: Vec<String> = {
        let conn = state.open_read_conn()?;
        queries::list_library_roots(&conn)?
            .into_iter()
            .map(|r| r.path)
            .collect()
    };
    let forbidden_dirs = vec![
        state.default_storage_dir.clone(),
        state.locales_dir.clone(),
        state.current_storage_dir(),
        state.current_cache_dir(),
        state.current_face_thumbs_dir(),
        state.current_models_dir(),
        state.current_semantic_dir(),
    ];
    crate::i18n::export_locale_template_to_path_checked(
        Path::new(&dest_path),
        &content_json,
        &library_roots,
        &forbidden_dirs,
    )
}

#[tauri::command]
pub fn get_third_party_notices(app: AppHandle) -> Result<String, String> {
    let mut candidates = Vec::new();
    if let Ok(res_dir) = app.path().resource_dir() {
        candidates.push(res_dir.join("THIRD_PARTY_NOTICES.md"));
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
}
