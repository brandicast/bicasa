mod commands;
mod db;
mod media;
mod plugins;
mod protocol;
mod state;

use std::sync::Arc;

use state::AppState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app_state = Arc::new(AppState::initialize().expect("Failed to initialize Bicasa state"));
    let protocol_state = app_state.clone();
    let close_state = app_state.clone();
    let setup_state = app_state.clone();

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(app_state)
        .setup(move |app| {
            if setup_state
                .gentle_index_enabled
                .load(std::sync::atomic::Ordering::SeqCst)
            {
                media::scanner::spawn_gentle_background_indexer(
                    app.handle().clone(),
                    setup_state.clone(),
                );
            }
            // Delayed startup cache LRU check (10s after launch, non-blocking)
            let prune_state = setup_state.clone();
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
                close_state
                    .shutdown_requested
                    .store(true, std::sync::atomic::Ordering::SeqCst);
                close_state
                    .gentle_index_enabled
                    .store(false, std::sync::atomic::Ordering::SeqCst);
                close_state
                    .index_cancel
                    .store(true, std::sync::atomic::Ordering::SeqCst);
                close_state.cancel_all_video_transcodes();
                close_state.wait_for_transcodes_to_finish(std::time::Duration::from_millis(1500));
                close_state.drain_read_pool();
                close_state.checkpoint_wal_truncate();
            }
        })
        .register_asynchronous_uri_scheme_protocol("bicasa", move |ctx, req, responder| {
            protocol::handle_bicasa_request(ctx, req, responder, protocol_state.clone());
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_runtime_info,
            commands::get_library_roots,
            commands::get_library_stats,
            commands::add_library_root,
            commands::remove_library_root,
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
            commands::save_edit_recipe,
            commands::reset_edit_recipe,
            commands::search_media,
            commands::get_cache_settings,
            commands::set_cache_dir,
            commands::set_cache_limit_gb,
            commands::clear_cache,
            commands::save_original_copy,
            commands::copy_image_to_clipboard,
            commands::start_file_drag,
            commands::get_plugins,
            commands::toggle_plugin,
            commands::set_plugin_executable,
            commands::export_edited_media,
            commands::open_with_external_app,
            commands::reveal_in_explorer,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Bicasa");
}
