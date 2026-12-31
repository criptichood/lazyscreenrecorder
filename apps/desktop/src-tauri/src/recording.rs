use std::path::PathBuf;

use lsr_core::default_capture_stem;
use lsr_core::presets::{presets_for_source, QualityPreset};
use lsr_media::{
    export_dual_outputs, list_audio_inputs as media_list_audio_inputs, AudioInputDevice,
    CompletedRecording, DualExportRequest, DualExportResult, OrphanedRecording, RecordingConfig,
    StagingManager,
};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::shortcuts::refresh_mcp_tray;
use crate::state::{
    ensure_safe_extension, record_preview_path, resolve_existing_dir, verify_staged_file, AppState,
};
use crate::windows::{
    close_guide_window, close_pill_window, focus_main_window, open_pill_window,
    recording_pill_position,
};

#[tauri::command]
pub(crate) async fn list_audio_inputs() -> Result<Vec<AudioInputDevice>, String> {
    tauri::async_runtime::spawn_blocking(media_list_audio_inputs)
        .await
        .map_err(|e| format!("Audio device scan failed: {e}"))?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) fn get_presets_for_display(
    state: State<'_, AppState>,
    display_id: u32,
) -> Result<Vec<QualityPreset>, String> {
    let displays = state.capture.list_displays().map_err(|e| e.to_string())?;
    let d = displays
        .into_iter()
        .find(|d| d.id == display_id)
        .ok_or_else(|| format!("Display {display_id} not found"))?;
    Ok(presets_for_source(d.physical_width, d.physical_height))
}

#[tauri::command]
pub(crate) fn list_orphaned_recordings(state: State<'_, AppState>) -> Result<Vec<OrphanedRecording>, String> {
    state
        .recording
        .list_staged_recordings()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) fn discard_staged_recording(state: State<'_, AppState>, path: String) -> Result<(), String> {
    state
        .recording
        .discard_staged_recording(&path)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) fn start_recording(
    app: AppHandle,
    state: State<'_, AppState>,
    config: RecordingConfig,
) -> Result<(), String> {
    let perms = state.capture.permissions();
    if !perms.screen_recording {
        #[cfg(target_os = "macos")]
        {
            let _ = lsr_capture::macos::request_screen_capture_access();
        }
        return Err("Screen Recording permission is required before recording.".into());
    }

    if let Ok(mut mon) = state.mic_monitor.lock() {
        if let Some(m) = mon.take() {
            m.stop();
        }
    }
    let app_for_events = app.clone();
    let app_for_errors = app.clone();
    let app_for_follow = app.clone();
    state
        .recording
        .start(
            &config,
            move |telemetry| {
                let _ = app_for_events.emit("recording-telemetry", &telemetry);
            },
            move |err_msg| {
                close_pill_window(&app_for_errors);
                close_guide_window(&app_for_errors);
                focus_main_window(&app_for_errors);
                let _ = app_for_errors.emit("recording-failed", &err_msg);
            },
            move |offset_ratio| {
                let _ = app_for_follow.emit("guide-follow-offset", offset_ratio);
            },
        )
        .map_err(|e| e.to_string())?;

    let should_minimize = state
        .settings
        .lock()
        .map(|s| s.hide_main_window_on_record)
        .unwrap_or(true);
    if should_minimize {
        if let Some(main) = app.get_webview_window("main") {
            let _ = main.minimize();
        }
    }

    let displays = state.capture.list_displays().unwrap_or_default();
    let (pill_x, pill_y) =
        recording_pill_position(&displays, config.display_id, config.crop_rect);
    open_pill_window(&app, pill_x, pill_y);
    let _ = app.emit("recording-started", ());
    Ok(())
}

#[tauri::command]
pub(crate) fn pause_recording(state: State<'_, AppState>) -> Result<(), String> {
    if let Ok(mut mon) = state.mic_monitor.lock() {
        if let Some(m) = mon.take() {
            m.stop();
        }
    }
    state.recording.pause().map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) fn resume_recording(state: State<'_, AppState>) -> Result<(), String> {
    if let Ok(mut mon) = state.mic_monitor.lock() {
        if let Some(m) = mon.take() {
            m.stop();
        }
    }
    state.recording.resume().map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) fn set_mic_muted(state: State<'_, AppState>, muted: bool) -> Result<(), String> {
    state
        .recording
        .set_mic_muted(muted)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) fn set_mouse_follow_paused(state: State<'_, AppState>, paused: bool) -> Result<(), String> {
    state
        .recording
        .set_mouse_follow_paused(paused)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) fn start_mic_monitor(
    app: AppHandle,
    state: State<'_, AppState>,
    device_id: Option<String>,
    gain: Option<f64>,
) -> Result<(), String> {
    if state.recording.is_active() {
        return Ok(());
    }
    let mut guard = state.mic_monitor.lock().map_err(|e| e.to_string())?;
    if let Some(old) = guard.take() {
        old.stop();
    }
    let app_ev = app.clone();
    let mon = lsr_media::ActivePlatformMicMonitor::start(
        device_id.as_deref(),
        gain.unwrap_or(1.0),
        move |sample| {
            let _ = app_ev.emit("mic-monitor-level", &sample);
        },
    )
    .map_err(|e| e.to_string())?;
    *guard = Some(mon);
    Ok(())
}

#[tauri::command]
pub(crate) fn update_mic_monitor_gain(state: State<'_, AppState>, gain: f64) -> Result<(), String> {
    if let Ok(mut guard) = state.mic_monitor.lock() {
        if let Some(mon) = guard.as_mut() {
            let _ = mon.set_gain(gain);
        }
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn stop_mic_monitor(state: State<'_, AppState>) -> Result<(), String> {
    if let Ok(mut guard) = state.mic_monitor.lock() {
        if let Some(old) = guard.take() {
            old.stop();
        }
    }
    Ok(())
}


pub(crate) async fn stop_recording_impl(app: &AppHandle) -> Result<CompletedRecording, String> {
    let state = app.state::<AppState>();
    if !state.recording.is_active() {
        return Err("No active recording".into());
    }
    let _ = app.emit("recording-finalizing", ());
    let recorder = state.recording.clone();
    let stop_res = tauri::async_runtime::spawn_blocking(move || recorder.stop())
        .await
        .map_err(|e| format!("Stop task failed: {e}"));

    close_pill_window(app);
    close_guide_window(app);
    focus_main_window(app);

    let completed = match stop_res {
        Ok(Ok(c)) => c,
        Ok(Err(e)) => {
            let msg = e.to_string();
            let _ = app.emit("recording-failed", &msg);
            return Err(msg);
        }
        Err(msg) => {
            let _ = app.emit("recording-failed", &msg);
            return Err(msg);
        }
    };
    record_preview_path(app, &completed.video_path);
    let _ = app.emit("recording-completed", &completed);
    Ok(completed)
}

#[tauri::command]
pub(crate) async fn stop_recording(app: AppHandle) -> Result<CompletedRecording, String> {
    let result = stop_recording_impl(&app).await;
    refresh_mcp_tray(&app);
    result
}


#[tauri::command]
pub(crate) async fn save_recording_dialog(
    window: tauri::Window,
    state: State<'_, AppState>,
    video_path: String,
    separate_audio_path: Option<String>,
) -> Result<Option<serde_json::Value>, String> {
    let safe_video = verify_staged_file(&video_path)?;
    let safe_audio = match separate_audio_path {
        Some(ref p) => Some(verify_staged_file(p)?),
        None => None,
    };

    let mode_tag = safe_video
        .file_name()
        .and_then(|n| n.to_str())
        .map(|name| {
            if name.contains("portrait") {
                "Recording_portrait"
            } else if name.contains("landscape") {
                "Recording_landscape"
            } else if name.contains("region") {
                "Recording_region"
            } else if name.contains("dual") {
                "Recording_dual"
            } else {
                "Recording"
            }
        })
        .unwrap_or("Recording");

    let (default_dir, stem) = {
        let settings = state.settings.lock().map_err(|e| e.to_string())?;
        let dir = resolve_existing_dir(settings.default_save_dir.as_deref());
        let stem = default_capture_stem(mode_tag);
        (dir, stem)
    };

    let file = rfd::AsyncFileDialog::new()
        .set_parent(&window)
        .set_directory(&default_dir)
        .set_file_name(format!("{stem}.mp4"))
        .add_filter("MP4 Video", &["mp4"])
        .save_file()
        .await;

    let Some(handle) = file else {
        return Ok(None);
    };

    let dest_video = handle.path().to_path_buf();
    ensure_safe_extension(&dest_video)?;
    std::fs::copy(&safe_video, &dest_video)
        .map_err(|e| format!("Failed to save video file: {e}"))?;

    let mut saved_audio: Option<String> = None;
    if let Some(ref src_p) = safe_audio {
        let ext = src_p
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("m4a");
        let audio_stem = dest_video
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("Recording");
        let dest_audio = dest_video.with_file_name(format!("{audio_stem}_audio.{ext}"));
        std::fs::copy(src_p, &dest_audio)
            .map_err(|e| format!("Video saved, but failed to save separate audio: {e}"))?;
        saved_audio = Some(dest_audio.display().to_string());
    }

    if let Ok(mgr) = StagingManager::default_dir() {
        let _ = mgr.remove_staged_recording(&safe_video);
        if let Some(ref src_p) = safe_audio {
            let _ = mgr.remove_staged_file(src_p);
        }
    }

    Ok(Some(serde_json::json!({
        "video_path": dest_video.display().to_string(),
        "audio_path": saved_audio,
    })))
}

/// Save a staged recording directly to the user's configured `default_save_dir` without
/// prompting a Save As dialog. Falls back to `save_recording_dialog` if no folder is configured.
#[tauri::command]
pub(crate) async fn quick_save_recording(
    window: tauri::Window,
    state: State<'_, AppState>,
    video_path: String,
    separate_audio_path: Option<String>,
) -> Result<Option<serde_json::Value>, String> {
    let configured_dir = {
        let settings = state.settings.lock().map_err(|e| e.to_string())?;
        settings.default_save_dir.clone()
    };

    let Some(dir_str) = configured_dir.filter(|s| !s.trim().is_empty()) else {
        return save_recording_dialog(window, state, video_path, separate_audio_path).await;
    };

    let safe_video = verify_staged_file(&video_path)?;
    let safe_audio = match separate_audio_path {
        Some(ref p) => Some(verify_staged_file(p)?),
        None => None,
    };

    let dest_dir = PathBuf::from(&dir_str);
    std::fs::create_dir_all(&dest_dir)
        .map_err(|e| format!("Cannot create configured save folder: {e}"))?;

    let mode_tag = safe_video
        .file_name()
        .and_then(|n| n.to_str())
        .map(|name| {
            if name.contains("portrait") {
                "Recording_portrait"
            } else if name.contains("landscape") {
                "Recording_landscape"
            } else if name.contains("region") {
                "Recording_region"
            } else if name.contains("dual") {
                "Recording_dual"
            } else {
                "Recording"
            }
        })
        .unwrap_or("Recording");

    let stem = default_capture_stem(mode_tag);
    let dest_video = dest_dir.join(format!("{stem}.mp4"));
    std::fs::copy(&safe_video, &dest_video)
        .map_err(|e| format!("Failed to save video to {}: {e}", dest_dir.display()))?;

    let mut saved_audio: Option<String> = None;
    if let Some(ref src_p) = safe_audio {
        let ext = src_p
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("m4a");
        let dest_audio = dest_dir.join(format!("{stem}_audio.{ext}"));
        std::fs::copy(src_p, &dest_audio)
            .map_err(|e| format!("Video saved, but failed to save separate audio: {e}"))?;
        saved_audio = Some(dest_audio.display().to_string());
    }

    if let Ok(mgr) = StagingManager::default_dir() {
        let _ = mgr.remove_staged_recording(&safe_video);
        if let Some(ref src_p) = safe_audio {
            let _ = mgr.remove_staged_file(src_p);
        }
    }

    Ok(Some(serde_json::json!({
        "video_path": dest_video.display().to_string(),
        "audio_path": saved_audio,
    })))
}


#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn export_dual_dialog(
    window: tauri::Window,
    state: State<'_, AppState>,
    master_path: String,
    separate_audio_path: Option<String>,
    master_width: u32,
    master_height: u32,
    fps: u32,
    desktop_width: u32,
    desktop_height: u32,
    mobile_width: u32,
    mobile_height: u32,
    mobile_offset_ratio: f64,
) -> Result<Option<DualExportResult>, String> {
    let safe_master = verify_staged_file(&master_path)?;
    let master_len = std::fs::metadata(&safe_master).map(|m| m.len()).unwrap_or(0);
    if master_len == 0 {
        return Err("Recorded master video is empty (0 bytes) - cannot export.".into());
    }
    let safe_audio = match separate_audio_path {
        Some(ref p) => Some(verify_staged_file(p)?),
        None => None,
    };

    let (default_dir, stem, encoder_preference) = {
        let settings = state.settings.lock().map_err(|e| e.to_string())?;
        let dir = resolve_existing_dir(settings.default_save_dir.as_deref());
        let stem = default_capture_stem("DualRecording");
        (dir, stem, settings.encoder_preference)
    };

    let folder = rfd::AsyncFileDialog::new()
        .set_parent(&window)
        .set_directory(&default_dir)
        .set_title("Choose Folder to Save Desktop (16:9) + Mobile (9:16) Videos")
        .pick_folder()
        .await;

    let Some(handle) = folder else {
        return Ok(None);
    };

    let dir = handle.path().to_path_buf();
    let desktop_out = dir.join(format!("{stem}_landscape.mp4"));
    let mobile_out = dir.join(format!("{stem}_mobile.mp4"));

    let req = DualExportRequest {
        master_path: safe_master.display().to_string(),
        separate_audio_path: safe_audio.as_ref().map(|p| p.display().to_string()),
        master_width,
        master_height,
        fps,
        desktop_width,
        desktop_height,
        mobile_width,
        mobile_height,
        mobile_offset_ratio,
        desktop_output_path: desktop_out.display().to_string(),
        mobile_output_path: mobile_out.display().to_string(),
        encoder_preference,
    };

    let mut result = tauri::async_runtime::spawn_blocking(move || export_dual_outputs(&req))
        .await
        .map_err(|e| format!("Export task failed: {e}"))?
        .map_err(|e| e.to_string())?;

    if let Some(ref src_p) = safe_audio {
        let ext = src_p
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("m4a");
        let dest_audio = dir.join(format!("{stem}_audio.{ext}"));
        std::fs::copy(src_p, &dest_audio)
            .map_err(|e| format!("Videos exported, but failed to save separate audio: {e}"))?;
        result.audio_path = Some(dest_audio.display().to_string());
    }

    if let Ok(mgr) = StagingManager::default_dir() {
        let _ = mgr.remove_staged_recording(&safe_master);
        if let Some(ref src_p) = safe_audio {
            let _ = mgr.remove_staged_file(src_p);
        }
    }

    Ok(Some(result))
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn export_single_variant_dialog(
    window: tauri::Window,
    state: State<'_, AppState>,
    variant: String,
    master_path: String,
    master_width: u32,
    master_height: u32,
    fps: u32,
    desktop_width: u32,
    desktop_height: u32,
    mobile_width: u32,
    mobile_height: u32,
    mobile_offset_ratio: f64,
) -> Result<Option<DualExportResult>, String> {
    let safe_master = verify_staged_file(&master_path)?;
    let master_len = std::fs::metadata(&safe_master).map(|m| m.len()).unwrap_or(0);
    if master_len == 0 {
        return Err("Recorded master video is empty (0 bytes) - cannot export.".into());
    }

    let is_mobile = variant == "mobile";
    let (default_dir, stem, encoder_preference) = {
        let settings = state.settings.lock().map_err(|e| e.to_string())?;
        let dir = resolve_existing_dir(settings.default_save_dir.as_deref());
        let stem = default_capture_stem(if is_mobile {
            "Recording_mobile"
        } else {
            "Recording_landscape"
        });
        (dir, stem, settings.encoder_preference)
    };

    let file = rfd::AsyncFileDialog::new()
        .set_parent(&window)
        .set_directory(&default_dir)
        .set_file_name(format!("{stem}.mp4"))
        .add_filter("MP4 Video", &["mp4"])
        .save_file()
        .await;

    let Some(handle) = file else {
        return Ok(None);
    };

    let dest = handle.path().to_path_buf();
    ensure_safe_extension(&dest)?;

    let req = DualExportRequest {
        master_path: safe_master.display().to_string(),
        separate_audio_path: None,
        master_width,
        master_height,
        fps,
        desktop_width,
        desktop_height,
        mobile_width,
        mobile_height,
        mobile_offset_ratio,
        desktop_output_path: if is_mobile {
            String::new()
        } else {
            dest.display().to_string()
        },
        mobile_output_path: if is_mobile {
            dest.display().to_string()
        } else {
            String::new()
        },
        encoder_preference,
    };

    let result = tauri::async_runtime::spawn_blocking(move || export_dual_outputs(&req))
        .await
        .map_err(|e| format!("Export task failed: {e}"))?
        .map_err(|e| e.to_string())?;

    Ok(Some(result))
}

