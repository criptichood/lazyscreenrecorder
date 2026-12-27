use std::ffi::c_void;
use std::process::Command;

use lsr_core::geometry::{DisplayInfo, Rect};

use crate::{CaptureBackend, CaptureError, CaptureFrame, PermissionStatus};

#[repr(C)]
#[derive(Debug, Clone, Copy)]
struct CGPoint {
    x: f64,
    y: f64,
}

#[repr(C)]
#[derive(Debug, Clone, Copy)]
struct CGSize {
    width: f64,
    height: f64,
}

#[repr(C)]
#[derive(Debug, Clone, Copy)]
struct CGRect {
    origin: CGPoint,
    size: CGSize,
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGPreflightScreenCaptureAccess() -> bool;
    fn CGRequestScreenCaptureAccess() -> bool;
    fn CGGetActiveDisplayList(
        max_displays: u32,
        active_displays: *mut u32,
        display_count: *mut u32,
    ) -> i32;
    fn CGMainDisplayID() -> u32;
    fn CGDisplayBounds(display: u32) -> CGRect;
    fn CGDisplayCopyDisplayMode(display: u32) -> *mut c_void;
    fn CGDisplayModeGetPixelWidth(mode: *mut c_void) -> usize;
    fn CGDisplayModeGetPixelHeight(mode: *mut c_void) -> usize;
    fn CGDisplayModeRelease(mode: *mut c_void);
}

/// Trigger macOS's native Screen Recording permission request so the app is registered
/// in System Settings → Privacy & Security → Screen & System Audio Recording.
pub fn request_screen_capture_access() -> bool {
    unsafe { CGRequestScreenCaptureAccess() }
}

pub struct MacOsBackend;

impl MacOsBackend {
    pub fn new() -> Self {
        Self
    }
}

impl Default for MacOsBackend {
    fn default() -> Self {
        Self::new()
    }
}

impl CaptureBackend for MacOsBackend {
    fn backend_name(&self) -> &'static str {
        "macos-native"
    }

    fn permissions(&self) -> PermissionStatus {
        let screen = unsafe { CGPreflightScreenCaptureAccess() };
        PermissionStatus {
            screen_recording: screen,
            microphone: false,
            platform: "macos".into(),
            note: if screen {
                None
            } else {
                Some(
                    "Grant Screen Recording in System Settings → Privacy & Security → Screen & System Audio Recording"
                        .into(),
                )
            },
        }
    }

    fn list_displays(&self) -> Result<Vec<DisplayInfo>, CaptureError> {
        let mut ids = [0u32; 16];
        let mut count: u32 = 0;
        let err = unsafe { CGGetActiveDisplayList(16, ids.as_mut_ptr(), &mut count) };
        if err != 0 {
            return Err(CaptureError::Backend(format!(
                "CGGetActiveDisplayList failed ({err})"
            )));
        }

        let main_id = unsafe { CGMainDisplayID() };
        let mut out = Vec::with_capacity(count as usize);

        for (idx, &id) in ids[..count as usize].iter().enumerate() {
            let bounds = unsafe { CGDisplayBounds(id) };
            let logical_w = bounds.size.width.round().max(1.0) as u32;
            let logical_h = bounds.size.height.round().max(1.0) as u32;

            let (phys_w, phys_h) = unsafe {
                let mode = CGDisplayCopyDisplayMode(id);
                if mode.is_null() {
                    (logical_w, logical_h)
                } else {
                    let pw = CGDisplayModeGetPixelWidth(mode) as u32;
                    let ph = CGDisplayModeGetPixelHeight(mode) as u32;
                    CGDisplayModeRelease(mode);
                    (pw.max(logical_w), ph.max(logical_h))
                }
            };

            let scale = (phys_w as f64) / (logical_w as f64);
            let is_primary = id == main_id;

            out.push(DisplayInfo {
                id,
                name: if is_primary {
                    format!("Display {} (Main)", idx + 1)
                } else {
                    format!("Display {}", idx + 1)
                },
                is_primary,
                logical_bounds: Rect {
                    x: bounds.origin.x.round() as i32,
                    y: bounds.origin.y.round() as i32,
                    width: logical_w,
                    height: logical_h,
                },
                physical_width: phys_w,
                physical_height: phys_h,
                scale_factor: (scale * 100.0).round() / 100.0,
            });
        }

        Ok(out)
    }

    fn capture_display(&self, display_id: u32) -> Result<CaptureFrame, CaptureError> {
        let displays = self.list_displays()?;
        let (idx, display) = displays
            .iter()
            .enumerate()
            .find(|(_, d)| d.id == display_id)
            .ok_or(CaptureError::DisplayNotFound(display_id))?;

        let tmp_path = std::env::temp_dir().join(format!(
            "lsr_snip_{}_{}.png",
            std::process::id(),
            display_id
        ));

        let status = Command::new("/usr/sbin/screencapture")
            .args([
                "-x",
                "-t",
                "png",
                "-D",
                &(idx + 1).to_string(),
                tmp_path.to_str().unwrap_or("/tmp/lsr_snip.png"),
            ])
            .status()?;

        if !status.success() {
            let _ = std::fs::remove_file(&tmp_path);
            return Err(CaptureError::Backend(format!(
                "screencapture exited with status {status}"
            )));
        }

        let bytes = std::fs::read(&tmp_path)?;
        let _ = std::fs::remove_file(&tmp_path);

        CaptureFrame::from_png_bytes(&bytes, display_id, display.scale_factor)
    }
}
