use std::path::PathBuf;

use lsr_capture::PermissionStatus;
use lsr_core::settings::{default_settings_path, save_settings_to, AppSettings};
use lsr_media::probe_baseline_encoders;
use lsr_services::{service_status, ServiceStatus};
use tauri::{AppHandle, State};
use tauri_plugin_global_shortcut::GlobalShortcutExt;

use crate::shortcuts::register_global_shortcuts;
use crate::state::{resolve_existing_dir, AppState, BootstrapState, CaptureMeta};

#[tauri::command]
pub(crate) fn get_bootstrap_state(state: State<'_, AppState>) -> Result<BootstrapState, String> {
    let permissions = state.capture.permissions();
    let displays = state.capture.list_displays().unwrap_or_default();
    let settings = state
        .settings
        .lock()
        .map_err(|e| e.to_string())?
        .clone();
    let encoders = probe_baseline_encoders();
    let hotkey_warning = state
        .hotkey_warning
        .lock()
        .map_err(|e| e.to_string())?
        .clone();

    let recent_captures: Vec<CaptureMeta> = state
        .capture_metas
        .lock()
        .map_err(|e| e.to_string())?
        .iter()
        .cloned()
        .collect();
    let active_id = state
        .active_capture_id
        .lock()
        .map_err(|e| e.to_string())?
        .clone();
    let active_capture = active_id
        .and_then(|id| recent_captures.iter().find(|c| c.id == id).cloned())
        .or_else(|| recent_captures.first().cloned());

    Ok(BootstrapState {
        app_version: lsr_core::APP_VERSION.to_string(),
        permissions,
        displays,
        settings,
        encoders,
        hotkey_warning,
        active_capture,
        recent_captures,
    })
}

#[tauri::command]
pub(crate) fn get_permissions(state: State<'_, AppState>) -> PermissionStatus {
    state.capture.permissions()
}

#[tauri::command]
pub(crate) fn get_service_status(state: State<'_, AppState>) -> ServiceStatus {
    service_status(&state.capture, &state.recording)
}

#[tauri::command]
pub(crate) fn open_permission_settings(kind: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        if kind != "microphone" {
            let _ = lsr_capture::macos::request_screen_capture_access();
        }
        let url = match kind.as_str() {
            "microphone" => {
                "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"
            }
            _ => "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
        };
        std::process::Command::new("open")
            .arg(url)
            .status()
            .map_err(|e| format!("Failed to open System Settings: {e}"))?;
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = kind;
        Ok(())
    }
}


#[tauri::command]
pub(crate) async fn pick_save_directory(
    window: tauri::Window,
    state: State<'_, AppState>,
) -> Result<Option<String>, String> {
    let default_dir = {
        let settings = state.settings.lock().map_err(|e| e.to_string())?;
        resolve_existing_dir(settings.default_save_dir.as_deref())
    };
    let folder = rfd::AsyncFileDialog::new()
        .set_parent(&window)
        .set_directory(&default_dir)
        .pick_folder()
        .await;
    Ok(folder.map(|h| h.path().display().to_string()))
}

#[tauri::command]
pub(crate) fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !trimmed.starts_with("https://") || trimmed.len() <= "https://".len() || trimmed.len() > 2048 {
        return Err("Only valid https:// links are allowed".into());
    }
    if trimmed.chars().any(|c| {
        c.is_control()
            || c.is_whitespace()
            || matches!(
                c,
                '"' | '\'' | '`' | '&' | '|' | ';' | '$' | '^' | '%' | '<' | '>' | '\\' | '(' | ')'
            )
    }) {
        return Err("URL contains disallowed characters".into());
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(trimmed)
            .status()
            .map_err(|e| format!("Failed to open URL: {e}"))?;
    }
    #[cfg(target_os = "windows")]
    {
        // Invoke Shell FileProtocolHandler directly without cmd.exe shell parsing
        std::process::Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", trimmed])
            .status()
            .map_err(|e| format!("Failed to open URL: {e}"))?;
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(trimmed)
            .status()
            .map_err(|e| format!("Failed to open URL: {e}"))?;
    }
    Ok(())
}


#[tauri::command]
pub(crate) async fn save_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    settings: AppSettings,
) -> Result<AppSettings, String> {
    if let Some(ref dir_str) = settings.default_save_dir {
        let trimmed = dir_str.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.parent().is_none() {
                return Err("Default save folder cannot be a filesystem root".into());
            }
        }
    }
    let path = default_settings_path().map_err(|e| e.to_string())?;
    save_settings_to(&path, &settings).map_err(|e| e.to_string())?;
    {
        let mut guard = state.settings.lock().map_err(|e| e.to_string())?;
        *guard = settings.clone();
    }
    let _ = app.global_shortcut().unregister_all();
    let warning = register_global_shortcuts(&app, &settings);
    if let Ok(mut guard) = state.hotkey_warning.lock() {
        *guard = warning;
    }
    Ok(settings)
}

