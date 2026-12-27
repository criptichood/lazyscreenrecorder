use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use lsr_capture::{default_backend, CaptureBackend, CaptureFrame, PermissionStatus};
use lsr_core::geometry::{dual_mode_portrait_crop, DisplayInfo, Rect, WindowInfo};
use lsr_core::presets::{presets_for_source, QualityPreset};
use lsr_core::settings::{
    default_settings_path, load_settings_from, save_settings_to, AppSettings,
};
use lsr_core::{default_capture_stem, sanitize_filename_stem};
use lsr_media::{
    export_dual_outputs, list_audio_inputs as media_list_audio_inputs, probe_baseline_encoders,
    AudioInputDevice, CompletedRecording, DualExportRequest, DualExportResult, EncoderCapability,
    OrphanedRecording, RecordingConfig, StagingManager,
};
use serde::Serialize;
use tauri::ipc::Response;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

const MAX_RECENT_CAPTURES: usize = 20;
const MAX_DROPPED_IMAGE_BYTES: u64 = 50 * 1024 * 1024;

static CAPTURE_SEQ: AtomicU64 = AtomicU64::new(1);

fn next_capture_id() -> String {
    let n = CAPTURE_SEQ.fetch_add(1, Ordering::Relaxed);
    format!("cap-{n}")
}

struct AppState {
    backend: Box<dyn CaptureBackend>,
    frozen_displays: Mutex<HashMap<u32, CaptureFrame>>,
    frozen_pngs: Mutex<HashMap<u32, Vec<u8>>>,
    frozen_windows: Mutex<Vec<WindowInfo>>,
    active_capture_id: Mutex<Option<String>>,
    capture_metas: Mutex<VecDeque<CaptureMeta>>,
    capture_pngs: Mutex<HashMap<String, Vec<u8>>>,
    #[cfg(target_os = "macos")]
    active_recording: Mutex<Option<lsr_media::macos_helper::ActiveMacOsRecording>>,
    preview_video_path: Mutex<Option<PathBuf>>,
    settings: Mutex<AppSettings>,
    hotkey_warning: Mutex<Option<String>>,
}

#[derive(Debug, Clone, Serialize)]
struct CaptureMeta {
    id: String,
    label: String,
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
    recent_captures: Vec<CaptureMeta>,
}

fn store_capture(state: &AppState, meta: CaptureMeta, png_bytes: Vec<u8>) -> Result<(), String> {
    let id = meta.id.clone();
    {
        let mut pngs = state.capture_pngs.lock().map_err(|e| e.to_string())?;
        let mut metas = state.capture_metas.lock().map_err(|e| e.to_string())?;

        pngs.insert(id.clone(), png_bytes);
        metas.push_front(meta);

        while metas.len() > MAX_RECENT_CAPTURES {
            if let Some(evicted) = metas.pop_back() {
                pngs.remove(&evicted.id);
            }
        }
    }
    let mut active = state.active_capture_id.lock().map_err(|e| e.to_string())?;
    *active = Some(id);
    Ok(())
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

fn close_pill_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("pill") {
        let _ = win.close();
    }
}

fn close_guide_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("guide") {
        let _ = win.close();
    }
}

fn focus_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
    }
}

#[cfg(target_os = "macos")]
fn configure_macos_overlay_window(win: &tauri::WebviewWindow) {
    use objc2_app_kit::{NSWindow, NSWindowCollectionBehavior};

    if let Ok(ns_win_ptr) = win.ns_window() {
        unsafe {
            let ns_win = &*(ns_win_ptr as *const NSWindow);
            ns_win.setLevel(1000);
            ns_win.setCollectionBehavior(
                NSWindowCollectionBehavior::CanJoinAllSpaces
                    | NSWindowCollectionBehavior::FullScreenAuxiliary
                    | NSWindowCollectionBehavior::Stationary,
            );
        }
    }
}

#[cfg(not(target_os = "macos"))]
fn configure_macos_overlay_window(_win: &tauri::WebviewWindow) {}

#[cfg(target_os = "macos")]
fn configure_macos_guide_window(win: &tauri::WebviewWindow) {
    use objc2_app_kit::{NSWindow, NSWindowCollectionBehavior};

    if let Ok(ns_win_ptr) = win.ns_window() {
        unsafe {
            let ns_win = &*(ns_win_ptr as *const NSWindow);
            ns_win.setLevel(1000);
            ns_win.setAlphaValue(0.32);
            ns_win.setIgnoresMouseEvents(true);
            ns_win.setCollectionBehavior(
                NSWindowCollectionBehavior::CanJoinAllSpaces
                    | NSWindowCollectionBehavior::FullScreenAuxiliary
                    | NSWindowCollectionBehavior::Stationary,
            );
        }
    }
}

#[cfg(not(target_os = "macos"))]
fn configure_macos_guide_window(win: &tauri::WebviewWindow) {
    let _ = win.set_ignore_cursor_events(true);
}

fn open_pill_window(app: &AppHandle) {
    close_pill_window(app);
    let url = WebviewUrl::App(PathBuf::from("index.html?mode=pill"));
    if let Ok(win) = WebviewWindowBuilder::new(app, "pill", url)
        .title("Recording")
        .inner_size(310.0, 56.0)
        .position(40.0, 48.0)
        .decorations(false)
        .always_on_top(true)
        .resizable(false)
        .skip_taskbar(true)
        .build()
    {
        configure_macos_overlay_window(&win);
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

    let windows = state.backend.list_windows().unwrap_or_default();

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
    {
        let mut guard = state.frozen_windows.lock().map_err(|e| e.to_string())?;
        *guard = windows;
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

        match builder.build() {
            Ok(win) => {
                configure_macos_overlay_window(&win);
            }
            Err(e) => {
                close_all_overlays(app);
                focus_main_window(app);
                return Err(format!("Failed to open overlay window: {e}"));
            }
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
fn get_overlay_windows(
    display_id: u32,
    state: State<'_, AppState>,
) -> Result<Vec<WindowInfo>, String> {
    let guard = state.frozen_windows.lock().map_err(|e| e.to_string())?;
    Ok(guard
        .iter()
        .filter(|w| w.display_id == display_id)
        .cloned()
        .collect())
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
    if let Ok(mut guard) = state.frozen_windows.lock() {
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
    let guard = state.frozen_pngs.lock().map_err(|e| e.to_string())?;
    let png = guard
        .get(&display_id)
        .ok_or_else(|| format!("No frozen frame for display {display_id}"))?;
    Ok(Response::new(png.clone()))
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
    label: Option<String>,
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
    if let Ok(mut guard) = state.frozen_windows.lock() {
        guard.clear();
    }

    let png_bytes = cropped.to_png_bytes().map_err(|e| e.to_string())?;
    let meta = CaptureMeta {
        id: next_capture_id(),
        label: label.unwrap_or_else(|| format!("Snip {}×{}", cropped.width, cropped.height)),
        width: cropped.width,
        height: cropped.height,
        scale_factor: cropped.scale_factor,
        display_id: cropped.display_id,
    };

    store_capture(&state, meta.clone(), png_bytes)?;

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
    let perms = state.backend.permissions();
    if !perms.screen_recording {
        #[cfg(target_os = "macos")]
        {
            let _ = lsr_capture::macos::request_screen_capture_access();
        }
        return Err("Screen Recording permission is not active yet.".into());
    }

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

    let png_bytes = frame.to_png_bytes().map_err(|e| e.to_string())?;
    let meta = CaptureMeta {
        id: next_capture_id(),
        label: format!("Full {}×{}", frame.width, frame.height),
        width: frame.width,
        height: frame.height,
        scale_factor: frame.scale_factor,
        display_id: frame.display_id,
    };

    store_capture(&state, meta.clone(), png_bytes)?;

    focus_main_window(&app);
    let _ = app.emit("snip-ready", &meta);
    Ok(meta)
}

#[tauri::command]
fn load_image_file(state: State<'_, AppState>, path: String) -> Result<CaptureMeta, String> {
    let file_path = PathBuf::from(&path);
    if !file_path.is_file() {
        return Err("Dropped item is not a readable file".into());
    }
    let ext = file_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if !matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp") {
        return Err(format!(
            "Unsupported image type '.{ext}'. Use PNG, JPG, or WebP."
        ));
    }
    let metadata = std::fs::metadata(&file_path).map_err(|e| format!("Cannot read file: {e}"))?;
    if metadata.len() > MAX_DROPPED_IMAGE_BYTES {
        return Err("Image file exceeds 50 MB limit".into());
    }

    let dyn_img = image::open(&file_path).map_err(|e| format!("Failed to decode image: {e}"))?;
    let rgba = dyn_img.to_rgba8();
    let (width, height) = rgba.dimensions();
    let frame = CaptureFrame {
        width,
        height,
        scale_factor: 1.0,
        display_id: 0,
        rgba: rgba.into_raw(),
    };
    let png_bytes = frame.to_png_bytes().map_err(|e| e.to_string())?;
    let label = file_path
        .file_name()
        .and_then(|n| n.to_str())
        .map(sanitize_filename_stem)
        .unwrap_or_else(|| "Image".into());

    let meta = CaptureMeta {
        id: next_capture_id(),
        label,
        width,
        height,
        scale_factor: 1.0,
        display_id: 0,
    };
    store_capture(&state, meta.clone(), png_bytes)?;
    Ok(meta)
}

#[tauri::command]
fn get_active_capture_png(state: State<'_, AppState>) -> Result<Response, String> {
    let active_id = state
        .active_capture_id
        .lock()
        .map_err(|e| e.to_string())?
        .clone()
        .ok_or_else(|| "No active capture available".to_string())?;
    let pngs = state.capture_pngs.lock().map_err(|e| e.to_string())?;
    let png = pngs
        .get(&active_id)
        .ok_or_else(|| "Active capture image not found".to_string())?;
    Ok(Response::new(png.clone()))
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

#[tauri::command]
fn list_audio_inputs() -> Result<Vec<AudioInputDevice>, String> {
    media_list_audio_inputs().map_err(|e| e.to_string())
}

#[tauri::command]
fn get_presets_for_display(
    state: State<'_, AppState>,
    display_id: u32,
) -> Result<Vec<QualityPreset>, String> {
    let displays = state.backend.list_displays().map_err(|e| e.to_string())?;
    let d = displays
        .into_iter()
        .find(|d| d.id == display_id)
        .ok_or_else(|| format!("Display {display_id} not found"))?;
    Ok(presets_for_source(d.physical_width, d.physical_height))
}

#[tauri::command]
fn list_orphaned_recordings() -> Result<Vec<OrphanedRecording>, String> {
    let mgr = StagingManager::default_dir().map_err(|e| e.to_string())?;
    mgr.list_orphaned_recordings().map_err(|e| e.to_string())
}

#[tauri::command]
fn discard_staged_recording(path: String) -> Result<(), String> {
    let mgr = StagingManager::default_dir().map_err(|e| e.to_string())?;
    mgr.remove_staged_file(Path::new(&path))
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn start_recording(
    app: AppHandle,
    state: State<'_, AppState>,
    config: RecordingConfig,
) -> Result<(), String> {
    let perms = state.backend.permissions();
    if !perms.screen_recording {
        #[cfg(target_os = "macos")]
        {
            let _ = lsr_capture::macos::request_screen_capture_access();
        }
        return Err("Screen Recording permission is required before recording.".into());
    }

    #[cfg(target_os = "macos")]
    {
        let mut guard = state.active_recording.lock().map_err(|e| e.to_string())?;
        if guard.is_some() {
            return Err("A recording is already in progress.".into());
        }
        let staging = StagingManager::default_dir().map_err(|e| e.to_string())?;
        let app_for_events = app.clone();
        let rec = lsr_media::macos_helper::ActiveMacOsRecording::start(
            &config,
            &staging,
            move |telemetry| {
                let _ = app_for_events.emit("recording-telemetry", &telemetry);
            },
        )
        .map_err(|e| e.to_string())?;
        *guard = Some(rec);
        drop(guard);

        open_pill_window(&app);
        let _ = app.emit("recording-started", ());
        Ok(())
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, config);
        Err("Screen recording backend for this OS arrives in Phase 4.".into())
    }
}

#[tauri::command]
fn pause_recording(state: State<'_, AppState>) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let mut guard = state.active_recording.lock().map_err(|e| e.to_string())?;
        let rec = guard
            .as_mut()
            .ok_or_else(|| "No active recording".to_string())?;
        rec.pause().map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = state;
        Err("Not supported on this OS yet".into())
    }
}

#[tauri::command]
fn resume_recording(state: State<'_, AppState>) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let mut guard = state.active_recording.lock().map_err(|e| e.to_string())?;
        let rec = guard
            .as_mut()
            .ok_or_else(|| "No active recording".to_string())?;
        rec.resume().map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = state;
        Err("Not supported on this OS yet".into())
    }
}

#[tauri::command]
fn stop_recording(app: AppHandle, state: State<'_, AppState>) -> Result<CompletedRecording, String> {
    #[cfg(target_os = "macos")]
    {
        let rec = {
            let mut guard = state.active_recording.lock().map_err(|e| e.to_string())?;
            guard
                .take()
                .ok_or_else(|| "No active recording".to_string())?
        };
        let completed = rec.stop().map_err(|e| e.to_string())?;
        if let Ok(mut pv) = state.preview_video_path.lock() {
            *pv = Some(PathBuf::from(&completed.video_path));
        }
        close_pill_window(&app);
        close_guide_window(&app);
        focus_main_window(&app);
        let _ = app.emit("recording-completed", &completed);
        Ok(completed)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, state);
        Err("Not supported on this OS yet".into())
    }
}

#[tauri::command]
async fn save_recording_dialog(
    window: tauri::Window,
    state: State<'_, AppState>,
    video_path: String,
    separate_audio_path: Option<String>,
) -> Result<Option<serde_json::Value>, String> {
    let (default_dir, stem) = {
        let settings = state.settings.lock().map_err(|e| e.to_string())?;
        let dir = resolve_existing_dir(settings.default_save_dir.as_deref());
        let stem = default_capture_stem("Recording");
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
    std::fs::copy(&video_path, &dest_video)
        .map_err(|e| format!("Failed to save video file: {e}"))?;

    let mut saved_audio: Option<String> = None;
    if let Some(ref src_audio) = separate_audio_path {
        let src_p = Path::new(src_audio);
        if src_p.is_file() {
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
    }

    if let Ok(mgr) = StagingManager::default_dir() {
        let _ = mgr.remove_staged_file(Path::new(&video_path));
        if let Some(ref src_audio) = separate_audio_path {
            let _ = mgr.remove_staged_file(Path::new(src_audio));
        }
    }

    Ok(Some(serde_json::json!({
        "video_path": dest_video.display().to_string(),
        "audio_path": saved_audio,
    })))
}

#[tauri::command]
fn show_portrait_guide(
    app: AppHandle,
    state: State<'_, AppState>,
    display_id: u32,
    offset_ratio: f64,
) -> Result<(), String> {
    let displays = state.backend.list_displays().map_err(|e| e.to_string())?;
    let d = displays
        .into_iter()
        .find(|d| d.id == display_id)
        .ok_or_else(|| format!("Display {display_id} not found"))?;

    let crop = dual_mode_portrait_crop(
        d.logical_bounds.width,
        d.logical_bounds.height,
        offset_ratio,
    );
    let gx = (d.logical_bounds.x + crop.x) as f64;
    let gy = (d.logical_bounds.y + crop.y) as f64;
    let gw = crop.width as f64;
    let gh = crop.height as f64;

    if let Some(existing) = app.get_webview_window("guide") {
        let _ = existing.set_position(tauri::LogicalPosition::new(gx, gy));
        let _ = existing.set_size(tauri::LogicalSize::new(gw, gh));
        return Ok(());
    }

    let url = WebviewUrl::App(PathBuf::from("index.html?mode=guide"));
    let win = WebviewWindowBuilder::new(&app, "guide", url)
        .title("9:16 Safe Zone")
        .position(gx, gy)
        .inner_size(gw, gh)
        .decorations(false)
        .always_on_top(true)
        .resizable(false)
        .skip_taskbar(true)
        .focused(false)
        .build()
        .map_err(|e| format!("Failed to open portrait guide: {e}"))?;

    let _ = win.set_ignore_cursor_events(true);
    configure_macos_guide_window(&win);
    Ok(())
}

#[tauri::command]
fn hide_portrait_guide(app: AppHandle) -> Result<(), String> {
    close_guide_window(&app);
    Ok(())
}

#[tauri::command]
async fn export_dual_dialog(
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
    let (default_dir, stem) = {
        let settings = state.settings.lock().map_err(|e| e.to_string())?;
        let dir = resolve_existing_dir(settings.default_save_dir.as_deref());
        let stem = default_capture_stem("DualRecording");
        (dir, stem)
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
    let desktop_out = dir.join(format!("{stem}_desktop.mp4"));
    let mobile_out = dir.join(format!("{stem}_mobile.mp4"));

    let req = DualExportRequest {
        master_path: master_path.clone(),
        separate_audio_path: separate_audio_path.clone(),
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
    };

    let mut result = tauri::async_runtime::spawn_blocking(move || export_dual_outputs(&req))
        .await
        .map_err(|e| format!("Export task failed: {e}"))?
        .map_err(|e| e.to_string())?;

    if let Some(ref src_audio) = separate_audio_path {
        let src_p = Path::new(src_audio);
        if src_p.is_file() {
            let ext = src_p
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("m4a");
            let dest_audio = dir.join(format!("{stem}_audio.{ext}"));
            std::fs::copy(src_p, &dest_audio)
                .map_err(|e| format!("Videos exported, but failed to save separate audio: {e}"))?;
            result.audio_path = Some(dest_audio.display().to_string());
        }
    }

    if let Ok(mgr) = StagingManager::default_dir() {
        let _ = mgr.remove_staged_file(Path::new(&master_path));
        if let Some(ref src_audio) = separate_audio_path {
            let _ = mgr.remove_staged_file(Path::new(src_audio));
        }
    }

    Ok(Some(result))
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
        frozen_windows: Mutex::new(Vec::new()),
        active_capture_id: Mutex::new(None),
        capture_metas: Mutex::new(VecDeque::new()),
        capture_pngs: Mutex::new(HashMap::new()),
        #[cfg(target_os = "macos")]
        active_recording: Mutex::new(None),
        preview_video_path: Mutex::new(None),
        settings: Mutex::new(initial_settings.clone()),
        hotkey_warning: Mutex::new(None),
    };

    tauri::Builder::default()
        .register_uri_scheme_protocol("lsrframe", |ctx, req| {
            let app = ctx.app_handle();
            let state = app.state::<AppState>();
            let path = req.uri().path();

            // HTTP Range-capable video preview for Dual Review & Save
            if path == "/staging-video" {
                let maybe_path = state.preview_video_path.lock().ok().and_then(|g| g.clone());
                if let Some(vpath) = maybe_path {
                    if let Ok(data) = std::fs::read(&vpath) {
                        let total = data.len();
                        if let Some(range_hdr) = req
                            .headers()
                            .get("range")
                            .and_then(|v| v.to_str().ok())
                        {
                            if let Some(spec) = range_hdr.strip_prefix("bytes=") {
                                let parts: Vec<&str> = spec.split('-').collect();
                                let start = parts
                                    .first()
                                    .and_then(|s| s.parse::<usize>().ok())
                                    .unwrap_or(0)
                                    .min(total.saturating_sub(1));
                                let end = parts
                                    .get(1)
                                    .and_then(|s| s.parse::<usize>().ok())
                                    .unwrap_or(total.saturating_sub(1))
                                    .min(total.saturating_sub(1));
                                let slice = if start <= end && total > 0 {
                                    data[start..=end].to_vec()
                                } else {
                                    Vec::new()
                                };
                                return tauri::http::Response::builder()
                                    .status(206)
                                    .header("Content-Type", "video/mp4")
                                    .header("Accept-Ranges", "bytes")
                                    .header(
                                        "Content-Range",
                                        format!("bytes {start}-{end}/{total}"),
                                    )
                                    .header("Access-Control-Allow-Origin", "*")
                                    .body(slice)
                                    .unwrap();
                            }
                        }
                        return tauri::http::Response::builder()
                            .status(200)
                            .header("Content-Type", "video/mp4")
                            .header("Accept-Ranges", "bytes")
                            .header("Access-Control-Allow-Origin", "*")
                            .body(data)
                            .unwrap();
                    }
                }
                return tauri::http::Response::builder()
                    .status(404)
                    .header("Content-Type", "text/plain")
                    .header("Access-Control-Allow-Origin", "*")
                    .body(b"preview video not found".to_vec())
                    .unwrap();
            }

            let png_bytes: Option<Vec<u8>> = if path == "/active" {
                let active_id = state.active_capture_id.lock().ok().and_then(|g| g.clone());
                active_id.and_then(|id| {
                    state
                        .capture_pngs
                        .lock()
                        .ok()
                        .and_then(|g| g.get(&id).cloned())
                })
            } else if let Some(id) = path.strip_prefix("/capture/") {
                state
                    .capture_pngs
                    .lock()
                    .ok()
                    .and_then(|g| g.get(id).cloned())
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
            let show_item = MenuItem::with_id(app, "show_studio", "Open LazyScreenRecorder", true, None::<&str>)?;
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
            get_overlay_windows,
            cancel_snip,
            get_overlay_frame_png,
            commit_region_snip,
            capture_fullscreen_snip,
            load_image_file,
            get_active_capture_png,
            copy_png_to_clipboard,
            save_png_dialog,
            save_settings,
            list_audio_inputs,
            get_presets_for_display,
            list_orphaned_recordings,
            discard_staged_recording,
            start_recording,
            pause_recording,
            resume_recording,
            stop_recording,
            save_recording_dialog,
            show_portrait_guide,
            hide_portrait_guide,
            export_dual_dialog,
        ])
        .run(tauri::generate_context!())
        .expect("error while running LazyScreenRecorder");
}
