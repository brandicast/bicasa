mod commands;
mod db;
mod media;
mod protocol;
mod state;

use std::sync::Arc;

use state::AppState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app_state = Arc::new(AppState::initialize().expect("Failed to initialize Bicasa state"));
    let protocol_state = app_state.clone();

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(app_state)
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
            commands::get_all_folder_counts,
            commands::refresh_folder,
            commands::get_media_list,
            commands::start_index_root,
            commands::cancel_index_root,
            commands::scan_folder_subtree,
            commands::cancel_folder_subtree_scan,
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
            commands::reveal_in_explorer,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Bicasa");
}
