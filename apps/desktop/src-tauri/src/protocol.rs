use std::io::{Read, Seek, SeekFrom};

use tauri::{Manager, UriSchemeContext};

use crate::state::AppState;

pub(crate) fn handle_lsrframe_request<R: tauri::Runtime>(
    ctx: UriSchemeContext<'_, R>,
    req: tauri::http::Request<Vec<u8>>,
) -> tauri::http::Response<Vec<u8>> {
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
}
