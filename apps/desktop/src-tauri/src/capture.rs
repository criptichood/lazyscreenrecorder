use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::Ordering;

use lsr_capture::CaptureFrame;
use lsr_core::geometry::{DisplayInfo, Rect, WindowInfo};
use lsr_core::{default_capture_stem, sanitize_filename_stem};
use tauri::ipc::Response;
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};

use crate::state::{
    ensure_safe_extension, next_capture_id, persist_recent_cache_index, remove_recent_cache_png,
    resolve_existing_dir, store_capture, AppState, CaptureLibraryState, CaptureMeta,
    MAX_DROPPED_IMAGE_BYTES, SNIP_SEQ,
};
use crate::windows::{
    begin_snip, clear_frozen_frames, close_all_overlays, close_quick_menu_window,
    configure_macos_overlay_window, end_snip, focus_main_window, run_on_main_thread_sync,
};

#[cfg(target_os = "macos")]
pub(crate) fn cursor_display_id(displays: &[DisplayInfo]) -> Option<u32> {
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

pub(crate) fn focus_snip_display_id(displays: &[DisplayInfo]) -> Option<u32> {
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

pub(crate) fn prepare_region_snip(app: AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    let displays = state
        .capture
        .list_displays()
        .map_err(|e| e.to_string())?;

    if displays.is_empty() {
        return Err("No active displays found".into());
    }

    close_quick_menu_window(&app);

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

pub(crate) fn trigger_region_snip(app: &AppHandle) -> Result<(), String> {    let state = app.state::<AppState>();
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
pub(crate) fn start_region_snip(app: AppHandle) -> Result<(), String> {
    trigger_region_snip(&app)
}

#[tauri::command]
pub(crate) fn get_overlay_windows(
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
pub(crate) fn cancel_snip(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    close_all_overlays(&app);
    clear_frozen_frames(&state);
    end_snip(&app);
    focus_main_window(&app);
    Ok(())
}

#[tauri::command]
pub(crate) fn get_overlay_frame_png(
    display_id: u32,
    state: State<'_, AppState>,
) -> Result<Response, String> {
    let guard = state.frozen_pngs.lock().map_err(|e| e.to_string())?;
    let png = guard
        .get(&display_id)
        .ok_or_else(|| format!("No frozen frame for display {display_id}"))?;
    Ok(Response::new(png.clone()))
}

pub(crate) fn commit_region_snip_blocking(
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
pub(crate) async fn commit_region_snip(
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

pub(crate) fn perform_fullscreen_snip(app: AppHandle, display_id: Option<u32>) -> Result<CaptureMeta, String> {
    let state = app.state::<AppState>();
    let displays = state.capture.list_displays().map_err(|e| e.to_string())?;
    let target = display_id
        .or_else(|| displays.iter().find(|d| d.is_primary).map(|d| d.id))
        .or_else(|| displays.first().map(|d| d.id))
        .ok_or_else(|| "No active displays found".to_string())?;

    close_quick_menu_window(&app);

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

pub(crate) fn trigger_fullscreen_snip(app: &AppHandle, display_id: Option<u32>) -> Result<(), String> {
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
pub(crate) fn capture_fullscreen_snip(
    app: AppHandle,
    display_id: Option<u32>,
) -> Result<(), String> {
    trigger_fullscreen_snip(&app, display_id)
}

pub(crate) fn load_image_file_blocking(app: &AppHandle, path: String) -> Result<CaptureMeta, String> {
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
pub(crate) async fn load_image_file(app: AppHandle, path: String) -> Result<CaptureMeta, String> {
    tauri::async_runtime::spawn_blocking(move || load_image_file_blocking(&app, path))
        .await
        .map_err(|e| format!("Image load failed: {e}"))?
}

#[tauri::command]
pub(crate) async fn pick_image_file(window: tauri::Window) -> Result<Option<String>, String> {
    let file = rfd::AsyncFileDialog::new()
        .set_parent(&window)
        .add_filter("Images", &["png", "jpg", "jpeg", "webp"])
        .pick_file()
        .await;
    Ok(file.map(|handle| handle.path().display().to_string()))
}

#[tauri::command]
pub(crate) fn overwrite_image_file(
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
pub(crate) fn set_capture_source_path(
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
pub(crate) fn delete_capture(state: State<'_, AppState>, id: String) -> Result<CaptureLibraryState, String> {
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
pub(crate) fn get_active_capture_png(state: State<'_, AppState>) -> Result<Response, String> {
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
pub(crate) fn copy_png_to_clipboard(png_bytes: Vec<u8>) -> Result<(), String> {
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
pub(crate) fn copy_text_to_clipboard(text: String) -> Result<(), String> {
    let mut clipboard =
        arboard::Clipboard::new().map_err(|e| format!("Clipboard unavailable: {e}"))?;
    clipboard
        .set_text(text)
        .map_err(|e| format!("Failed to copy to clipboard: {e}"))
}

#[tauri::command]
pub(crate) async fn save_image_dialog(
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
pub(crate) async fn save_png_dialog(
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

