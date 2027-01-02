mod ai;
mod commands;
mod db;
mod i18n;
mod media;
mod plugins;
mod protocol;
mod state;
mod storage;

use std::sync::{Arc, OnceLock};

use state::AppState;
use tauri::Manager;

fn show_startup_error_dialog(err: &str) {
    let message = format!("Bicasa 無法啟動，請確認資料庫與快取目錄權限後重試。\n\n詳細錯誤：{}", err);
    #[cfg(target_os = "windows")]
    {
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};

        let title_w: Vec<u16> = OsStr::new("Bicasa 啟動失敗")
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let text_w: Vec<u16> = OsStr::new(&message)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        unsafe {
            MessageBoxW(
                std::ptr::null_mut(),
                text_w.as_ptr(),
                title_w.as_ptr(),
                MB_OK | MB_ICONERROR,
            );
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        eprintln!("{}", message);
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let shared_state: Arc<OnceLock<Arc<AppState>>> = Arc::new(OnceLock::new());
    let setup_slot = shared_state.clone();
    let close_slot = shared_state.clone();
    let protocol_slot = shared_state.clone();

    let builder = tauri::Builder::default();
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    let builder = {
        #[cfg(debug_assertions)]
        let skip_single_instance = std::env::var("BICASA_DATA_DIR")
            .ok()
            .map(|v| !v.trim().is_empty())
            .unwrap_or(false);
        #[cfg(not(debug_assertions))]
        let skip_single_instance = false;

        if skip_single_instance {
            builder
        } else {
            builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.unminimize();
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }))
        }
    };

    builder
        .plugin(tauri_plugin_dialog::init())
        .setup(move |app| {
            let app_state = match AppState::initialize() {
                Ok(state) => Arc::new(state),
                Err(err) => {
                    show_startup_error_dialog(&err);
                    std::process::exit(1);
                }
            };
            let _ = setup_slot.set(app_state.clone());
            app.manage(app_state.clone());

            if app_state
                .gentle_index_enabled
                .load(std::sync::atomic::Ordering::SeqCst)
            {
                media::scanner::spawn_gentle_background_indexer(
                    app.handle().clone(),
                    app_state.clone(),
                );
            }
            // Delayed startup cache LRU check (10s after launch, non-blocking)
            let prune_state = app_state;
            let prune_app = app.handle().clone();
            std::thread::spawn(move || {
                for _ in 0..50 {
                    if prune_state
                        .shutdown_requested
                        .load(std::sync::atomic::Ordering::SeqCst)
                    {
                        return;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(200));
                }
                plugins::external::cleanup_orphan_temp_files(&prune_state.current_cache_dir());
                prune_state.checkpoint_wal_passive();
                media::thumbs::spawn_cache_prune(prune_state, Some(prune_app));
            });
            Ok(())
        })
        .on_window_event(move |_window, event| {
            if matches!(
                event,
                tauri::WindowEvent::CloseRequested { .. } | tauri::WindowEvent::Destroyed
            ) {
                if let Some(close_state) = close_slot.get() {
                    close_state
                        .shutdown_requested
                        .store(true, std::sync::atomic::Ordering::SeqCst);
                    close_state
                        .gentle_index_enabled
                        .store(false, std::sync::atomic::Ordering::SeqCst);
                    close_state
                        .index_cancel
                        .store(true, std::sync::atomic::Ordering::SeqCst);
                    close_state
                        .model_download_cancel
                        .store(true, std::sync::atomic::Ordering::SeqCst);
                    close_state.cancel_all_video_transcodes();
                    close_state.stop_and_wait_face_scan(std::time::Duration::from_millis(1500));
                    close_state.stop_and_wait_batch_export(std::time::Duration::from_millis(1500));
                    close_state.wait_for_transcodes_to_finish(std::time::Duration::from_millis(1500));
                    close_state.drain_read_pool();
                    close_state.checkpoint_wal_truncate();
                }
            }
        })
        .register_asynchronous_uri_scheme_protocol("bicasa", move |ctx, req, responder| {
            let Some(state) = protocol_slot.get().cloned() else {
                let resp = http::Response::builder()
                    .status(http::StatusCode::SERVICE_UNAVAILABLE)
                    .header(http::header::CONTENT_TYPE, "text/plain; charset=utf-8")
                    .body(b"Bicasa is initializing".to_vec())
                    .unwrap();
                responder.respond(resp);
                return;
            };
            protocol::handle_bicasa_request(ctx, req, responder, state);
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_runtime_info,
            commands::get_library_roots,
            commands::get_library_stats,
            commands::add_library_root,
            commands::remove_library_root,
            commands::check_library_roots_availability,
            commands::relocate_library_root,
            commands::relocate_folder,
            commands::open_folder_in_explorer,
            commands::batch_remove_media_from_person,
            commands::backup_database_to_path,
            commands::get_folder_children,
            commands::get_folder_ancestors,
            commands::get_all_folder_counts,
            commands::refresh_folder,
            commands::get_media_list,
            commands::start_index_root,
            commands::cancel_index_root,
            commands::scan_folder_subtree,
            commands::cancel_folder_subtree_scan,
            commands::get_gentle_bg_index,
            commands::set_gentle_bg_index,
            commands::cancel_video_transcodes,
            commands::toggle_favorite,
            commands::batch_set_favorite,
            commands::save_edit_recipe,
            commands::reset_edit_recipe,
            commands::search_media,
            commands::get_cache_settings,
            commands::set_storage_dir,
            commands::set_cache_limit_gb,
            commands::clear_cache,
            commands::save_original_copy,
            commands::copy_image_to_clipboard,
            commands::start_file_drag,
            commands::start_files_drag,
            commands::get_plugins,
            commands::toggle_plugin,
            commands::set_plugin_executable,
            commands::export_edited_media,
            commands::open_with_external_app,
            commands::reveal_in_explorer,
            commands::get_ai_runtime_status,
            commands::set_ai_settings,
            commands::get_ai_models,
            commands::download_ai_model,
            commands::cancel_ai_model_download,
            commands::import_ai_model,
            commands::remove_ai_model,
            commands::has_other_model_face_data,
            commands::switch_ai_model,
            commands::start_face_scan,
            commands::pause_face_scan,
            commands::resume_face_scan,
            commands::cancel_face_scan,
            commands::notify_user_browsing_activity,
            commands::reset_face_data,
            commands::get_face_scan_status,
            commands::get_media_faces,
            commands::get_storage_overview,
            commands::get_cluster_strictness,
            commands::set_cluster_strictness,
            commands::cluster_unassigned_faces,
            commands::recluster_faces,
            commands::list_persons,
            commands::search_persons,
            commands::list_person_faces,
            commands::rename_person,
            commands::merge_persons,
            commands::toggle_hide_person,
            commands::set_person_favorite,
            commands::set_person_cover_face,
            commands::assign_face_to_person,
            commands::unassign_face,
            commands::ignore_face,
            commands::query_media_by_persons,
            commands::count_media_by_persons,
            commands::scan_single_media_face,
            commands::list_albums,
            commands::create_album,
            commands::rename_album,
            commands::delete_album,
            commands::set_album_cover,
            commands::add_media_to_album,
            commands::remove_media_from_album,
            commands::list_album_media,
            commands::list_media_albums,
            commands::get_memories_overview,
            commands::get_memory_media_items,
            commands::get_memories_settings,
            commands::set_memories_enabled,
            commands::mark_memories_seen,
            commands::preview_batch_export,
            commands::start_batch_export,
            commands::cancel_batch_export,
            commands::open_export_folder,
            commands::list_custom_locales,
            commands::import_custom_locale,
            commands::delete_custom_locale,
            commands::export_locale_template,
            commands::open_locales_dir,
            commands::get_third_party_notices,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Bicasa");
}
