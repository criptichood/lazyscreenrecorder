use std::path::PathBuf;
use std::sync::atomic::Ordering;

use lsr_core::geometry::{dual_mode_portrait_crop, DisplayInfo, Rect};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};

use crate::capture::{trigger_fullscreen_snip, trigger_region_snip};
use crate::state::{encode_query_value, AppState};

pub(crate) fn close_all_overlays(app: &AppHandle) {
    for (label, win) in app.webview_windows() {
        if label.starts_with("overlay-") {
            let _ = win.close();
        }
    }
}

pub(crate) fn clear_frozen_frames(state: &AppState) {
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

pub(crate) fn begin_snip(state: &AppState) -> bool {
    state
        .snip_active
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_ok()
}

pub(crate) fn end_snip(app: &AppHandle) {
    let state = app.state::<AppState>();
    state.snip_active.store(false, Ordering::SeqCst);
}

pub(crate) fn run_on_main_thread_sync<T, F>(app: &AppHandle, f: F) -> Result<T, String>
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

pub(crate) fn close_pill_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("pill") {
        let _ = win.close();
    }
}

pub(crate) fn close_guide_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("guide") {
        let _ = win.close();
    }
}

pub(crate) fn close_countdown_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("countdown") {
        let _ = win.close();
    }
}

pub(crate) fn close_region_picker_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("region-picker") {
        let _ = win.close();
    }
}

pub(crate) fn close_quick_menu_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("quick-menu") {
        let _ = win.close();
    }
}

pub(crate) fn show_quick_menu(app: &AppHandle) -> Result<(), String> {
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

pub(crate) fn trigger_quick_record(app: &AppHandle) -> Result<(), String> {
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


#[tauri::command]
pub(crate) fn close_quick_menu(app: AppHandle) {
    close_quick_menu_window(&app);
}

#[tauri::command]
pub(crate) fn run_quick_action(app: AppHandle, action: String) -> Result<(), String> {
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

pub(crate) fn focus_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn configure_macos_overlay_window(win: &tauri::WebviewWindow) {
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
pub(crate) fn exclude_window_from_capture_windows(win: &tauri::WebviewWindow) {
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
pub(crate) fn configure_macos_overlay_window(win: &tauri::WebviewWindow) {
    #[cfg(target_os = "windows")]
    exclude_window_from_capture_windows(win);
    #[cfg(not(target_os = "windows"))]
    let _ = win;
}

#[cfg(target_os = "macos")]
pub(crate) fn configure_macos_guide_window(win: &tauri::WebviewWindow) {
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
pub(crate) fn configure_macos_guide_window(win: &tauri::WebviewWindow) {
    let _ = win.set_ignore_cursor_events(true);
    #[cfg(target_os = "windows")]
    exclude_window_from_capture_windows(win);
}

pub(crate) fn open_pill_window(app: &AppHandle, anchor_x: f64, anchor_y: f64) {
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

pub(crate) fn recording_pill_position(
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


#[tauri::command]
pub(crate) fn show_main_window(app: AppHandle) -> Result<(), String> {
    focus_main_window(&app);
    Ok(())
}


#[tauri::command]
pub(crate) fn show_portrait_guide(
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
pub(crate) fn hide_portrait_guide(app: AppHandle) -> Result<(), String> {
    close_guide_window(&app);
    Ok(())
}

#[tauri::command]
pub(crate) fn show_recording_frame(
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
pub(crate) fn show_countdown_overlay(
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
pub(crate) fn hide_countdown_overlay(app: AppHandle) -> Result<(), String> {
    close_countdown_window(&app);
    Ok(())
}

pub(crate) fn open_region_picker_blocking(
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
pub(crate) async fn open_region_picker(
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
pub(crate) fn commit_recording_region(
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
pub(crate) fn cancel_region_picker(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    close_region_picker_window(&app);
    if let Ok(mut guard) = state.frozen_pngs.lock() {
        guard.clear();
    }
    focus_main_window(&app);
    Ok(())
}

