use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use lsr_capture::{CaptureFrame, PermissionStatus};
use lsr_core::geometry::{DisplayInfo, WindowInfo};
use lsr_core::settings::AppSettings;
use lsr_media::{EncoderCapability, StagingManager};
use lsr_services::{CaptureService, RecordingService};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

pub(crate) const MAX_RECENT_CAPTURES: usize = 30;
pub(crate) const MAX_DROPPED_IMAGE_BYTES: u64 = 50 * 1024 * 1024;
pub(crate) const RECENT_CACHE_VERSION: u32 = 1;

pub(crate) static CAPTURE_SEQ: AtomicU64 = AtomicU64::new(1);
pub(crate) static SNIP_SEQ: AtomicU64 = AtomicU64::new(1);
#[cfg(target_os = "macos")]
pub(crate) static THUMB_SEQ: AtomicU64 = AtomicU64::new(1);

pub(crate) fn next_capture_id() -> String {
    let n = CAPTURE_SEQ.fetch_add(1, Ordering::Relaxed);
    let millis = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    format!("cap-{millis:x}-{n}")
}

pub(crate) struct AppState {
    pub(crate) capture: Arc<CaptureService>,
    pub(crate) frozen_displays: Mutex<HashMap<u32, CaptureFrame>>,
    pub(crate) frozen_pngs: Mutex<HashMap<u32, Vec<u8>>>,
    pub(crate) frozen_windows: Mutex<Vec<WindowInfo>>,
    pub(crate) active_capture_id: Mutex<Option<String>>,
    pub(crate) snip_active: AtomicBool,
    pub(crate) capture_metas: Mutex<VecDeque<CaptureMeta>>,
    pub(crate) capture_pngs: Mutex<HashMap<String, Vec<u8>>>,
    pub(crate) recording: Arc<RecordingService>,
    pub(crate) mic_monitor: Mutex<Option<lsr_media::ActivePlatformMicMonitor>>,
    pub(crate) preview_video_path: Mutex<Option<PathBuf>>,
    pub(crate) player_video_path: Mutex<Option<PathBuf>>,
    pub(crate) video_thumbnails: Mutex<HashMap<String, Vec<u8>>>,
    pub(crate) record_preview_pngs: Mutex<HashMap<u32, Vec<u8>>>,
    pub(crate) settings: Mutex<AppSettings>,
    pub(crate) hotkey_warning: Mutex<Option<String>>,
    pub(crate) mcp: Arc<Mutex<lsr_mcp::McpRuntime>>,
    pub(crate) mcp_server: Mutex<Option<Arc<lsr_mcp::ServerHandle>>>,
    pub(crate) mcp_audit_cache: Mutex<Vec<lsr_mcp::AuditEntry>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct CaptureMeta {
    pub(crate) id: String,
    pub(crate) label: String,
    pub(crate) width: u32,
    pub(crate) height: u32,
    pub(crate) scale_factor: f64,
    pub(crate) display_id: u32,
    pub(crate) source_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct RecentCacheEntry {
    meta: CaptureMeta,
    file: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct RecentCacheIndex {
    version: u32,
    entries: Vec<RecentCacheEntry>,
}

pub(crate) fn recent_cache_dir() -> Option<PathBuf> {
    dirs::cache_dir().map(|base| base.join("LazyScreenRecorder").join("recent"))
}

pub(crate) fn recent_cache_file_name(id: &str) -> Option<String> {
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

pub(crate) fn load_recent_capture_cache() -> (VecDeque<CaptureMeta>, HashMap<String, Vec<u8>>) {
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

pub(crate) fn save_recent_cache_png(meta: &CaptureMeta, png_bytes: &[u8]) {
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

pub(crate) fn remove_recent_cache_png(id: &str) {
    let Some(dir) = recent_cache_dir() else {
        return;
    };
    let Some(file_name) = recent_cache_file_name(id) else {
        return;
    };
    let _ = std::fs::remove_file(dir.join(file_name));
}

pub(crate) fn persist_recent_cache_index(state: &AppState) {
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
pub(crate) struct CaptureLibraryState {
    pub(crate) active_capture: Option<CaptureMeta>,
    pub(crate) recent_captures: Vec<CaptureMeta>,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct BootstrapState {
    pub(crate) app_version: String,
    pub(crate) permissions: PermissionStatus,
    pub(crate) displays: Vec<DisplayInfo>,
    pub(crate) settings: AppSettings,
    pub(crate) encoders: Vec<EncoderCapability>,
    pub(crate) hotkey_warning: Option<String>,
    pub(crate) active_capture: Option<CaptureMeta>,
    pub(crate) recent_captures: Vec<CaptureMeta>,
}

pub(crate) fn store_capture(state: &AppState, meta: CaptureMeta, png_bytes: Vec<u8>) -> Result<(), String> {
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

pub(crate) fn resolve_existing_dir(candidate: Option<&str>) -> PathBuf {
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


pub(crate) fn record_preview_path(app: &AppHandle, video_path: &str) {
    let state = app.state::<AppState>();
    if let Ok(mut pv) = state.preview_video_path.lock() {
        *pv = Some(PathBuf::from(video_path));
    };
}


pub(crate) fn ensure_safe_extension(path: &Path) -> Result<(), String> {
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


pub(crate) fn verify_staged_file(path_str: &str) -> Result<PathBuf, String> {
    let mgr = StagingManager::default_dir().map_err(|e| e.to_string())?;
    mgr.verify_staged_file(path_str).map_err(|e| e.to_string())
}


pub(crate) fn verify_preview_path(state: &AppState, path: &str) -> Result<PathBuf, String> {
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

pub(crate) fn fnv1a_hash_hex(input: &str) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in input.as_bytes() {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}")
}


pub(crate) fn encode_query_value(input: &str) -> String {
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

