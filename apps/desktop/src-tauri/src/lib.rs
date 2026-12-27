use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use lsr_capture::{default_backend, CaptureBackend, CaptureFrame, PermissionStatus};
use lsr_core::geometry::{DisplayInfo, Rect};
use lsr_core::settings::{
    default_settings_path, load_settings_from, save_settings_to, AppSettings,
};
use lsr_core::{default_capture_stem, sanitize_filename_stem};
use lsr_media::{probe_baseline_encoders, EncoderCapability};
use serde::Serialize;
use tauri::ipc::Response;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

struct AppState {
    backend: Box<dyn CaptureBackend>,
    frozen_displays: Mutex<HashMap<u32, CaptureFrame>>,
    frozen_pngs: Mutex<HashMap<u32, Vec<u8>>>,
    active_capture: Mutex<Option<CaptureFrame>>,
    active_png: Mutex<Option<Vec<u8>>>,
    settings: Mutex<AppSettings>,
    hotkey_warning: Mutex<Option<String>>,
}

#[derive(Debug, Clone, Serialize)]
struct CaptureMeta {
    width: u32,
    height: u32,
    scale_factor: f64,
    display_id: u32,
}

#[derive(Debug, Clone, Serialize)]
struct BootstrapState {
    permissions: PermissionStatus,
    displays: Vec<DisplayInfo>,
    settings: AppSettings,
    encoders: Vec<EncoderCapability>,
    hotkey_warning: Option<String>,
    active_capture: Option<CaptureMeta>,
}

fn resolve_existing_dir(candidate: Option<&str>) -> PathBuf {
    let mut path = candidate
        .map(PathBuf::from)
        .or_else(dirs::desktop_dir)
        .or_else(dirs::home_dir)
        .unwrap_or_else(|| PathBuf::from("."));

    while !path.exists() {
        if let Some(parent) = path.parent() {
            path = parent.to_path_buf();
        } else {
            return PathBuf::from(".");
        }
    }
    path
}

fn close_all_overlays(app: &AppHandle) {
    for (label, win) in app.webview_windows() {
        if label.starts_with("overlay-") {
            let _ = win.close();
        }
    }
}

fn focus_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
    }
}

fn trigger_region_snip(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    let perms = state.backend.permissions();
    if !perms.screen_recording {
        #[cfg(target_os = "macos")]
        {
            let _ = lsr_capture::macos::request_screen_capture_access();
        }
        return Err(
            "Screen Recording permission is not active yet. Enable LazyScreenRecorder in System Settings → Privacy & Security → Screen & System Audio Recording, then quit & reopen the app."
                .into(),
        );
    }

    let displays = state
        .backend
        .list_displays()
        .map_err(|e| e.to_string())?;

    if displays.is_empty() {
        return Err("No active displays found".into());
    }

    if let Some(main) = app.get_webview_window("main") {
        let _ = main.hide();
    }
    std::thread::sleep(std::time::Duration::from_millis(120));

    let mut frozen = HashMap::new();
    let mut frozen_pngs = HashMap::new();
    for d in &displays {
        match state.backend.capture_display(d.id) {
            Ok(frame) => {
                let png = frame.to_png_bytes().map_err(|e| e.to_string())?;
                frozen_pngs.insert(d.id, png);
                frozen.insert(d.id, frame);
            }
            Err(e) => {
                focus_main_window(app);
                return Err(e.to_string());
            }
        }
    }

    {
        let mut guard = state.frozen_displays.lock().map_err(|e| e.to_string())?;
        *guard = frozen;
    }
    {
        let mut guard = state.frozen_pngs.lock().map_err(|e| e.to_string())?;
        *guard = frozen_pngs;
    }

    close_all_overlays(app);

    for d in &displays {
        let label = format!("overlay-{}", d.id);
        let url = WebviewUrl::App(PathBuf::from(format!(
            "index.html?mode=overlay&displayId={}&scale={}",
            d.id, d.scale_factor
        )));

        let builder = WebviewWindowBuilder::new(app, label, url)
            .title("Snip Region")
            .position(d.logical_bounds.x as f64, d.logical_bounds.y as f64)
            .inner_size(d.logical_bounds.width as f64, d.logical_bounds.height as f64)
            .decorations(false)
            .always_on_top(true)
            .resizable(false)
            .skip_taskbar(true);

        if let Err(e) = builder.build() {
            close_all_overlays(app);
            focus_main_window(app);
            return Err(format!("Failed to open overlay window: {e}"));
        }
    }

    Ok(())
}

#[tauri::command]
fn get_bootstrap_state(state: State<'_, AppState>) -> Result<BootstrapState, String> {
    let permissions = state.backend.permissions();
    let displays = state.backend.list_displays().unwrap_or_default();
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
    let active_capture = state
        .active_capture
        .lock()
        .map_err(|e| e.to_string())?
        .as_ref()
        .map(|f| CaptureMeta {
            width: f.width,
            height: f.height,
            scale_factor: f.scale_factor,
            display_id: f.display_id,
        });

    Ok(BootstrapState {
        permissions,
        displays,
        settings,
        encoders,
        hotkey_warning,
        active_capture,
    })
}

#[tauri::command]
fn get_permissions(state: State<'_, AppState>) -> PermissionStatus {
    state.backend.permissions()
}

#[tauri::command]
fn open_permission_settings(kind: String) -> Result<(), String> {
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
fn start_region_snip(app: AppHandle) -> Result<(), String> {
    trigger_region_snip(&app)
}

#[tauri::command]
fn cancel_snip(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    close_all_overlays(&app);
    if let Ok(mut guard) = state.frozen_displays.lock() {
        guard.clear();
    }
    if let Ok(mut guard) = state.frozen_pngs.lock() {
        guard.clear();
    }
    focus_main_window(&app);
    Ok(())
}

#[tauri::command]
fn get_overlay_frame_png(
    display_id: u32,
    state: State<'_, AppState>,
) -> Result<Response, String> {
    let guard = state.frozen_displays.lock().map_err(|e| e.to_string())?;
    let frame = guard
        .get(&display_id)
        .ok_or_else(|| format!("No frozen frame for display {display_id}"))?;
    let png = frame.to_png_bytes().map_err(|e| e.to_string())?;
    Ok(Response::new(png))
}

#[tauri::command]
fn commit_region_snip(
    app: AppHandle,
    state: State<'_, AppState>,
    display_id: u32,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
) -> Result<CaptureMeta, String> {
    let displays = state.backend.list_displays().map_err(|e| e.to_string())?;
    let display = displays
        .into_iter()
        .find(|d| d.id == display_id)
        .ok_or_else(|| format!("Display {display_id} not found"))?;

    let cropped = {
        let mut guard = state.frozen_displays.lock().map_err(|e| e.to_string())?;
        let full = guard
            .get(&display_id)
            .ok_or_else(|| format!("No frozen frame for display {display_id}"))?;
        let phys = display.logical_region_to_physical(Rect {
            x,
            y,
            width,
            height,
        });
        let c = full.crop(phys).map_err(|e| e.to_string())?;
        guard.clear();
        c
    };

    if let Ok(mut guard) = state.frozen_pngs.lock() {
        guard.clear();
    }

    let meta = CaptureMeta {
        width: cropped.width,
        height: cropped.height,
        scale_factor: cropped.scale_factor,
        display_id: cropped.display_id,
    };

    let active_png = cropped.to_png_bytes().map_err(|e| e.to_string())?;
    {
        let mut active = state.active_capture.lock().map_err(|e| e.to_string())?;
        *active = Some(cropped);
    }
    {
        let mut png_guard = state.active_png.lock().map_err(|e| e.to_string())?;
        *png_guard = Some(active_png);
    }

    close_all_overlays(&app);
    focus_main_window(&app);
    let _ = app.emit("snip-ready", &meta);
    Ok(meta)
}

#[tauri::command]
fn capture_fullscreen_snip(
    app: AppHandle,
    state: State<'_, AppState>,
    display_id: Option<u32>,
) -> Result<CaptureMeta, String> {
    let displays = state.backend.list_displays().map_err(|e| e.to_string())?;
    let target = display_id
        .or_else(|| displays.iter().find(|d| d.is_primary).map(|d| d.id))
        .or_else(|| displays.first().map(|d| d.id))
        .ok_or_else(|| "No active displays found".to_string())?;

    if let Some(main) = app.get_webview_window("main") {
        let _ = main.hide();
    }
    std::thread::sleep(std::time::Duration::from_millis(120));

    let frame = state
        .backend
        .capture_display(target)
        .map_err(|e| e.to_string())?;

    let meta = CaptureMeta {
        width: frame.width,
        height: frame.height,
        scale_factor: frame.scale_factor,
        display_id: frame.display_id,
    };

    let active_png = frame.to_png_bytes().map_err(|e| e.to_string())?;
    {
        let mut active = state.active_capture.lock().map_err(|e| e.to_string())?;
        *active = Some(frame);
    }
    {
        let mut png_guard = state.active_png.lock().map_err(|e| e.to_string())?;
        *png_guard = Some(active_png);
    }

    focus_main_window(&app);
    let _ = app.emit("snip-ready", &meta);
    Ok(meta)
}

#[tauri::command]
fn get_active_capture_png(state: State<'_, AppState>) -> Result<Response, String> {
    let guard = state.active_capture.lock().map_err(|e| e.to_string())?;
    let frame = guard
        .as_ref()
        .ok_or_else(|| "No active capture available".to_string())?;
    let png = frame.to_png_bytes().map_err(|e| e.to_string())?;
    Ok(Response::new(png))
}

#[tauri::command]
fn copy_png_to_clipboard(png_bytes: Vec<u8>) -> Result<(), String> {
    let frame = CaptureFrame::from_png_bytes(&png_bytes, 0, 1.0).map_err(|e| e.to_string())?;
    let mut clipboard =
        arboard::Clipboard::new().map_err(|e| format!("Clipboard unavailable: {e}"))?;
    clipboard
        .set_image(arboard::ImageData {
            width: frame.width as usize,
            height: frame.height as usize,
            bytes: frame.rgba.into(),
        })
        .map_err(|e| format!("Failed to copy image to clipboard: {e}"))
}

#[tauri::command]
async fn save_png_dialog(
    window: tauri::Window,
    state: State<'_, AppState>,
    png_bytes: Vec<u8>,
    prefix: Option<String>,
) -> Result<Option<String>, String> {
    let (default_dir, stem) = {
        let settings = state.settings.lock().map_err(|e| e.to_string())?;
        let dir = resolve_existing_dir(settings.default_save_dir.as_deref());
        let p = prefix.unwrap_or_else(|| settings.filename_prefix.clone());
        let stem = default_capture_stem(&sanitize_filename_stem(&p));
        (dir, stem)
    };

    let file = rfd::AsyncFileDialog::new()
        .set_parent(&window)
        .set_directory(&default_dir)
        .set_file_name(format!("{stem}.png"))
        .add_filter("PNG Image", &["png"])
        .save_file()
        .await;

    let Some(handle) = file else {
        return Ok(None);
    };

    let path = handle.path().to_path_buf();
    ensure_safe_extension(&path)?;
    std::fs::write(&path, &png_bytes).map_err(|e| format!("Failed to save PNG: {e}"))?;
    Ok(Some(path.display().to_string()))
}

fn ensure_safe_extension(path: &Path) -> Result<(), String> {
    if path.file_name().is_none() {
        return Err("Invalid output file path".into());
    }
    Ok(())
}

#[tauri::command]
fn save_settings(state: State<'_, AppState>, settings: AppSettings) -> Result<AppSettings, String> {
    let path = default_settings_path().map_err(|e| e.to_string())?;
    save_settings_to(&path, &settings).map_err(|e| e.to_string())?;
    let mut guard = state.settings.lock().map_err(|e| e.to_string())?;
    *guard = settings.clone();
    Ok(settings)
}

pub fn run() {
    let initial_settings = default_settings_path()
        .ok()
        .and_then(|p| load_settings_from(&p).ok())
        .unwrap_or_default();

    let state = AppState {
        backend: default_backend(),
        frozen_displays: Mutex::new(HashMap::new()),
        frozen_pngs: Mutex::new(HashMap::new()),
        active_capture: Mutex::new(None),
        active_png: Mutex::new(None),
        settings: Mutex::new(initial_settings.clone()),
        hotkey_warning: Mutex::new(None),
    };

    tauri::Builder::default()
        .register_uri_scheme_protocol("lsrframe", |ctx, req| {
            let app = ctx.app_handle();
            let state = app.state::<AppState>();
            let path = req.uri().path();

            let png_bytes: Option<Vec<u8>> = if path == "/active" {
                state.active_png.lock().ok().and_then(|g| g.clone())
            } else if let Some(id_str) = path.strip_prefix("/overlay/") {
                id_str
                    .parse::<u32>()
                    .ok()
                    .and_then(|id| state.frozen_pngs.lock().ok().and_then(|g| g.get(&id).cloned()))
            } else {
                None
            };

            match png_bytes {
                Some(bytes) => tauri::http::Response::builder()
                    .status(200)
                    .header("Content-Type", "image/png")
                    .header("Cache-Control", "no-store")
                    .header("Access-Control-Allow-Origin", "*")
                    .body(bytes)
                    .unwrap(),
                None => tauri::http::Response::builder()
                    .status(404)
                    .header("Content-Type", "text/plain")
                    .header("Access-Control-Allow-Origin", "*")
                    .body(b"frame not found".to_vec())
                    .unwrap(),
            }
        })
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(state)
        .setup(move |app| {
            let snip_item = MenuItem::with_id(app, "snip_region", "New Region Snip", true, None::<&str>)?;
            let full_item = MenuItem::with_id(app, "snip_full", "Full Screen Snip", true, None::<&str>)?;
            let show_item = MenuItem::with_id(app, "show_studio", "Open Annotation Studio", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "Quit LazyScreenRecorder", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&snip_item, &full_item, &show_item, &quit_item])?;

            let mut tray_builder = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("LazyScreenRecorder");

            if let Some(icon) = app.default_window_icon().cloned() {
                tray_builder = tray_builder.icon(icon);
            }

            tray_builder
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "snip_region" => {
                        let _ = trigger_region_snip(app);
                    }
                    "snip_full" => {
                        let app_handle = app.clone();
                        std::thread::spawn(move || {
                            let state = app_handle.state::<AppState>();
                            let _ = capture_fullscreen_snip(app_handle.clone(), state, None);
                        });
                    }
                    "show_studio" => focus_main_window(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        focus_main_window(tray.app_handle());
                    }
                })
                .build(app)?;

            let hotkey = initial_settings.snip_hotkey.clone();
            let app_handle = app.handle().clone();
            if let Err(err) = app.global_shortcut().on_shortcut(hotkey.as_str(), move |app, _shortcut, event| {
                if event.state == ShortcutState::Pressed {
                    let _ = trigger_region_snip(app);
                }
            }) {
                let state = app_handle.state::<AppState>();
                if let Ok(mut warn) = state.hotkey_warning.lock() {
                    *warn = Some(format!(
                        "Could not register global hotkey '{hotkey}' ({err}). You can remap it in Settings."
                    ));
                };
            }

            focus_main_window(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_bootstrap_state,
            get_permissions,
            open_permission_settings,
            start_region_snip,
            cancel_snip,
            get_overlay_frame_png,
            commit_region_snip,
            capture_fullscreen_snip,
            get_active_capture_png,
            copy_png_to_clipboard,
            save_png_dialog,
            save_settings,
        ])
        .run(tauri::generate_context!())
        .expect("error while running LazyScreenRecorder");
}
