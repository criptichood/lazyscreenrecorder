use std::collections::HashMap;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};

mod capture;
mod library;
mod mcp_commands;
mod mcp_control;
mod protocol;
mod recording;
mod settings;
mod shortcuts;
mod state;
mod windows;

use lsr_core::settings::{default_settings_path, load_settings_from};
use lsr_services::{CaptureService, RecordingService};
use tauri::{Manager, WindowEvent};

pub(crate) use crate::shortcuts::refresh_mcp_tray;
pub(crate) use crate::state::record_preview_path;
pub(crate) use crate::windows::{
    close_guide_window, close_pill_window, open_pill_window, recording_pill_position,
};

use crate::state::{load_recent_capture_cache, AppState};

pub fn run() {
    if let Ok(socket_path) = lsr_mcp::default_socket_path() {
        let _ = lsr_mcp::cleanup_stale_socket(&socket_path);
    }
    let initial_settings = default_settings_path()
        .ok()
        .and_then(|p| load_settings_from(&p).ok())
        .unwrap_or_default();

    let (cached_metas, cached_pngs) = load_recent_capture_cache();
    let active_cached_id = cached_metas.front().map(|meta| meta.id.clone());
    let state = AppState {
        capture: Arc::new(CaptureService::default_backend()),
        frozen_displays: Mutex::new(HashMap::new()),
        frozen_pngs: Mutex::new(HashMap::new()),
        frozen_windows: Mutex::new(Vec::new()),
        active_capture_id: Mutex::new(active_cached_id),
        snip_active: AtomicBool::new(false),
        capture_metas: Mutex::new(cached_metas),
        capture_pngs: Mutex::new(cached_pngs),
        recording: Arc::new(RecordingService::new()),
        mic_monitor: Mutex::new(None),
        preview_video_path: Mutex::new(None),
        player_video_path: Mutex::new(None),
        video_thumbnails: Mutex::new(HashMap::new()),
        record_preview_pngs: Mutex::new(HashMap::new()),
        settings: Mutex::new(initial_settings.clone()),
        hotkey_warning: Mutex::new(None),
        mcp: Arc::new(Mutex::new(lsr_mcp::McpRuntime::load_or_memory())),
        mcp_server: Mutex::new(None),
        mcp_audit_cache: Mutex::new(Vec::new()),
    };

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            windows::focus_main_window(app);
        }))
        .register_uri_scheme_protocol("lsrframe", protocol::handle_lsrframe_request)
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(state)
        .setup(move |app| shortcuts::setup_tray_and_shortcuts(app, &initial_settings))
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            settings::get_bootstrap_state,
            settings::get_permissions,
            settings::get_service_status,
            settings::open_permission_settings,
            capture::start_region_snip,
            capture::get_overlay_windows,
            capture::cancel_snip,
            capture::get_overlay_frame_png,
            capture::commit_region_snip,
            capture::capture_fullscreen_snip,
            capture::load_image_file,
            capture::pick_image_file,
            capture::overwrite_image_file,
            capture::set_capture_source_path,
            capture::delete_capture,
            capture::get_active_capture_png,
            capture::copy_png_to_clipboard,
            capture::copy_text_to_clipboard,
            capture::save_png_dialog,
            capture::save_image_dialog,
            settings::pick_save_directory,
            settings::open_external_url,
            settings::save_settings,
            mcp_commands::get_mcp_state,
            mcp_commands::set_mcp_enabled,
            mcp_commands::get_mcp_setup_info,
            mcp_commands::get_mcp_server_status,
            mcp_commands::get_mcp_pending_approvals,
            mcp_commands::resolve_mcp_approval,
            mcp_commands::get_mcp_audit_log,
            mcp_commands::clear_mcp_audit_log,
            mcp_commands::create_mcp_token,
            mcp_commands::rotate_mcp_token,
            mcp_commands::revoke_mcp_token,
            mcp_commands::revoke_all_mcp_tokens,
            shortcuts::get_hotkey_warning,
            windows::close_quick_menu,
            windows::run_quick_action,
            recording::list_audio_inputs,
            recording::get_presets_for_display,
            recording::list_orphaned_recordings,
            recording::discard_staged_recording,
            recording::start_recording,
            recording::pause_recording,
            recording::resume_recording,
            recording::set_mic_muted,
            recording::set_mouse_follow_paused,
            recording::start_mic_monitor,
            recording::update_mic_monitor_gain,
            recording::stop_mic_monitor,
            recording::stop_recording,
            windows::show_main_window,
            recording::save_recording_dialog,
            recording::quick_save_recording,
            library::load_preview_video,
            library::get_preview_motion,
            library::get_player_motion,
            library::open_player_window,
            library::get_video_thumbnail,
            library::refresh_record_preview,
            library::list_saved_recordings,
            library::reveal_in_finder,
            windows::show_portrait_guide,
            windows::hide_portrait_guide,
            windows::show_recording_frame,
            windows::show_countdown_overlay,
            windows::hide_countdown_overlay,
            windows::open_region_picker,
            windows::commit_recording_region,
            windows::cancel_region_picker,
            recording::export_dual_dialog,
            recording::export_single_variant_dialog,
        ])
        .build(tauri::generate_context!())
        .expect("error while building LazyScreenRecorder")
        .run(|app_handle, event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event {
                windows::focus_main_window(app_handle);
            }
            if let tauri::RunEvent::Exit = event {
                let state = app_handle.state::<AppState>();
                let mcp_handle = state.mcp_server.lock().ok().and_then(|mut guard| guard.take());
                if let Some(handle) = mcp_handle {
                    handle.stop();
                }
                if let Ok(mut g) = state.mic_monitor.lock() {
                    if let Some(m) = g.take() {
                        m.stop();
                    }
                }
                state.recording.shutdown();
                let _ = app_handle;
            }
        });
}
