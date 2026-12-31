use std::collections::{HashMap, VecDeque};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

mod mcp_control;

use lsr_capture::{CaptureFrame, PermissionStatus};
use lsr_core::geometry::{dual_mode_portrait_crop, DisplayInfo, Rect, WindowInfo};
use lsr_core::presets::{presets_for_source, QualityPreset};
use lsr_core::settings::{
    default_settings_path, load_settings_from, save_settings_to, AppSettings,
};
use lsr_core::{default_capture_stem, sanitize_filename_stem};
use lsr_media::{
    export_dual_outputs, list_audio_inputs as media_list_audio_inputs, motion_sidecar_path,
    probe_baseline_encoders, AudioInputDevice, CompletedRecording, DualExportRequest,
    DualExportResult, EncoderCapability, OrphanedRecording, RecordingConfig, StagingManager,
};
use lsr_services::{
    service_status, CaptureService, RecordingOrigin, RecordingService, ServiceStatus,
};
use serde::{Deserialize, Serialize};
use tauri::ipc::Response;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

const MAX_RECENT_CAPTURES: usize = 30;
const MAX_DROPPED_IMAGE_BYTES: u64 = 50 * 1024 * 1024;
const RECENT_CACHE_VERSION: u32 = 1;

static CAPTURE_SEQ: AtomicU64 = AtomicU64::new(1);
static SNIP_SEQ: AtomicU64 = AtomicU64::new(1);
#[cfg(target_os = "macos")]
static THUMB_SEQ: AtomicU64 = AtomicU64::new(1);

fn next_capture_id() -> String {
    let n = CAPTURE_SEQ.fetch_add(1, Ordering::Relaxed);
    let millis = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    format!("cap-{millis:x}-{n}")
}

struct AppState {
    capture: Arc<CaptureService>,
    frozen_displays: Mutex<HashMap<u32, CaptureFrame>>,
    frozen_pngs: Mutex<HashMap<u32, Vec<u8>>>,
    frozen_windows: Mutex<Vec<WindowInfo>>,
    active_capture_id: Mutex<Option<String>>,
    snip_active: AtomicBool,
    capture_metas: Mutex<VecDeque<CaptureMeta>>,
    capture_pngs: Mutex<HashMap<String, Vec<u8>>>,
    recording: Arc<RecordingService>,
    mic_monitor: Mutex<Option<lsr_media::ActivePlatformMicMonitor>>,
    preview_video_path: Mutex<Option<PathBuf>>,
    player_video_path: Mutex<Option<PathBuf>>,
    video_thumbnails: Mutex<HashMap<String, Vec<u8>>>,
    record_preview_pngs: Mutex<HashMap<u32, Vec<u8>>>,
    settings: Mutex<AppSettings>,
    hotkey_warning: Mutex<Option<String>>,
    mcp: Arc<Mutex<lsr_mcp::McpRuntime>>,
    mcp_server: Mutex<Option<Arc<lsr_mcp::ServerHandle>>>,
    mcp_audit_cache: Mutex<Vec<lsr_mcp::AuditEntry>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CaptureMeta {
    id: String,
    label: String,
    width: u32,
    height: u32,
    scale_factor: f64,
    display_id: u32,
    source_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct RecentCacheEntry {
    meta: CaptureMeta,
    file: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct RecentCacheIndex {
    version: u32,
    entries: Vec<RecentCacheEntry>,
}

fn recent_cache_dir() -> Option<PathBuf> {
    dirs::cache_dir().map(|base| base.join("LazyScreenRecorder").join("recent"))
}

fn recent_cache_file_name(id: &str) -> Option<String> {
    if id.is_empty()
        || id.len() > 80
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return None;
    }
    Some(format!("{id}.png"))
}

fn load_recent_capture_cache() -> (VecDeque<CaptureMeta>, HashMap<String, Vec<u8>>) {
    let Some(dir) = recent_cache_dir() else {
        return (VecDeque::new(), HashMap::new());
    };
    let Ok(raw) = std::fs::read_to_string(dir.join("index.json")) else {
        return (VecDeque::new(), HashMap::new());
    };
    let Ok(index) = serde_json::from_str::<RecentCacheIndex>(&raw) else {
        return (VecDeque::new(), HashMap::new());
    };
    if index.version != RECENT_CACHE_VERSION {
        return (VecDeque::new(), HashMap::new());
    }
    let mut metas = VecDeque::new();
    let mut pngs = HashMap::new();
    for entry in index.entries.into_iter().take(MAX_RECENT_CAPTURES) {
        let Some(file_name) = recent_cache_file_name(&entry.meta.id) else {
            continue;
        };
        if entry.file != file_name {
            continue;
        }
        let Ok(bytes) = std::fs::read(dir.join(&file_name)) else {
            continue;
        };
        if bytes.is_empty() {
            continue;
        }
        pngs.insert(entry.meta.id.clone(), bytes);
        metas.push_back(entry.meta);
    }
    (metas, pngs)
}

fn save_recent_cache_png(meta: &CaptureMeta, png_bytes: &[u8]) {
    let Some(dir) = recent_cache_dir() else {
        return;
    };
    let Some(file_name) = recent_cache_file_name(&meta.id) else {
        return;
    };
    if std::fs::create_dir_all(&dir).is_ok() {
        let _ = std::fs::write(dir.join(file_name), png_bytes);
    }
}

fn remove_recent_cache_png(id: &str) {
    let Some(dir) = recent_cache_dir() else {
        return;
    };
    let Some(file_name) = recent_cache_file_name(id) else {
        return;
    };
    let _ = std::fs::remove_file(dir.join(file_name));
}

fn persist_recent_cache_index(state: &AppState) {
    let Some(dir) = recent_cache_dir() else {
        return;
    };
    let entries: Vec<RecentCacheEntry> = {
        let Ok(metas) = state.capture_metas.lock() else {
            return;
        };
        metas
            .iter()
            .filter_map(|meta| {
                recent_cache_file_name(&meta.id).map(|file| RecentCacheEntry {
                    meta: meta.clone(),
                    file,
                })
            })
            .collect()
    };
    let index = RecentCacheIndex {
        version: RECENT_CACHE_VERSION,
        entries,
    };
    if let Ok(json) = serde_json::to_vec_pretty(&index) {
        if std::fs::create_dir_all(&dir).is_ok() {
            let _ = std::fs::write(dir.join("index.json"), json);
        }
    }
}

#[derive(Debug, Clone, Serialize)]
struct CaptureLibraryState {
    active_capture: Option<CaptureMeta>,
    recent_captures: Vec<CaptureMeta>,
}

#[derive(Debug, Clone, Serialize)]
struct BootstrapState {
    app_version: String,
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
    save_recent_cache_png(&meta, &png_bytes);
    let mut evicted_ids = Vec::new();
    {
        let mut pngs = state.capture_pngs.lock().map_err(|e| e.to_string())?;
        let mut metas = state.capture_metas.lock().map_err(|e| e.to_string())?;

        pngs.insert(id.clone(), png_bytes);
        metas.push_front(meta);

        while metas.len() > MAX_RECENT_CAPTURES {
            if let Some(evicted) = metas.pop_back() {
                pngs.remove(&evicted.id);
                evicted_ids.push(evicted.id);
            }
        }
    }
    {
        let mut active = state.active_capture_id.lock().map_err(|e| e.to_string())?;
        *active = Some(id);
    }
    for evicted_id in evicted_ids {
        remove_recent_cache_png(&evicted_id);
    }
    persist_recent_cache_index(state);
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

fn clear_frozen_frames(state: &AppState) {
    if let Ok(mut guard) = state.frozen_displays.lock() {
        guard.clear();
    }
    if let Ok(mut guard) = state.frozen_pngs.lock() {
        guard.clear();
    }
    if let Ok(mut guard) = state.frozen_windows.lock() {
        guard.clear();
    }
}

fn begin_snip(state: &AppState) -> bool {
    state
        .snip_active
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_ok()
}

fn end_snip(app: &AppHandle) {
    let state = app.state::<AppState>();
    state.snip_active.store(false, Ordering::SeqCst);
}

fn hide_main_for_capture(app: &AppHandle) {
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.hide();
    }
    for _ in 0..30 {
        let visible = app
            .get_webview_window("main")
            .and_then(|win| win.is_visible().ok())
            .unwrap_or(false);
        if !visible {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(15));
    }
    std::thread::sleep(std::time::Duration::from_millis(220));
}

fn run_on_main_thread_sync<T, F>(app: &AppHandle, f: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> T + Send + 'static,
{
    let (tx, rx) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(f());
    })
    .map_err(|e| e.to_string())?;
    rx.recv().map_err(|e| e.to_string())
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

fn close_countdown_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("countdown") {
        let _ = win.close();
    }
}

fn close_region_picker_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("region-picker") {
        let _ = win.close();
    }
}

fn close_quick_menu_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("quick-menu") {
        let _ = win.close();
    }
}

fn show_quick_menu(app: &AppHandle) -> Result<(), String> {
    close_quick_menu_window(app);
    let state = app.state::<AppState>();
    let displays = state.capture.list_displays().unwrap_or_default();
    let primary = displays
        .iter()
        .find(|d| d.is_primary)
        .or_else(|| displays.first());
    let width = 376.0_f64;
    let height = 392.0_f64;
    let (x, y) = primary
        .map(|d| {
            (
                d.logical_bounds.x as f64 + (d.logical_bounds.width as f64 - width).max(0.0) / 2.0,
                d.logical_bounds.y as f64 + (d.logical_bounds.height as f64 - height).max(0.0) / 2.0,
            )
        })
        .unwrap_or((320.0, 200.0));

    let url = WebviewUrl::App(PathBuf::from("index.html?mode=quick-menu"));
    let win = WebviewWindowBuilder::new(app, "quick-menu", url)
        .title("Quick Actions")
        .position(x, y)
        .inner_size(width, height)
        .transparent(true)
        .decorations(false)
        .always_on_top(true)
        .resizable(false)
        .skip_taskbar(true)
        .focused(true)
        .build()
        .map_err(|e| format!("Failed to open Quick Actions: {e}"))?;
    configure_macos_overlay_window(&win);
    let _ = win.set_focus();
    Ok(())
}

fn trigger_quick_record(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    let perms = state.capture.permissions();
    if !perms.screen_recording {
        #[cfg(target_os = "macos")]
        {
            let _ = lsr_capture::macos::request_screen_capture_access();
        }
        let msg = "Screen Recording permission is not active yet. Enable it in System Settings, then try Quick Record again.".to_string();
        focus_main_window(app);
        let _ = app.emit("app-toast", &msg);
        return Err(msg);
    }

    let recording_active = state.recording.is_active();
    if recording_active {
        let _ = app.emit("app-toast", "A recording is already in progress.");
        return Ok(());
    }

    let _ = app.emit("quick-record-request", ());
    Ok(())
}

fn register_global_shortcuts(app: &AppHandle, settings: &AppSettings) -> Option<String> {
    let gs = app.global_shortcut();
    let mut warnings = Vec::new();

    let snip = settings.snip_hotkey.trim().to_string();
    if let Err(err) = gs.on_shortcut(snip.as_str(), |app, _shortcut, event| {
        if event.state == ShortcutState::Pressed {
            if let Err(msg) = trigger_region_snip(app) {
                focus_main_window(app);
                let _ = app.emit("app-toast", msg);
            }
        }
    }) {
        warnings.push(format!(
            "Snip shortcut '{snip}' could not be registered ({err})."
        ));
    }

    let record = settings.record_hotkey.trim().to_string();
    if let Err(err) = gs.on_shortcut(record.as_str(), |app, _shortcut, event| {
        if event.state == ShortcutState::Pressed {
            let _ = trigger_quick_record(app);
        }
    }) {
        warnings.push(format!(
            "Quick Record shortcut '{record}' could not be registered ({err})."
        ));
    }

    let menu = settings.quick_menu_hotkey.trim().to_string();
    if let Err(err) = gs.on_shortcut(menu.as_str(), |app, _shortcut, event| {
        if event.state == ShortcutState::Pressed {
            if let Err(msg) = show_quick_menu(app) {
                let _ = app.emit("app-toast", msg);
            }
        }
    }) {
        warnings.push(format!(
            "Quick Actions shortcut '{menu}' could not be registered ({err})."
        ));
    }

    if warnings.is_empty() {
        None
    } else {
        Some(format!(
            "{} Remap shortcuts in Settings → Shortcuts.",
            warnings.join(" ")
        ))
    }
}

#[tauri::command]
fn close_quick_menu(app: AppHandle) {
    close_quick_menu_window(&app);
}

#[tauri::command]
fn run_quick_action(app: AppHandle, action: String) -> Result<(), String> {
    close_quick_menu_window(&app);
    match action.as_str() {
        "snip_region" => {
            if let Err(msg) = trigger_region_snip(&app) {
                focus_main_window(&app);
                let _ = app.emit("app-toast", &msg);
                return Err(msg);
            }
            Ok(())
        }
        "snip_full" => {
            if let Err(msg) = trigger_fullscreen_snip(&app, None) {
                focus_main_window(&app);
                let _ = app.emit("app-toast", &msg);
                return Err(msg);
            }
            Ok(())
        }
        "quick_record" => trigger_quick_record(&app),
        "open_app" => {
            focus_main_window(&app);
            Ok(())
        }
        "open_settings" => {
            focus_main_window(&app);
            let _ = app.emit("open-settings-request", ());
            Ok(())
        }
        _ => Err("Unknown quick action".into()),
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

#[cfg(target_os = "windows")]
fn exclude_window_from_capture_windows(win: &tauri::WebviewWindow) {
    #[link(name = "user32")]
    extern "system" {
        fn SetWindowDisplayAffinity(hwnd: isize, dw_affinity: u32) -> i32;
    }
    const WDA_EXCLUDEFROMCAPTURE: u32 = 0x0000_0011;
    if let Ok(hwnd) = win.hwnd() {
        unsafe {
            let _ = SetWindowDisplayAffinity(hwnd.0 as isize, WDA_EXCLUDEFROMCAPTURE);
        }
    }
}

#[cfg(not(target_os = "macos"))]
fn configure_macos_overlay_window(win: &tauri::WebviewWindow) {
    #[cfg(target_os = "windows")]
    exclude_window_from_capture_windows(win);
    #[cfg(not(target_os = "windows"))]
    let _ = win;
}

#[cfg(target_os = "macos")]
fn configure_macos_guide_window(win: &tauri::WebviewWindow) {
    use objc2_app_kit::{NSColor, NSWindow, NSWindowCollectionBehavior};

    if let Ok(ns_win_ptr) = win.ns_window() {
        unsafe {
            let ns_win = &*(ns_win_ptr as *const NSWindow);
            ns_win.setLevel(1000);
            ns_win.setOpaque(false);
            ns_win.setBackgroundColor(Some(&NSColor::clearColor()));
            ns_win.setHasShadow(false);
            ns_win.setAlphaValue(0.96);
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
    #[cfg(target_os = "windows")]
    exclude_window_from_capture_windows(win);
}

fn open_pill_window(app: &AppHandle, anchor_x: f64, anchor_y: f64) {
    close_pill_window(app);
    let url = WebviewUrl::App(PathBuf::from("index.html?mode=pill"));
    if let Ok(win) = WebviewWindowBuilder::new(app, "pill", url)
        .title("Recording")
        .inner_size(316.0, 46.0)
        .position(anchor_x, anchor_y)
        .transparent(true)
        .decorations(false)
        .always_on_top(true)
        .resizable(false)
        .skip_taskbar(true)
        .build()
    {
        configure_macos_overlay_window(&win);
    }
}

fn recording_pill_position(
    displays: &[DisplayInfo],
    display_id: u32,
    crop_rect: Option<Rect>,
) -> (f64, f64) {
    let pill_w = 352.0;
    let pill_h = 46.0;
    displays
        .iter()
        .find(|d| d.id == display_id)
        .map(|d| {
            let dx = d.logical_bounds.x as f64;
            let dy = d.logical_bounds.y as f64;
            let dw = d.logical_bounds.width as f64;
            let dh = d.logical_bounds.height as f64;
            if let Some(r) = crop_rect {
                let rx = dx + r.x as f64;
                let ry = dy + r.y as f64;
                let rw = r.width as f64;
                let rh = r.height as f64;
                let below = ry + rh + 12.0;
                let above = ry - pill_h - 12.0;
                let right = rx + rw + 14.0;
                let left = rx - pill_w - 14.0;

                if below + pill_h <= dy + dh - 12.0 {
                    let cx = (rx + (rw - pill_w) / 2.0)
                        .clamp(dx + 12.0, dx + dw - pill_w - 12.0);
                    (cx, below)
                } else if above >= dy + 28.0 {
                    let cx = (rx + (rw - pill_w) / 2.0)
                        .clamp(dx + 12.0, dx + dw - pill_w - 12.0);
                    (cx, above)
                } else if right + pill_w <= dx + dw - 12.0 {
                    (right, (ry + 16.0).max(dy + 36.0))
                } else if left >= dx + 12.0 {
                    (left, (ry + 16.0).max(dy + 36.0))
                } else {
                    (
                        (rx + (rw - pill_w) / 2.0)
                            .clamp(dx + 12.0, dx + dw - pill_w - 12.0),
                        dy + 36.0,
                    )
                }
            } else {
                let cx = dx + (dw - pill_w) / 2.0;
                let cy = dy + dh - pill_h - 24.0;
                (cx, cy)
            }
        })
        .unwrap_or((40.0, 48.0))
}

pub(crate) fn record_preview_path(app: &AppHandle, video_path: &str) {
    let state = app.state::<AppState>();
    if let Ok(mut pv) = state.preview_video_path.lock() {
        *pv = Some(PathBuf::from(video_path));
    };
}

#[cfg(target_os = "macos")]
fn cursor_display_id(displays: &[DisplayInfo]) -> Option<u32> {
    #[repr(C)]
    struct CGPoint {
        x: f64,
        y: f64,
    }
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventCreate(source: *const std::ffi::c_void) -> *mut std::ffi::c_void;
        fn CGEventGetLocation(event: *mut std::ffi::c_void) -> CGPoint;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFRelease(cf: *const std::ffi::c_void);
    }
    let (x, y) = unsafe {
        let event = CGEventCreate(std::ptr::null());
        if event.is_null() {
            return None;
        }
        let point = CGEventGetLocation(event);
        CFRelease(event as *const std::ffi::c_void);
        (point.x, point.y)
    };
    displays
        .iter()
        .find(|d| {
            let b = d.logical_bounds;
            x >= b.x as f64
                && x < (b.x + b.width as i32) as f64
                && y >= b.y as f64
                && y < (b.y + b.height as i32) as f64
        })
        .map(|d| d.id)
}

fn focus_snip_display_id(displays: &[DisplayInfo]) -> Option<u32> {
    #[cfg(target_os = "macos")]
    {
        if let Some(id) = cursor_display_id(displays) {
            return Some(id);
        }
    }
    displays
        .iter()
        .find(|d| d.is_primary)
        .map(|d| d.id)
        .or_else(|| displays.first().map(|d| d.id))
}

fn prepare_region_snip(app: AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    let displays = state
        .capture
        .list_displays()
        .map_err(|e| e.to_string())?;

    if displays.is_empty() {
        return Err("No active displays found".into());
    }

    close_quick_menu_window(&app);
    hide_main_for_capture(&app);

    let windows = state.capture.list_windows().unwrap_or_default();

    let mut frozen = HashMap::new();
    let mut frozen_pngs = HashMap::new();
    for d in &displays {
        let frame = state
            .capture
            .capture_display(d.id)
            .map_err(|e| e.to_string())?;
        let png = frame.to_png_bytes().map_err(|e| e.to_string())?;
        frozen_pngs.insert(d.id, png);
        frozen.insert(d.id, frame);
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

    close_all_overlays(&app);

    let snip_seq = SNIP_SEQ.fetch_add(1, Ordering::Relaxed);
    let focus_display = focus_snip_display_id(&displays);
    let specs: Vec<(u32, String, String, f64, f64, f64, f64)> = displays
        .iter()
        .map(|d| {
            (
                d.id,
                format!("overlay-{}-{snip_seq}", d.id),
                format!(
                    "index.html?mode=overlay&displayId={}&scale={}",
                    d.id, d.scale_factor
                ),
                d.logical_bounds.x as f64,
                d.logical_bounds.y as f64,
                d.logical_bounds.width as f64,
                d.logical_bounds.height as f64,
            )
        })
        .collect();

    let app_main = app.clone();
    run_on_main_thread_sync(&app, move || -> Result<(), String> {
        let mut built: Vec<(u32, tauri::WebviewWindow)> = Vec::new();
        for (display_id, label, url, x, y, width, height) in specs {
            let builder = WebviewWindowBuilder::new(
                &app_main,
                label,
                WebviewUrl::App(PathBuf::from(url)),
            )
            .title("Snip Region")
            .position(x, y)
            .inner_size(width, height)
            .decorations(false)
            .always_on_top(true)
            .resizable(false)
            .skip_taskbar(true);

            match builder.build() {
                Ok(win) => {
                    configure_macos_overlay_window(&win);
                    built.push((display_id, win));
                }
                Err(e) => {
                    for (_, win) in &built {
                        let _ = win.close();
                    }
                    return Err(format!("Failed to open overlay window: {e}"));
                }
            }
        }
        if let Some((_, win)) = built
            .iter()
            .find(|(id, _)| Some(*id) == focus_display)
            .or_else(|| built.first())
        {
            let _ = win.set_focus();
        }
        Ok(())
    })??;
    Ok(())
}

fn trigger_region_snip(app: &AppHandle) -> Result<(), String> {    let state = app.state::<AppState>();
    let perms = state.capture.permissions();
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

    if !begin_snip(&state) {
        return Ok(());
    }

    let app_handle = app.clone();
    std::thread::spawn(move || {
        if let Err(msg) = prepare_region_snip(app_handle.clone()) {
            end_snip(&app_handle);
            clear_frozen_frames(&app_handle.state::<AppState>());
            close_all_overlays(&app_handle);
            focus_main_window(&app_handle);
            let _ = app_handle.emit("app-toast", msg);
        }
    });

    Ok(())
}

#[tauri::command]
fn get_bootstrap_state(state: State<'_, AppState>) -> Result<BootstrapState, String> {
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
fn get_permissions(state: State<'_, AppState>) -> PermissionStatus {
    state.capture.permissions()
}

#[tauri::command]
fn get_service_status(state: State<'_, AppState>) -> ServiceStatus {
    service_status(&state.capture, &state.recording)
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
    clear_frozen_frames(&state);
    end_snip(&app);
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

fn commit_region_snip_blocking(
    app: AppHandle,
    display_id: u32,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    label: Option<String>,
) -> Result<CaptureMeta, String> {
    let state = app.state::<AppState>();
    let displays = state.capture.list_displays().map_err(|e| e.to_string())?;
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
        source_path: None,
    };

    store_capture(&state, meta.clone(), png_bytes)?;

    end_snip(&app);
    close_all_overlays(&app);
    focus_main_window(&app);
    let _ = app.emit("snip-ready", &meta);
    Ok(meta)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn commit_region_snip(
    app: AppHandle,
    display_id: u32,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    label: Option<String>,
) -> Result<CaptureMeta, String> {
    tauri::async_runtime::spawn_blocking(move || {
        commit_region_snip_blocking(app, display_id, x, y, width, height, label)
    })
    .await
    .map_err(|e| format!("Snip task failed: {e}"))?
}

fn perform_fullscreen_snip(app: AppHandle, display_id: Option<u32>) -> Result<CaptureMeta, String> {
    let state = app.state::<AppState>();
    let displays = state.capture.list_displays().map_err(|e| e.to_string())?;
    let target = display_id
        .or_else(|| displays.iter().find(|d| d.is_primary).map(|d| d.id))
        .or_else(|| displays.first().map(|d| d.id))
        .ok_or_else(|| "No active displays found".to_string())?;

    close_quick_menu_window(&app);
    hide_main_for_capture(&app);

    let frame = state
        .capture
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
        source_path: None,
    };

    store_capture(&state, meta.clone(), png_bytes)?;

    end_snip(&app);
    focus_main_window(&app);
    let _ = app.emit("snip-ready", &meta);
    Ok(meta)
}

fn trigger_fullscreen_snip(app: &AppHandle, display_id: Option<u32>) -> Result<(), String> {
    let state = app.state::<AppState>();
    let perms = state.capture.permissions();
    if !perms.screen_recording {
        #[cfg(target_os = "macos")]
        {
            let _ = lsr_capture::macos::request_screen_capture_access();
        }
        return Err("Screen Recording permission is not active yet.".into());
    }

    if !begin_snip(&state) {
        return Ok(());
    }

    let app_handle = app.clone();
    std::thread::spawn(move || {
        if let Err(msg) = perform_fullscreen_snip(app_handle.clone(), display_id) {
            end_snip(&app_handle);
            focus_main_window(&app_handle);
            let _ = app_handle.emit("app-toast", msg);
        }
    });

    Ok(())
}

#[tauri::command]
fn capture_fullscreen_snip(
    app: AppHandle,
    display_id: Option<u32>,
) -> Result<(), String> {
    trigger_fullscreen_snip(&app, display_id)
}

fn load_image_file_blocking(app: &AppHandle, path: String) -> Result<CaptureMeta, String> {
    let state = app.state::<AppState>();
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
        source_path: Some(
            std::fs::canonicalize(&file_path)
                .unwrap_or(file_path)
                .display()
                .to_string(),
        ),
    };
    store_capture(&state, meta.clone(), png_bytes)?;
    Ok(meta)
}

#[tauri::command]
async fn load_image_file(app: AppHandle, path: String) -> Result<CaptureMeta, String> {
    tauri::async_runtime::spawn_blocking(move || load_image_file_blocking(&app, path))
        .await
        .map_err(|e| format!("Image load failed: {e}"))?
}

#[tauri::command]
async fn pick_image_file(window: tauri::Window) -> Result<Option<String>, String> {
    let file = rfd::AsyncFileDialog::new()
        .set_parent(&window)
        .add_filter("Images", &["png", "jpg", "jpeg", "webp"])
        .pick_file()
        .await;
    Ok(file.map(|handle| handle.path().display().to_string()))
}

#[tauri::command]
fn overwrite_image_file(
    state: State<'_, AppState>,
    path: String,
    bytes: Vec<u8>,
) -> Result<String, String> {
    if bytes.len() as u64 > MAX_DROPPED_IMAGE_BYTES {
        return Err("Image payload exceeds 50 MB limit".into());
    }
    let target = PathBuf::from(&path);
    let ext = target
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if !matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp") {
        return Err("Original file is not a supported image format".into());
    }
    if !target.is_file() {
        return Err("Original image file no longer exists on disk".into());
    }
    let canon_target =
        std::fs::canonicalize(&target).map_err(|e| format!("Invalid image path: {e}"))?;
    let allowed = state
        .capture_metas
        .lock()
        .map_err(|e| e.to_string())?
        .iter()
        .filter_map(|m| m.source_path.as_deref())
        .filter_map(|p| std::fs::canonicalize(p).ok())
        .any(|p| p == canon_target);
    if !allowed {
        return Err("Refusing to overwrite an image that was not opened in this session".into());
    }
    std::fs::write(&canon_target, &bytes)
        .map_err(|e| format!("Failed to update original image: {e}"))?;
    Ok(canon_target.display().to_string())
}

#[tauri::command]
fn set_capture_source_path(
    state: State<'_, AppState>,
    id: String,
    path: String,
) -> Result<(), String> {
    {
        let mut metas = state.capture_metas.lock().map_err(|e| e.to_string())?;
        if let Some(meta) = metas.iter_mut().find(|m| m.id == id) {
            meta.source_path = Some(path);
        }
    }
    persist_recent_cache_index(&state);
    Ok(())
}

#[tauri::command]
fn get_hotkey_warning(state: State<'_, AppState>) -> Result<Option<String>, String> {
    state
        .hotkey_warning
        .lock()
        .map_err(|e| e.to_string())
        .map(|g| g.clone())
}

#[tauri::command]
fn delete_capture(state: State<'_, AppState>, id: String) -> Result<CaptureLibraryState, String> {
    let recent_captures: Vec<CaptureMeta> = {
        let mut pngs = state.capture_pngs.lock().map_err(|e| e.to_string())?;
        let mut metas = state.capture_metas.lock().map_err(|e| e.to_string())?;
        metas.retain(|m| m.id != id);
        pngs.remove(&id);
        metas.iter().cloned().collect()
    };
    let mut active_id = state
        .active_capture_id
        .lock()
        .map_err(|e| e.to_string())?;
    if active_id.as_deref() == Some(id.as_str()) {
        *active_id = recent_captures.first().map(|c| c.id.clone());
    }
    let active_capture = active_id
        .as_ref()
        .and_then(|aid| recent_captures.iter().find(|c| &c.id == aid).cloned())
        .or_else(|| recent_captures.first().cloned());
    drop(active_id);
    remove_recent_cache_png(&id);
    persist_recent_cache_index(&state);
    Ok(CaptureLibraryState {
        active_capture,
        recent_captures,
    })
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
fn copy_text_to_clipboard(text: String) -> Result<(), String> {
    let mut clipboard =
        arboard::Clipboard::new().map_err(|e| format!("Clipboard unavailable: {e}"))?;
    clipboard
        .set_text(text)
        .map_err(|e| format!("Failed to copy to clipboard: {e}"))
}

#[tauri::command]
async fn save_image_dialog(
    window: tauri::Window,
    state: State<'_, AppState>,
    bytes: Vec<u8>,
    format: String,
    prefix: Option<String>,
) -> Result<Option<String>, String> {
    let ext = match format.to_ascii_lowercase().as_str() {
        "webp" => "webp",
        "jpg" | "jpeg" => "jpg",
        _ => "png",
    };
    let filter_name = match ext {
        "webp" => "WebP Image",
        "jpg" => "JPEG Image",
        _ => "PNG Image",
    };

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
        .set_file_name(format!("{stem}.{ext}"))
        .add_filter(filter_name, &[ext])
        .save_file()
        .await;

    let Some(handle) = file else {
        return Ok(None);
    };

    let path = handle.path().to_path_buf();
    ensure_safe_extension(&path)?;
    std::fs::write(&path, &bytes).map_err(|e| format!("Failed to save image: {e}"))?;
    Ok(Some(path.display().to_string()))
}

#[tauri::command]
async fn pick_save_directory(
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
fn open_external_url(url: String) -> Result<(), String> {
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
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if !matches!(
        ext.as_str(),
        "png" | "jpg" | "jpeg" | "webp" | "mp4" | "m4a" | "wav"
    ) {
        return Err(format!("Unsupported output file extension '.{ext}'"));
    }
    Ok(())
}

#[tauri::command]
async fn save_settings(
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

#[tauri::command]
fn get_mcp_state(state: State<'_, AppState>) -> Result<lsr_mcp::McpStateSnapshot, String> {
    let runtime = state.mcp.lock().map_err(|e| e.to_string())?;
    Ok(runtime.snapshot())
}

fn set_mcp_enabled_impl(
    app: &AppHandle,
    state: &AppState,
    enabled: bool,
) -> Result<lsr_mcp::McpStateSnapshot, String> {
    if !enabled {
        let handle = {
            let mut guard = state.mcp_server.lock().map_err(|e| e.to_string())?;
            guard.take()
        };
        if let Some(handle) = handle {
            handle.stop();
            if let Ok(mut cache) = state.mcp_audit_cache.lock() {
                *cache = handle.audit_entries();
            }
        }
        let mut runtime = state.mcp.lock().map_err(|e| e.to_string())?;
        runtime.set_enabled(false).map_err(|e| e.to_string())?;
        return Ok(runtime.snapshot());
    }

    #[cfg(any(unix, windows))]
    {
        let already_running = {
            let guard = state.mcp_server.lock().map_err(|e| e.to_string())?;
            guard
                .as_ref()
                .map(|handle| handle.is_running())
                .unwrap_or(false)
        };
        if already_running {
            let runtime = state.mcp.lock().map_err(|e| e.to_string())?;
            return Ok(runtime.snapshot());
        }
        {
            let mut runtime = state.mcp.lock().map_err(|e| e.to_string())?;
            runtime.set_enabled(true).map_err(|e| e.to_string())?;
        }
        let socket_path = lsr_mcp::default_socket_path().map_err(|e| e.to_string())?;
        let expected_bridge = mcp_bridge_path()
            .ok_or_else(|| "Could not resolve the bundled MCP bridge path.".to_string())?;
        let executor = Arc::new(mcp_control::DesktopToolExecutor::new(
            Arc::clone(&state.capture),
            Arc::clone(&state.recording),
            app.clone(),
        ));
        let verifier = Arc::new(lsr_mcp::SystemPeerVerifier::new(
            expected_bridge,
            "lsr-mcp",
        ));
        let app_for_change = app.clone();
        let on_change = Arc::new(move || {
            let app_handle = app_for_change.clone();
            let _ = app_for_change.run_on_main_thread(move || {
                let _ = app_handle.emit("mcp-state-changed", ());
                refresh_mcp_tray(&app_handle);
                focus_main_if_pending_approval(&app_handle);
            });
        });
        let config = lsr_mcp::ServerConfig::new(socket_path);
        let started = lsr_mcp::ControlServer::start(
            config,
            Arc::clone(&state.mcp),
            executor,
            verifier,
            Some(on_change),
        );
        match started {
            Ok(handle) => {
                *state.mcp_server.lock().map_err(|e| e.to_string())? = Some(Arc::new(handle));
            }
            Err(err) => {
                let mut runtime = state.mcp.lock().map_err(|e| e.to_string())?;
                let _ = runtime.set_enabled(false);
                return Err(err.to_string());
            }
        }
        let snapshot = state
            .mcp
            .lock()
            .map_err(|e| e.to_string())?
            .snapshot();
        refresh_mcp_tray(app);
        Ok(snapshot)
    }

    #[cfg(not(any(unix, windows)))]
    {
        let _ = (app, state);
        Err("Local MCP control server is not supported on this platform yet.".into())
    }
}

#[tauri::command]
fn set_mcp_enabled(
    app: AppHandle,
    state: State<'_, AppState>,
    enabled: bool,
) -> Result<lsr_mcp::McpStateSnapshot, String> {
    let result = set_mcp_enabled_impl(&app, &state, enabled);
    refresh_mcp_tray(&app);
    result
}

fn mcp_bridge_path() -> Option<PathBuf> {
    let name = if cfg!(target_os = "windows") {
        "lsr-mcp.exe"
    } else {
        "lsr-mcp"
    };
    std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.join(name)))
}

#[derive(Serialize)]
struct McpSetupInfo {
    bridge_path: String,
    socket_path: String,
    app_version: String,
}

#[tauri::command]
fn get_mcp_setup_info(_app: AppHandle) -> Result<McpSetupInfo, String> {
    let bridge_path = mcp_bridge_path()
        .ok_or_else(|| "Could not resolve the bundled MCP bridge path.".to_string())?;
    let socket_path = lsr_mcp::default_socket_path().map_err(|e| e.to_string())?;
    Ok(McpSetupInfo {
        bridge_path: bridge_path.display().to_string(),
        socket_path: lsr_mcp::endpoint_display(&socket_path),
        app_version: lsr_core::APP_VERSION.to_string(),
    })
}

fn focus_main_if_pending_approval(app: &AppHandle) {
    let handle = app
        .state::<AppState>()
        .mcp_server
        .lock()
        .ok()
        .and_then(|guard| guard.clone());
    if let Some(handle) = handle {
        if !handle.pending_approvals().is_empty() {
            focus_main_window(app);
        }
    }
}

pub(crate) fn refresh_mcp_tray(app: &AppHandle) {
    let Some(tray) = app.tray_by_id("main-tray") else {
        return;
    };
    let state = app.state::<AppState>();
    let enabled = state
        .mcp
        .lock()
        .map(|runtime| runtime.snapshot().enabled)
        .unwrap_or(false);
    let server_handle = state
        .mcp_server
        .lock()
        .ok()
        .and_then(|guard| guard.clone());
    let (running, pending, labels) = server_handle
        .map(|handle| {
            let status = handle.status();
            (status.running, status.pending_approvals, status.connected_labels)
        })
        .unwrap_or((false, 0, Vec::new()));
    let recording = state.recording.snapshot();
    let agent_owner = match recording.origin {
        Some(RecordingOrigin::Agent { token_id, .. }) if recording.active => Some(token_id),
        _ => None,
    };
    let agent_recording = agent_owner.is_some();
    let agent_label = agent_owner.and_then(|token_id| {
        state.mcp.lock().ok().and_then(|runtime| {
            runtime
                .snapshot()
                .tokens
                .into_iter()
                .find(|token| token.id == token_id)
                .map(|token| token.label)
        })
    });
    let status_text = if agent_recording {
        match agent_label {
            Some(label) => format!("MCP: Agent recording ({label})"),
            None => "MCP: Agent recording active".into(),
        }
    } else if !enabled {
        "MCP: Off".into()
    } else if !labels.is_empty() {
        format!("MCP: Connected ({})", labels.join(", "))
    } else if pending > 0 {
        format!("MCP: Approval needed ({pending})")
    } else {
        "MCP: Waiting for client".into()
    };
    let disable_enabled = enabled || running || agent_recording;
    let stop_agent_enabled = agent_recording;
    let menu = (|| -> tauri::Result<_> {
        let snip_item =
            MenuItem::with_id(app, "snip_region", "New Region Snip", true, None::<&str>)?;
        let full_item =
            MenuItem::with_id(app, "snip_full", "Full Screen Snip", true, None::<&str>)?;
        let record_item =
            MenuItem::with_id(app, "quick_record", "Quick Record Region", true, None::<&str>)?;
        let quick_menu_item =
            MenuItem::with_id(app, "quick_menu", "Quick Actions Menu", true, None::<&str>)?;
        let show_item = MenuItem::with_id(
            app,
            "show_studio",
            "Open LazyScreenRecorder",
            true,
            None::<&str>,
        )?;
        let mcp_status_item = MenuItem::with_id(
            app,
            "mcp_status",
            &status_text,
            false,
            None::<&str>,
        )?;
        let mcp_disable_item = MenuItem::with_id(
            app,
            "mcp_disable",
            "Disable MCP / Stop Agent Sessions",
            disable_enabled,
            None::<&str>,
        )?;
        let mcp_stop_agent_item = MenuItem::with_id(
            app,
            "mcp_stop_agent",
            "Stop Agent Recording",
            stop_agent_enabled,
            None::<&str>,
        )?;
        let mcp_open_item = MenuItem::with_id(
            app,
            "mcp_open_settings",
            "MCP Settings...",
            true,
            None::<&str>,
        )?;
        let quit_item =
            MenuItem::with_id(app, "quit", "Quit LazyScreenRecorder", true, None::<&str>)?;
        Menu::with_items(
            app,
            &[
                &snip_item,
                &full_item,
                &record_item,
                &quick_menu_item,
                &show_item,
                &mcp_status_item,
                &mcp_disable_item,
                &mcp_stop_agent_item,
                &mcp_open_item,
                &quit_item,
            ],
        )
    })();
    if let Ok(menu) = menu {
        let _ = tray.set_menu(Some(menu));
    }
    let _ = tray.set_tooltip(Some(format!("LazyScreenRecorder - {status_text}")));
    let _ = tray.set_title(if agent_recording {
        Some("MCP REC")
    } else if !labels.is_empty() {
        Some("MCP")
    } else {
        None::<&str>
    });
}

#[tauri::command]
fn get_mcp_server_status(state: State<'_, AppState>) -> Result<lsr_mcp::ServerStatus, String> {
    let handle = state
        .mcp_server
        .lock()
        .map_err(|e| e.to_string())?
        .clone();
    if let Some(handle) = handle {
        Ok(handle.status())
    } else {
        Ok(lsr_mcp::ServerStatus {
            running: false,
            socket_path: None,
            active_sessions: 0,
            pending_approvals: 0,
            connected_labels: Vec::new(),
        })
    }
}

#[tauri::command]
fn get_mcp_pending_approvals(
    state: State<'_, AppState>,
) -> Result<Vec<lsr_mcp::PendingApprovalInfo>, String> {
    let handle = state
        .mcp_server
        .lock()
        .map_err(|e| e.to_string())?
        .clone();
    Ok(handle
        .map(|handle| handle.pending_approvals())
        .unwrap_or_default())
}

#[tauri::command]
fn resolve_mcp_approval(
    state: State<'_, AppState>,
    id: u64,
    approve: bool,
) -> Result<bool, String> {
    let handle = state
        .mcp_server
        .lock()
        .map_err(|e| e.to_string())?
        .clone();
    Ok(handle
        .map(|handle| handle.resolve_approval(id, approve))
        .unwrap_or(false))
}

#[tauri::command]
fn get_mcp_audit_log(state: State<'_, AppState>) -> Result<Vec<lsr_mcp::AuditEntry>, String> {
    let handle = state
        .mcp_server
        .lock()
        .map_err(|e| e.to_string())?
        .clone();
    if let Some(handle) = handle {
        Ok(handle.audit_entries())
    } else {
        Ok(state
            .mcp_audit_cache
            .lock()
            .map(|cache| cache.clone())
            .unwrap_or_default())
    }
}

#[tauri::command]
fn clear_mcp_audit_log(state: State<'_, AppState>) -> Result<(), String> {
    let handle = state
        .mcp_server
        .lock()
        .map_err(|e| e.to_string())?
        .clone();
    if let Some(handle) = handle {
        handle.clear_audit();
    }
    if let Ok(mut cache) = state.mcp_audit_cache.lock() {
        cache.clear();
    }
    Ok(())
}

#[tauri::command]
fn create_mcp_token(
    state: State<'_, AppState>,
    params: lsr_mcp::CreateTokenParams,
) -> Result<lsr_mcp::CreatedToken, String> {
    let mut runtime = state.mcp.lock().map_err(|e| e.to_string())?;
    runtime.create_token(params).map_err(|e| e.to_string())
}

#[tauri::command]
fn rotate_mcp_token(
    state: State<'_, AppState>,
    token_id: String,
) -> Result<lsr_mcp::CreatedToken, String> {
    let created = {
        let mut runtime = state.mcp.lock().map_err(|e| e.to_string())?;
        runtime.rotate_token(&token_id).map_err(|e| e.to_string())?
    };
    let handle = state
        .mcp_server
        .lock()
        .map_err(|e| e.to_string())?
        .clone();
    if let Some(handle) = handle {
        handle.kick_token(&token_id);
    }
    Ok(created)
}

#[tauri::command]
fn revoke_mcp_token(state: State<'_, AppState>, token_id: String) -> Result<bool, String> {
    let revoked = {
        let mut runtime = state.mcp.lock().map_err(|e| e.to_string())?;
        runtime.revoke_token(&token_id).map_err(|e| e.to_string())?
    };
    if revoked {
        let handle = state
            .mcp_server
            .lock()
            .map_err(|e| e.to_string())?
            .clone();
        if let Some(handle) = handle {
            handle.kick_token(&token_id);
        }
    }
    Ok(revoked)
}

#[tauri::command]
fn revoke_all_mcp_tokens(state: State<'_, AppState>) -> Result<usize, String> {
    let count = {
        let mut runtime = state.mcp.lock().map_err(|e| e.to_string())?;
        runtime.revoke_all().map_err(|e| e.to_string())?
    };
    if count > 0 {
        let handle = state
            .mcp_server
            .lock()
            .map_err(|e| e.to_string())?
            .clone();
        if let Some(handle) = handle {
            handle.kick_all();
        }
    }
    Ok(count)
}

#[tauri::command]
async fn list_audio_inputs() -> Result<Vec<AudioInputDevice>, String> {
    tauri::async_runtime::spawn_blocking(media_list_audio_inputs)
        .await
        .map_err(|e| format!("Audio device scan failed: {e}"))?
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn get_presets_for_display(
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
fn list_orphaned_recordings(state: State<'_, AppState>) -> Result<Vec<OrphanedRecording>, String> {
    state
        .recording
        .list_staged_recordings()
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn discard_staged_recording(state: State<'_, AppState>, path: String) -> Result<(), String> {
    state
        .recording
        .discard_staged_recording(&path)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn start_recording(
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
fn pause_recording(state: State<'_, AppState>) -> Result<(), String> {
    if let Ok(mut mon) = state.mic_monitor.lock() {
        if let Some(m) = mon.take() {
            m.stop();
        }
    }
    state.recording.pause().map_err(|e| e.to_string())
}

#[tauri::command]
fn resume_recording(state: State<'_, AppState>) -> Result<(), String> {
    if let Ok(mut mon) = state.mic_monitor.lock() {
        if let Some(m) = mon.take() {
            m.stop();
        }
    }
    state.recording.resume().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_mic_muted(state: State<'_, AppState>, muted: bool) -> Result<(), String> {
    state
        .recording
        .set_mic_muted(muted)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn set_mouse_follow_paused(state: State<'_, AppState>, paused: bool) -> Result<(), String> {
    state
        .recording
        .set_mouse_follow_paused(paused)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn start_mic_monitor(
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
fn update_mic_monitor_gain(state: State<'_, AppState>, gain: f64) -> Result<(), String> {
    if let Ok(mut guard) = state.mic_monitor.lock() {
        if let Some(mon) = guard.as_mut() {
            let _ = mon.set_gain(gain);
        }
    }
    Ok(())
}

#[tauri::command]
fn stop_mic_monitor(state: State<'_, AppState>) -> Result<(), String> {
    if let Ok(mut guard) = state.mic_monitor.lock() {
        if let Some(old) = guard.take() {
            old.stop();
        }
    }
    Ok(())
}

#[tauri::command]
fn show_main_window(app: AppHandle) -> Result<(), String> {
    focus_main_window(&app);
    Ok(())
}

async fn stop_recording_impl(app: &AppHandle) -> Result<CompletedRecording, String> {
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
async fn stop_recording(app: AppHandle) -> Result<CompletedRecording, String> {
    let result = stop_recording_impl(&app).await;
    refresh_mcp_tray(&app);
    result
}

fn verify_staged_file(path_str: &str) -> Result<PathBuf, String> {
    let mgr = StagingManager::default_dir().map_err(|e| e.to_string())?;
    mgr.verify_staged_file(path_str).map_err(|e| e.to_string())
}

#[tauri::command]
async fn save_recording_dialog(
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
async fn quick_save_recording(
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

fn verify_preview_path(state: &AppState, path: &str) -> Result<PathBuf, String> {
    let target = PathBuf::from(path);
    if !target.is_file() {
        return Err("Video file no longer exists on disk".into());
    }
    let ext = target
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if ext != "mp4" {
        return Err("Only .mp4 video files can be previewed".into());
    }
    let canon = std::fs::canonicalize(&target).map_err(|e| format!("Invalid video path: {e}"))?;

    // Allow previewing files strictly inside staging OR the user's save directory / Desktop
    let in_staging = StagingManager::default_dir()
        .ok()
        .and_then(|m| std::fs::canonicalize(m.dir()).ok())
        .map(|d| canon.starts_with(&d))
        .unwrap_or(false);
    let in_save_dir = {
        let settings = state.settings.lock().map_err(|e| e.to_string())?;
        let dir = resolve_existing_dir(settings.default_save_dir.as_deref());
        std::fs::canonicalize(dir)
            .map(|d| canon.starts_with(&d))
            .unwrap_or(false)
    };
    if !in_staging && !in_save_dir {
        return Err("Refusing to preview file outside staging or configured save folder".into());
    }
    Ok(canon)
}

fn fnv1a_hash_hex(input: &str) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in input.as_bytes() {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}")
}

#[cfg(target_os = "macos")]
fn generate_video_thumbnail_png(path: &Path) -> Result<Vec<u8>, String> {
    let out_dir = std::env::temp_dir().join(format!(
        "lsr-video-thumb-{}-{}",
        std::process::id(),
        THUMB_SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    let _ = std::fs::remove_dir_all(&out_dir);
    std::fs::create_dir_all(&out_dir)
        .map_err(|e| format!("Could not create thumbnail workspace: {e}"))?;
    let output = std::process::Command::new("/usr/bin/qlmanage")
        .args(["-t", "-s", "480", "-o"])
        .arg(&out_dir)
        .arg(path)
        .output()
        .map_err(|e| format!("Could not generate video thumbnail: {e}"))?;
    let png_path = std::fs::read_dir(&out_dir).ok().and_then(|entries| {
        entries
            .flatten()
            .map(|entry| entry.path())
            .find(|candidate| candidate.extension().and_then(|ext| ext.to_str()) == Some("png"))
    });
    let bytes = png_path.and_then(|candidate| std::fs::read(candidate).ok());
    let _ = std::fs::remove_dir_all(&out_dir);
    match bytes {
        Some(bytes) if !bytes.is_empty() => Ok(bytes),
        _ => {
            let detail = String::from_utf8_lossy(&output.stderr).trim().to_string();
            if detail.is_empty() {
                Err("Quick Look could not produce a thumbnail for this video".into())
            } else {
                Err(format!("Could not generate video thumbnail: {detail}"))
            }
        }
    }
}

#[cfg(not(target_os = "macos"))]
fn generate_video_thumbnail_png(path: &Path) -> Result<Vec<u8>, String> {
    lsr_media::generate_video_thumbnail_png(path).map_err(|err| err.to_string())
}

#[tauri::command]
async fn get_video_thumbnail(
    app: AppHandle,
    path: String,
    time_secs: Option<f64>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let canon = verify_preview_path(&state, &path)?;
        let modified = std::fs::metadata(&canon)
            .ok()
            .and_then(|meta| meta.modified().ok())
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        let key = fnv1a_hash_hex(&format!(
            "{}:{modified}:{:.2}",
            canon.display(),
            time_secs.unwrap_or(0.0)
        ));
        let already_cached = state
            .video_thumbnails
            .lock()
            .map_err(|e| e.to_string())?
            .contains_key(&key);
        if !already_cached {
            let bytes = generate_video_thumbnail_png(&canon)?;
            state
                .video_thumbnails
                .lock()
                .map_err(|e| e.to_string())?
                .insert(key.clone(), bytes);
        }
        Ok(key)
    })
    .await
    .map_err(|e| format!("Thumbnail task failed: {e}"))?
}

fn encode_record_preview_jpeg(frame: &CaptureFrame) -> Result<Vec<u8>, String> {
    let logical = frame.downscale_to_1x();
    let rgba = image::RgbaImage::from_raw(logical.width, logical.height, logical.rgba)
        .ok_or_else(|| "Could not read captured preview pixels".to_string())?;
    let dynamic = image::DynamicImage::ImageRgba8(rgba);
    let resized = if dynamic.width() > 1080 || dynamic.height() > 1080 {
        dynamic.resize(1080, 1080, image::imageops::FilterType::Triangle)
    } else {
        dynamic
    };
    let rgb = resized.to_rgb8();
    let mut bytes = Vec::new();
    let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut bytes, 82);
    encoder
        .encode_image(&rgb)
        .map_err(|e| format!("Could not encode live preview: {e}"))?;
    Ok(bytes)
}

#[tauri::command]
async fn refresh_record_preview(app: AppHandle, display_id: u32) -> Result<u64, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let frame = state
            .capture
            .capture_display(display_id)
            .map_err(|e| e.to_string())?;
        let bytes = encode_record_preview_jpeg(&frame)?;
        state
            .record_preview_pngs
            .lock()
            .map_err(|e| e.to_string())?
            .insert(display_id, bytes);
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|duration| duration.as_millis() as u64)
            .unwrap_or(0);
        Ok::<u64, String>(nonce)
    })
    .await
    .map_err(|e| format!("Preview task failed: {e}"))?
}

fn encode_query_value(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char);
            }
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

fn read_motion_sidecar(video_path: &Path) -> Result<Option<serde_json::Value>, String> {
    let sidecar = motion_sidecar_path(video_path);
    if !sidecar.is_file() {
        return Ok(None);
    }
    let text = std::fs::read_to_string(&sidecar)
        .map_err(|e| format!("Could not read mouse-follow motion data: {e}"))?;
    let val: serde_json::Value = serde_json::from_str(&text)
        .map_err(|e| format!("Mouse-follow motion data is invalid: {e}"))?;
    Ok(Some(val))
}

#[tauri::command]
fn load_preview_video(state: State<'_, AppState>, path: String) -> Result<bool, String> {
    let canon = verify_preview_path(&state, &path)?;
    if let Ok(mut pv) = state.preview_video_path.lock() {
        *pv = Some(canon);
    }
    Ok(true)
}

#[tauri::command]
fn get_preview_motion(state: State<'_, AppState>) -> Result<Option<serde_json::Value>, String> {
    let video_path = state.preview_video_path.lock().ok().and_then(|g| g.clone());
    match video_path {
        Some(path) => read_motion_sidecar(&path),
        None => Ok(None),
    }
}

#[tauri::command]
fn get_player_motion(state: State<'_, AppState>) -> Result<Option<serde_json::Value>, String> {
    let video_path = state.player_video_path.lock().ok().and_then(|g| g.clone());
    match video_path {
        Some(path) => read_motion_sidecar(&path),
        None => Ok(None),
    }
}

#[tauri::command]
fn open_player_window(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    title: Option<String>,
    crop: Option<String>,
    offset: Option<f64>,
) -> Result<(), String> {
    let canon = verify_preview_path(&state, &path)?;
    if let Ok(mut pv) = state.player_video_path.lock() {
        *pv = Some(canon);
    }
    if let Some(existing) = app.get_webview_window("player") {
        let _ = existing.close();
    }

    let window_title = title.unwrap_or_else(|| "Video Preview".into());
    let crop_mode = if crop.as_deref() == Some("portrait") {
        "portrait"
    } else {
        "none"
    };
    let offset_ratio = offset.unwrap_or(0.0).clamp(-1.0, 1.0);
    let url = WebviewUrl::App(PathBuf::from(format!(
        "index.html?mode=player&crop={crop_mode}&offset={offset_ratio}&title={}",
        encode_query_value(&window_title)
    )));

    WebviewWindowBuilder::new(&app, "player", url)
        .title(window_title)
        .inner_size(1180.0, 760.0)
        .min_inner_size(560.0, 420.0)
        .resizable(true)
        .build()
        .map_err(|e| format!("Could not open player window: {e}"))?;
    Ok(())
}

#[tauri::command]
fn list_saved_recordings(state: State<'_, AppState>) -> Result<Vec<OrphanedRecording>, String> {
    let dir = {
        let settings = state.settings.lock().map_err(|e| e.to_string())?;
        resolve_existing_dir(settings.default_save_dir.as_deref())
    };
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return Ok(Vec::new());
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("mp4") {
            continue;
        }
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_string();
        if !name.starts_with("Recording") && !name.starts_with("DualRecording") {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        if meta.len() < 1024 {
            continue;
        }
        let modified = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);
        out.push(OrphanedRecording {
            path: path.display().to_string(),
            filename: name,
            size_bytes: meta.len(),
            modified_epoch_secs: modified,
            has_motion: false,
        });
    }
    out.sort_by_key(|a| std::cmp::Reverse(a.modified_epoch_secs));
    out.truncate(20);
    Ok(out)
}

#[tauri::command]
fn reveal_in_finder(state: State<'_, AppState>, path: String) -> Result<(), String> {
    let target = PathBuf::from(&path);
    if !target.exists() {
        return Err("File not found on disk".into());
    }
    let canon = std::fs::canonicalize(&target).map_err(|e| format!("Invalid file path: {e}"))?;

    let in_staging = StagingManager::default_dir()
        .ok()
        .and_then(|m| std::fs::canonicalize(m.dir()).ok())
        .map(|d| canon.starts_with(&d))
        .unwrap_or(false);
    let in_save_dir = {
        let settings = state.settings.lock().map_err(|e| e.to_string())?;
        let dir = resolve_existing_dir(settings.default_save_dir.as_deref());
        std::fs::canonicalize(dir)
            .map(|d| canon.starts_with(&d))
            .unwrap_or(false)
    };
    let in_known_capture = state
        .capture_metas
        .lock()
        .ok()
        .map(|metas| {
            metas
                .iter()
                .filter_map(|m| m.source_path.as_deref())
                .filter_map(|p| std::fs::canonicalize(p).ok())
                .any(|p| p == canon)
        })
        .unwrap_or(false);

    if !in_staging && !in_save_dir && !in_known_capture {
        return Err("Refusing to reveal path outside staging or configured save folder".into());
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg("-R")
            .arg(&canon)
            .status()
            .map_err(|e| format!("Failed to reveal in Finder: {e}"))?;
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg("/select,")
            .arg(&canon)
            .status()
            .map_err(|e| format!("Failed to reveal in Explorer: {e}"))?;
    }
    #[cfg(target_os = "linux")]
    {
        let dir = canon.parent().unwrap_or(Path::new("."));
        std::process::Command::new("xdg-open")
            .arg(dir)
            .status()
            .map_err(|e| format!("Failed to open folder: {e}"))?;
    }
    Ok(())
}

#[tauri::command]
fn show_portrait_guide(
    app: AppHandle,
    state: State<'_, AppState>,
    display_id: u32,
    offset_ratio: f64,
    outer_rect: Option<Rect>,
    recording: Option<bool>,
) -> Result<(), String> {
    let recording_active = recording.unwrap_or(false);
    let displays = state.capture.list_displays().map_err(|e| e.to_string())?;
    let d = displays
        .into_iter()
        .find(|d| d.id == display_id)
        .ok_or_else(|| format!("Display {display_id} not found"))?;

    let bounds = outer_rect.unwrap_or(Rect {
        x: 0,
        y: 0,
        width: d.logical_bounds.width.max(1),
        height: d.logical_bounds.height.max(1),
    });
    let dw = bounds.width.max(64);
    let dh = bounds.height.max(64);

    // Outer 16:9 Desktop demarcation rect inside the chosen bounds
    let desk = lsr_core::geometry::centered_16x9_crop(dw, dh);
    // Inner 9:16 Mobile Safe Zone demarcation rect at offset_ratio
    let mob = dual_mode_portrait_crop(dw, dh, offset_ratio);

    let payload = serde_json::json!({
        "dual": true,
        "displayW": dw,
        "displayH": dh,
        "desktop": { "x": desk.x, "y": desk.y, "w": desk.width, "h": desk.height },
        "mobile": { "x": mob.x, "y": mob.y, "w": mob.width, "h": mob.height },
    });

    let gx = (d.logical_bounds.x + bounds.x) as f64;
    let gy = (d.logical_bounds.y + bounds.y) as f64;
    let gw = dw as f64;
    let gh = dh as f64;

    if let Some(existing) = app.get_webview_window("guide") {
        let _ = existing.set_position(tauri::LogicalPosition::new(gx, gy));
        let _ = existing.set_size(tauri::LogicalSize::new(gw, gh));
        let _ = app.emit("guide-dual-bounds", &payload);
        let _ = app.emit("guide-recording-active", recording_active);
        return Ok(());
    }

    let url = WebviewUrl::App(PathBuf::from(format!(
        "index.html?mode=guide&dual=1&recording={}&dw={dw}&dh={dh}&dx={}&dy={}&dwd={}&dht={}&mx={}&my={}&mw={}&mh={}",
        if recording_active { 1 } else { 0 },
        desk.x, desk.y, desk.width, desk.height, mob.x, mob.y, mob.width, mob.height
    )));
    let win = WebviewWindowBuilder::new(&app, "guide", url)
        .title("Dual Mode Guides")
        .position(gx, gy)
        .inner_size(gw, gh)
        .transparent(true)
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
fn show_recording_frame(
    app: AppHandle,
    state: State<'_, AppState>,
    display_id: u32,
    rect: Option<Rect>,
    label: String,
    recording: Option<bool>,
) -> Result<(), String> {
    let recording_active = recording.unwrap_or(false);
    let displays = state.capture.list_displays().map_err(|e| e.to_string())?;
    let d = displays
        .into_iter()
        .find(|d| d.id == display_id)
        .ok_or_else(|| format!("Display {display_id} not found"))?;

    let target = rect.unwrap_or(Rect {
        x: 0,
        y: 0,
        width: d.logical_bounds.width,
        height: d.logical_bounds.height,
    });
    let gx = (d.logical_bounds.x + target.x) as f64;
    let gy = (d.logical_bounds.y + target.y) as f64;
    let gw = (target.width.max(64)) as f64;
    let gh = (target.height.max(64)) as f64;

    if let Some(existing) = app.get_webview_window("guide") {
        let _ = existing.set_position(tauri::LogicalPosition::new(gx, gy));
        let _ = existing.set_size(tauri::LogicalSize::new(gw, gh));
        let _ = app.emit("guide-dual-bounds", serde_json::json!({ "dual": false }));
        let _ = app.emit("guide-label", &label);
        let _ = app.emit("guide-recording-active", recording_active);
        return Ok(());
    }

    let encoded_label = encode_query_value(&label);
    let url = WebviewUrl::App(PathBuf::from(format!(
        "index.html?mode=guide&label={encoded_label}&recording={}",
        if recording_active { 1 } else { 0 }
    )));
    let win = WebviewWindowBuilder::new(&app, "guide", url)
        .title("Recording Region")
        .position(gx, gy)
        .inner_size(gw, gh)
        .transparent(true)
        .decorations(false)
        .always_on_top(true)
        .resizable(false)
        .skip_taskbar(true)
        .focused(false)
        .build()
        .map_err(|e| format!("Failed to open recording frame indicator: {e}"))?;

    let _ = win.set_ignore_cursor_events(true);
    configure_macos_guide_window(&win);
    Ok(())
}

#[tauri::command]
fn show_countdown_overlay(
    app: AppHandle,
    state: State<'_, AppState>,
    display_id: u32,
    value: u8,
) -> Result<(), String> {
    if let Some(existing) = app.get_webview_window("countdown") {
        let _ = existing.show();
        let _ = app.emit("countdown-tick", value);
        return Ok(());
    }
    let displays = state.capture.list_displays().map_err(|e| e.to_string())?;
    let d = displays
        .iter()
        .find(|d| d.id == display_id)
        .cloned()
        .or_else(|| displays.first().cloned())
        .ok_or_else(|| "No active display found".to_string())?;

    let size = 220.0;
    let cx = d.logical_bounds.x as f64 + (d.logical_bounds.width as f64 - size) / 2.0;
    let cy = d.logical_bounds.y as f64 + (d.logical_bounds.height as f64 - size) / 2.0;

    let url = WebviewUrl::App(PathBuf::from(format!(
        "index.html?mode=countdown&value={value}"
    )));
    let win = WebviewWindowBuilder::new(&app, "countdown", url)
        .title("Countdown")
        .position(cx, cy)
        .inner_size(size, size)
        .decorations(false)
        .always_on_top(true)
        .resizable(false)
        .skip_taskbar(true)
        .focused(false)
        .build()
        .map_err(|e| format!("Failed to open countdown overlay: {e}"))?;

    let _ = win.set_ignore_cursor_events(true);
    configure_macos_overlay_window(&win);
    Ok(())
}

#[tauri::command]
fn hide_countdown_overlay(app: AppHandle) -> Result<(), String> {
    close_countdown_window(&app);
    Ok(())
}

fn open_region_picker_blocking(
    app: AppHandle,
    display_id: u32,
    framing_mode: Option<String>,
    auto_start: Option<bool>,
    offset_ratio: Option<f64>,
) -> Result<(), String> {
    let state = app.state::<AppState>();
    let perms = state.capture.permissions();
    if !perms.screen_recording {
        return Err("Screen Recording permission is required to pick a recording region.".into());
    }
    let displays = state.capture.list_displays().map_err(|e| e.to_string())?;
    let d = displays
        .iter()
        .find(|d| d.id == display_id)
        .cloned()
        .or_else(|| displays.first().cloned())
        .ok_or_else(|| "Display not found".to_string())?;

    close_guide_window(&app);
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.minimize();
    }
    for _ in 0..30 {
        let minimized = app
            .get_webview_window("main")
            .and_then(|win| win.is_minimized().ok())
            .unwrap_or(false);
        if minimized {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(15));
    }
    std::thread::sleep(std::time::Duration::from_millis(220));

    let frame = match state.capture.capture_display(d.id) {
        Ok(frame) => frame,
        Err(err) => {
            focus_main_window(&app);
            return Err(err.to_string());
        }
    };
    let png = match frame.to_png_bytes() {
        Ok(png) => png,
        Err(err) => {
            focus_main_window(&app);
            return Err(err.to_string());
        }
    };
    {
        let mut guard = state.frozen_pngs.lock().map_err(|e| e.to_string())?;
        guard.insert(d.id, png);
    }

    close_region_picker_window(&app);
    let fm = encode_query_value(&framing_mode.unwrap_or_else(|| "custom_region".to_string()));
    let auto_flag = if auto_start.unwrap_or(false) { 1 } else { 0 };
    let off = offset_ratio.unwrap_or(0.0);
    let target_id = d.id;
    let scale = d.scale_factor;
    let x = d.logical_bounds.x as f64;
    let y = d.logical_bounds.y as f64;
    let width = d.logical_bounds.width as f64;
    let height = d.logical_bounds.height as f64;
    let app_main = app.clone();
    let built = run_on_main_thread_sync(&app, move || -> Result<(), String> {
        let url = WebviewUrl::App(PathBuf::from(format!(
            "index.html?mode=region-picker&displayId={target_id}&scale={scale}&framing={fm}&autoStart={auto_flag}&offset={off}"
        )));
        let win = WebviewWindowBuilder::new(&app_main, "region-picker", url)
            .title("Select Recording Region")
            .position(x, y)
            .inner_size(width, height)
            .decorations(false)
            .always_on_top(true)
            .resizable(false)
            .skip_taskbar(true)
            .build()
            .map_err(|e| format!("Failed to open region picker: {e}"))?;
        configure_macos_overlay_window(&win);
        let _ = win.set_focus();
        Ok(())
    })?;
    if let Err(err) = built {
        focus_main_window(&app);
        return Err(err);
    }
    Ok(())
}

#[tauri::command]
async fn open_region_picker(
    app: AppHandle,
    display_id: u32,
    framing_mode: Option<String>,
    auto_start: Option<bool>,
    offset_ratio: Option<f64>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        open_region_picker_blocking(app, display_id, framing_mode, auto_start, offset_ratio)
    })
    .await
    .map_err(|e| format!("Region picker task failed: {e}"))?
}

#[tauri::command]
fn commit_recording_region(
    app: AppHandle,
    state: State<'_, AppState>,
    rect: Rect,
    auto_start: Option<bool>,
    offset_ratio: Option<f64>,
) -> Result<(), String> {
    close_region_picker_window(&app);
    if let Ok(mut guard) = state.frozen_pngs.lock() {
        guard.clear();
    }
    let start_now = auto_start.unwrap_or(false);
    if !start_now {
        focus_main_window(&app);
    }
    let _ = app.emit(
        "recording-region-selected",
        serde_json::json!({
            "rect": rect,
            "auto_start": start_now,
            "offset_ratio": offset_ratio,
        }),
    );
    Ok(())
}

#[tauri::command]
fn cancel_region_picker(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    close_region_picker_window(&app);
    if let Ok(mut guard) = state.frozen_pngs.lock() {
        guard.clear();
    }
    focus_main_window(&app);
    Ok(())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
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
    let safe_master = verify_staged_file(&master_path)?;
    let master_len = std::fs::metadata(&safe_master).map(|m| m.len()).unwrap_or(0);
    if master_len == 0 {
        return Err("Recorded master video is empty (0 bytes) - cannot export.".into());
    }
    let safe_audio = match separate_audio_path {
        Some(ref p) => Some(verify_staged_file(p)?),
        None => None,
    };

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
async fn export_single_variant_dialog(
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
    let (default_dir, stem) = {
        let settings = state.settings.lock().map_err(|e| e.to_string())?;
        let dir = resolve_existing_dir(settings.default_save_dir.as_deref());
        let stem = default_capture_stem(if is_mobile {
            "Recording_mobile"
        } else {
            "Recording_landscape"
        });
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
    };

    let result = tauri::async_runtime::spawn_blocking(move || export_dual_outputs(&req))
        .await
        .map_err(|e| format!("Export task failed: {e}"))?
        .map_err(|e| e.to_string())?;

    Ok(Some(result))
}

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
            focus_main_window(app);
        }))
        .register_uri_scheme_protocol("lsrframe", |ctx, req| {
            let app = ctx.app_handle();
            let state = app.state::<AppState>();
            let path = req.uri().path();

            // Bounded HTTP Range-streaming video preview (<= 4 MiB per chunk, zero full-file RAM spikes)
            if path == "/staging-video" || path == "/player-video" {
                const MAX_RANGE_CHUNK: u64 = 4 * 1024 * 1024;
                let maybe_path = if path == "/player-video" {
                    state.player_video_path.lock().ok().and_then(|g| g.clone())
                } else {
                    state.preview_video_path.lock().ok().and_then(|g| g.clone())
                };
                if let Some(vpath) = maybe_path {
                    if let Ok(mut file) = std::fs::File::open(&vpath) {
                        if let Ok(meta) = file.metadata() {
                            let total = meta.len();
                            if total > 0 {
                                let (start, end, is_partial) = if let Some(range_hdr) = req
                                    .headers()
                                    .get("range")
                                    .and_then(|v| v.to_str().ok())
                                    .and_then(|s| s.strip_prefix("bytes="))
                                {
                                    let first_range = range_hdr.split(',').next().unwrap_or("");
                                    let parts: Vec<&str> = first_range.split('-').collect();
                                    if parts.first().map(|s| s.is_empty()).unwrap_or(true) {
                                        // Suffix range: bytes=-N
                                        let suffix = parts
                                            .get(1)
                                            .and_then(|v| v.parse::<u64>().ok())
                                            .unwrap_or(MAX_RANGE_CHUNK)
                                            .min(total)
                                            .min(MAX_RANGE_CHUNK);
                                        let s = total.saturating_sub(suffix);
                                        (s, total - 1, true)
                                    } else {
                                        let s = parts
                                            .first()
                                            .and_then(|v| v.parse::<u64>().ok())
                                            .unwrap_or(0)
                                            .min(total - 1);
                                        let requested_end = parts
                                            .get(1)
                                            .and_then(|v| v.parse::<u64>().ok())
                                            .unwrap_or(total - 1)
                                            .min(total - 1);
                                        let capped_end = requested_end
                                            .min(s.saturating_add(MAX_RANGE_CHUNK - 1));
                                        (s, capped_end.max(s), true)
                                    }
                                } else {
                                    // Non-Range GET must return 200 OK (RFC 9110) for WebView2/WebKitGTK compatibility
                                    (0, total - 1, false)
                                };

                                let len = (end - start + 1) as usize;
                                let mut buf = Vec::with_capacity(len.min(MAX_RANGE_CHUNK as usize));
                                if file.seek(SeekFrom::Start(start)).is_ok()
                                    && file.take(len as u64).read_to_end(&mut buf).is_ok()
                                {
                                    let mut builder = tauri::http::Response::builder()
                                        .status(if is_partial { 206 } else { 200 })
                                        .header("Content-Type", "video/mp4")
                                        .header("Accept-Ranges", "bytes")
                                        .header("Content-Length", buf.len().to_string())
                                        .header("Access-Control-Allow-Origin", "*");
                                    if is_partial {
                                        builder = builder.header(
                                            "Content-Range",
                                            format!("bytes {start}-{end}/{total}"),
                                        );
                                    }
                                    return builder
                                        .body(buf)
                                        .unwrap_or_else(|_| tauri::http::Response::new(Vec::new()));
                                }
                            }
                        }
                    }
                }
                return tauri::http::Response::builder()
                    .status(404)
                    .header("Content-Type", "text/plain")
                    .header("Access-Control-Allow-Origin", "*")
                    .body(b"preview video not found".to_vec())
                    .unwrap_or_else(|_| tauri::http::Response::new(Vec::new()));
            }

            if let Some(key) = path.strip_prefix("/thumb/") {
                let bytes = state
                    .video_thumbnails
                    .lock()
                    .ok()
                    .and_then(|g| g.get(key).cloned());
                return match bytes {
                    Some(bytes) => tauri::http::Response::builder()
                        .status(200)
                        .header("Content-Type", "image/png")
                        .header("Cache-Control", "private, max-age=3600")
                        .header("Access-Control-Allow-Origin", "*")
                        .body(bytes)
                        .unwrap_or_else(|_| tauri::http::Response::new(Vec::new())),
                    None => tauri::http::Response::builder()
                        .status(404)
                        .header("Content-Type", "text/plain")
                        .header("Access-Control-Allow-Origin", "*")
                        .body(b"thumbnail not found".to_vec())
                        .unwrap_or_else(|_| tauri::http::Response::new(Vec::new())),
                };
            }

            if let Some(id_str) = path.strip_prefix("/record-preview/") {
                let bytes = id_str
                    .parse::<u32>()
                    .ok()
                    .and_then(|id| state.record_preview_pngs.lock().ok().and_then(|g| g.get(&id).cloned()));
                return match bytes {
                    Some(bytes) => tauri::http::Response::builder()
                        .status(200)
                        .header("Content-Type", "image/jpeg")
                        .header("Cache-Control", "no-store")
                        .header("Access-Control-Allow-Origin", "*")
                        .body(bytes)
                        .unwrap_or_else(|_| tauri::http::Response::new(Vec::new())),
                    None => tauri::http::Response::builder()
                        .status(404)
                        .header("Content-Type", "text/plain")
                        .header("Access-Control-Allow-Origin", "*")
                        .body(b"preview not found".to_vec())
                        .unwrap_or_else(|_| tauri::http::Response::new(Vec::new())),
                };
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
                    .unwrap_or_else(|_| tauri::http::Response::new(Vec::new())),
                None => tauri::http::Response::builder()
                    .status(404)
                    .header("Content-Type", "text/plain")
                    .header("Access-Control-Allow-Origin", "*")
                    .body(b"frame not found".to_vec())
                    .unwrap_or_else(|_| tauri::http::Response::new(Vec::new())),
            }
        })
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(state)
        .setup(move |app| {
            let snip_item = MenuItem::with_id(app, "snip_region", "New Region Snip", true, None::<&str>)?;
            let full_item = MenuItem::with_id(app, "snip_full", "Full Screen Snip", true, None::<&str>)?;
            let record_item = MenuItem::with_id(app, "quick_record", "Quick Record Region", true, None::<&str>)?;
            let quick_menu_item = MenuItem::with_id(app, "quick_menu", "Quick Actions Menu", true, None::<&str>)?;
            let show_item = MenuItem::with_id(app, "show_studio", "Open LazyScreenRecorder", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "Quit LazyScreenRecorder", true, None::<&str>)?;
            let menu = Menu::with_items(
                app,
                &[
                    &snip_item,
                    &full_item,
                    &record_item,
                    &quick_menu_item,
                    &show_item,
                    &quit_item,
                ],
            )?;

            let mut tray_builder = TrayIconBuilder::with_id("main-tray")
                .menu(&menu)
                .tooltip("LazyScreenRecorder");

            if let Some(icon) = app.default_window_icon().cloned() {
                tray_builder = tray_builder.icon(icon);
            }

            tray_builder
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "snip_region" => {
                        if let Err(msg) = trigger_region_snip(app) {
                            focus_main_window(app);
                            let _ = app.emit("app-toast", &msg);
                        }
                    }
                    "snip_full" => {
                        if let Err(msg) = trigger_fullscreen_snip(app, None) {
                            focus_main_window(app);
                            let _ = app.emit("app-toast", &msg);
                        }
                    }
                    "quick_record" => {
                        let _ = trigger_quick_record(app);
                    }
                    "quick_menu" => {
                        if let Err(msg) = show_quick_menu(app) {
                            let _ = app.emit("app-toast", msg);
                        }
                    }
                    "show_studio" => focus_main_window(app),
                    "mcp_open_settings" => {
                        focus_main_window(app);
                        let _ = app.emit("open-mcp-settings-request", ());
                    }
                    "mcp_disable" => {
                        let app_handle = app.clone();
                        std::thread::spawn(move || {
                            let state = app_handle.state::<AppState>();
                            match set_mcp_enabled_impl(&app_handle, &state, false) {
                                Ok(_) => {
                                    let _ = app_handle.emit("mcp-state-changed", ());
                                    let _ = app_handle.emit(
                                        "app-toast",
                                        "Local MCP disabled. Active agent sessions were stopped.",
                                    );
                                }
                                Err(err) => {
                                    let _ = app_handle.emit("app-toast", err);
                                }
                            }
                            refresh_mcp_tray(&app_handle);
                        });
                    }
                    "mcp_stop_agent" => {
                        let app_handle = app.clone();
                        tauri::async_runtime::spawn(async move {
                            match stop_recording_impl(&app_handle).await {
                                Ok(_) => {
                                    let _ = app_handle
                                        .emit("app-toast", "Agent recording stopped.");
                                }
                                Err(err) => {
                                    let _ = app_handle.emit("app-toast", err);
                                }
                            }
                            refresh_mcp_tray(&app_handle);
                        });
                    }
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

            let warning = register_global_shortcuts(app.handle(), &initial_settings);
            {
                let state = app.state::<AppState>();
                if let Ok(mut warn) = state.hotkey_warning.lock() {
                    *warn = warning;
                };
            }

            refresh_mcp_tray(app.handle());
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
            get_service_status,
            open_permission_settings,
            start_region_snip,
            get_overlay_windows,
            cancel_snip,
            get_overlay_frame_png,
            commit_region_snip,
            capture_fullscreen_snip,
            load_image_file,
            pick_image_file,
            overwrite_image_file,
            set_capture_source_path,
            delete_capture,
            get_active_capture_png,
            copy_png_to_clipboard,
            copy_text_to_clipboard,
            save_png_dialog,
            save_image_dialog,
            pick_save_directory,
            open_external_url,
            save_settings,
            get_mcp_state,
            set_mcp_enabled,
            get_mcp_setup_info,
            get_mcp_server_status,
            get_mcp_pending_approvals,
            resolve_mcp_approval,
            get_mcp_audit_log,
            clear_mcp_audit_log,
            create_mcp_token,
            rotate_mcp_token,
            revoke_mcp_token,
            revoke_all_mcp_tokens,
            get_hotkey_warning,
            close_quick_menu,
            run_quick_action,
            list_audio_inputs,
            get_presets_for_display,
            list_orphaned_recordings,
            discard_staged_recording,
            start_recording,
            pause_recording,
            resume_recording,
            set_mic_muted,
            set_mouse_follow_paused,
            start_mic_monitor,
            update_mic_monitor_gain,
            stop_mic_monitor,
            stop_recording,
            show_main_window,
            save_recording_dialog,
            quick_save_recording,
            load_preview_video,
            get_preview_motion,
            get_player_motion,
            open_player_window,
            get_video_thumbnail,
            refresh_record_preview,
            list_saved_recordings,
            reveal_in_finder,
            show_portrait_guide,
            hide_portrait_guide,
            show_recording_frame,
            show_countdown_overlay,
            hide_countdown_overlay,
            open_region_picker,
            commit_recording_region,
            cancel_region_picker,
            export_dual_dialog,
            export_single_variant_dialog,
        ])
        .build(tauri::generate_context!())
        .expect("error while building LazyScreenRecorder")
        .run(|app_handle, event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event {
                focus_main_window(app_handle);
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
