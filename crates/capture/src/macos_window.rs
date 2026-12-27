use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use serde::Deserialize;

use crate::{CaptureError, CaptureFrame};

#[cfg(debug_assertions)]
const SWIFT_SOURCE: &str = include_str!("../native/macos_capture.swift");
static WINDOW_CAPTURE_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Deserialize)]
struct WindowCaptureMetadata {
    width: i64,
    height: i64,
    scale_factor: f64,
}

#[cfg(debug_assertions)]
fn source_hash(source: &str) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for &byte in source.as_bytes() {
        hash ^= byte as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

fn ensure_helper_binary() -> Result<PathBuf, CaptureError> {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let bundled = dir.join("lsr-macos-capture");
            if bundled.is_file() {
                lsr_core::macos_code_sign::verify_bundled_executable(
                    &bundled,
                    "lsr-macos-capture",
                )
                .map_err(|message| {
                    CaptureError::Backend(format!(
                        "The bundled macOS window capture helper is invalid: {message}"
                    ))
                })?;
                return Ok(bundled);
            }
        }
    }

    #[cfg(debug_assertions)]
    {
        return compile_dev_helper();
    }

    #[cfg(not(debug_assertions))]
    {
        Err(CaptureError::Backend(
            "The bundled macOS window capture helper is missing. Reinstall LazyScreenRecorder."
                .into(),
        ))
    }
}

#[cfg(debug_assertions)]
fn compile_dev_helper() -> Result<PathBuf, CaptureError> {
    let cache_base = dirs::cache_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("LazyScreenRecorder")
        .join("bin");
    std::fs::create_dir_all(&cache_base)?;
    let hash_tag = format!("v{}_{:016x}", lsr_core::APP_VERSION, source_hash(SWIFT_SOURCE));
    let bin_path = cache_base.join(format!("lsr-macos-capture-{hash_tag}"));
    if bin_path.is_file() {
        return Ok(bin_path);
    }

    let pid = std::process::id();
    let src_path = cache_base.join(format!("macos_capture_{pid}.swift"));
    let tmp_bin_path = cache_base.join(format!("lsr-macos-capture-{hash_tag}.{pid}.tmp"));
    std::fs::write(&src_path, SWIFT_SOURCE)?;

    let output = Command::new("swiftc")
        .arg("-O")
        .arg(&src_path)
        .arg("-o")
        .arg(&tmp_bin_path)
        .args([
            "-framework",
            "AppKit",
            "-framework",
            "CoreGraphics",
            "-framework",
            "CoreImage",
            "-framework",
            "ImageIO",
            "-framework",
            "ScreenCaptureKit",
            "-framework",
            "UniformTypeIdentifiers",
        ])
        .output()?;

    let _ = std::fs::remove_file(&src_path);

    if !output.status.success() {
        let _ = std::fs::remove_file(&tmp_bin_path);
        return Err(CaptureError::Backend(format!(
            "Failed to compile macOS window capture helper: {}",
            String::from_utf8_lossy(&output.stderr)
        )));
    }

    if std::fs::rename(&tmp_bin_path, &bin_path).is_err() {
        let _ = std::fs::remove_file(&tmp_bin_path);
        if !bin_path.is_file() {
            return Err(CaptureError::Backend(
                "Failed to publish compiled macOS window capture helper".into(),
            ));
        }
    }

    Ok(bin_path)
}

fn parse_window_capture_metadata(bytes: &[u8]) -> Result<(u32, u32, f64), CaptureError> {
    let metadata: WindowCaptureMetadata = serde_json::from_slice(bytes)
        .map_err(|err| CaptureError::Backend(format!("Invalid window capture metadata: {err}")))?;
    if metadata.width <= 0 || metadata.height <= 0 {
        return Err(CaptureError::Backend(
            "Window capture returned an empty image".into(),
        ));
    }
    let scale_factor = if metadata.scale_factor.is_finite() && metadata.scale_factor > 0.0 {
        metadata.scale_factor
    } else {
        1.0
    };
    Ok((metadata.width as u32, metadata.height as u32, scale_factor))
}

fn append_capture_log(message: &str) {
    let log_path = dirs::cache_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("LazyScreenRecorder")
        .join("recorder_last.log");
    if let Some(parent) = log_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_path)
    {
        use std::io::Write;
        let _ = writeln!(file, "[window-capture] {message}");
    }
}

pub fn capture_window(window_id: u32, display_id: u32) -> Result<CaptureFrame, CaptureError> {
    let helper = ensure_helper_binary()?;
    let seq = WINDOW_CAPTURE_SEQ.fetch_add(1, Ordering::Relaxed);
    let capture_dir = dirs::cache_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("LazyScreenRecorder")
        .join("window_capture");
    std::fs::create_dir_all(&capture_dir)?;
    let output_path = capture_dir.join(format!(
        "window_{}_{}.png",
        std::process::id(),
        seq
    ));
    let _ = std::fs::remove_file(&output_path);
    let outcome = (|| -> Result<CaptureFrame, CaptureError> {
        let output = Command::new(&helper)
            .arg("capture-window")
            .arg("--window-id")
            .arg(window_id.to_string())
            .arg("--output")
            .arg(&output_path)
            .output()
            .map_err(|err| {
                CaptureError::Backend(format!("Failed to launch window capture helper: {err}"))
            })?;

        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            return match output.status.code() {
                Some(3) => Err(CaptureError::WindowNotFound(window_id)),
                Some(4) => Err(CaptureError::PermissionDenied),
                Some(6) => Err(CaptureError::ProtectedContent(window_id)),
                _ => {
                    append_capture_log(&format!(
                        "window={window_id} status={:?} stderr={stderr}",
                        output.status.code()
                    ));
                    Err(CaptureError::Backend(format!(
                        "Could not capture window {window_id}. The window may be closed, minimized, or protected by macOS."
                    )))
                }
            };
        }

        let (width, height, scale_factor) = parse_window_capture_metadata(&output.stdout)?;
        let bytes = std::fs::read(&output_path)?;
        let frame = CaptureFrame::from_png_bytes(&bytes, display_id, scale_factor)?;
        if frame.width != width || frame.height != height {
            return Err(CaptureError::Backend(
                "Window capture image dimensions did not match reported metadata".into(),
            ));
        }
        Ok(frame)
    })();
    let _ = std::fs::remove_file(&output_path);
    outcome
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn metadata_parsing_validates_dimensions_and_scale() {
        let valid = br#"{"width":800,"height":520,"scale_factor":2.0}"#;
        let (width, height, scale) = parse_window_capture_metadata(valid).unwrap();
        assert_eq!((width, height), (800, 520));
        assert_eq!(scale, 2.0);

        let fallback = br#"{"width":320,"height":200,"scale_factor":0.0}"#;
        assert_eq!(parse_window_capture_metadata(fallback).unwrap().2, 1.0);

        for bad in [
            br#"{"width":0,"height":200,"scale_factor":1.0}"#.as_slice(),
            br#"{"width":320,"height":-1,"scale_factor":1.0}"#,
            b"not json",
        ] {
            assert!(matches!(
                parse_window_capture_metadata(bad),
                Err(CaptureError::Backend(_))
            ));
        }
    }
}
