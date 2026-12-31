use std::path::{Path, PathBuf};
#[cfg(target_os = "macos")]
use std::sync::atomic::Ordering;

use lsr_capture::CaptureFrame;
use lsr_media::{motion_sidecar_path, OrphanedRecording, StagingManager};
use tauri::{AppHandle, Manager, State, WebviewUrl, WebviewWindowBuilder};

use crate::state::{
    encode_query_value, fnv1a_hash_hex, resolve_existing_dir, verify_preview_path, AppState,
};
#[cfg(target_os = "macos")]
use crate::state::THUMB_SEQ;

#[cfg(target_os = "macos")]
pub(crate) fn generate_video_thumbnail_png(path: &Path) -> Result<Vec<u8>, String> {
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
pub(crate) fn generate_video_thumbnail_png(path: &Path) -> Result<Vec<u8>, String> {
    lsr_media::generate_video_thumbnail_png(path).map_err(|err| err.to_string())
}

#[tauri::command]
pub(crate) async fn get_video_thumbnail(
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

pub(crate) fn encode_record_preview_jpeg(frame: &CaptureFrame) -> Result<Vec<u8>, String> {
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
pub(crate) async fn refresh_record_preview(app: AppHandle, display_id: u32) -> Result<u64, String> {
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


pub(crate) fn read_motion_sidecar(video_path: &Path) -> Result<Option<serde_json::Value>, String> {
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
pub(crate) fn load_preview_video(state: State<'_, AppState>, path: String) -> Result<bool, String> {
    let canon = verify_preview_path(&state, &path)?;
    if let Ok(mut pv) = state.preview_video_path.lock() {
        *pv = Some(canon);
    }
    Ok(true)
}

#[tauri::command]
pub(crate) fn get_preview_motion(state: State<'_, AppState>) -> Result<Option<serde_json::Value>, String> {
    let video_path = state.preview_video_path.lock().ok().and_then(|g| g.clone());
    match video_path {
        Some(path) => read_motion_sidecar(&path),
        None => Ok(None),
    }
}

#[tauri::command]
pub(crate) fn get_player_motion(state: State<'_, AppState>) -> Result<Option<serde_json::Value>, String> {
    let video_path = state.player_video_path.lock().ok().and_then(|g| g.clone());
    match video_path {
        Some(path) => read_motion_sidecar(&path),
        None => Ok(None),
    }
}

#[tauri::command]
pub(crate) fn open_player_window(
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
pub(crate) fn list_saved_recordings(state: State<'_, AppState>) -> Result<Vec<OrphanedRecording>, String> {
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
pub(crate) fn reveal_in_finder(state: State<'_, AppState>, path: String) -> Result<(), String> {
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

