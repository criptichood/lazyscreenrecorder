use std::ffi::c_void;
use std::process::Command;

use core_foundation::array::CFArray;
use core_foundation::base::{CFType, TCFType};
use core_foundation::dictionary::CFDictionary;
use core_foundation::number::CFNumber;
use core_foundation::string::CFString;
use lsr_core::geometry::{DisplayInfo, Rect, WindowInfo};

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
    fn CGWindowListCopyWindowInfo(option: u32, relative_to_window: u32) -> *const c_void;
}

/// Trigger macOS's native Screen Recording permission request so the app is registered
/// in System Settings → Privacy & Security → Screen & System Audio Recording.
pub fn request_screen_capture_access() -> bool {
    unsafe { CGRequestScreenCaptureAccess() }
}

fn cf_dict_i64(dict: &CFDictionary<CFString, CFType>, key: &str) -> Option<i64> {
    let k = CFString::new(key);
    dict.find(&k)
        .and_then(|v| v.downcast::<CFNumber>())
        .and_then(|n| n.to_i64())
}

fn cf_dict_f64(dict: &CFDictionary<CFString, CFType>, key: &str) -> Option<f64> {
    let k = CFString::new(key);
    dict.find(&k)
        .and_then(|v| v.downcast::<CFNumber>())
        .and_then(|n| n.to_f64())
}

fn cf_dict_string(dict: &CFDictionary<CFString, CFType>, key: &str) -> Option<String> {
    let k = CFString::new(key);
    dict.find(&k)
        .and_then(|v| v.downcast::<CFString>())
        .map(|s| s.to_string())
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

    fn list_windows(&self) -> Result<Vec<WindowInfo>, CaptureError> {
        let displays = self.list_displays()?;
        let self_pid = std::process::id() as i64;

        // kCGWindowListOptionOnScreenOnly (1) | kCGWindowListExcludeDesktopElements (16) = 17
        let arr_ptr = unsafe { CGWindowListCopyWindowInfo(17, 0) };
        if arr_ptr.is_null() {
            return Ok(Vec::new());
        }

        let arr: CFArray<CFDictionary<CFString, CFType>> =
            unsafe { CFArray::wrap_under_create_rule(arr_ptr as _) };

        let mut windows = Vec::new();

        for dict_ref in arr.iter() {
            let dict = &*dict_ref;
            let layer = cf_dict_i64(dict, "kCGWindowLayer").unwrap_or(-1);
            // Layer 0 = normal application windows
            if layer != 0 {
                continue;
            }
            let pid = cf_dict_i64(dict, "kCGWindowOwnerPID").unwrap_or(0);
            if pid == self_pid {
                continue;
            }
            let alpha = cf_dict_f64(dict, "kCGWindowAlpha").unwrap_or(1.0);
            if alpha <= 0.05 {
                continue;
            }

            let bounds_key = CFString::new("kCGWindowBounds");
            let Some(bounds_val) = dict.find(&bounds_key) else {
                continue;
            };
            let Some(bounds_dict) = bounds_val.downcast::<CFDictionary>() else {
                continue;
            };
            let bounds_typed: CFDictionary<CFString, CFType> =
                unsafe { CFDictionary::wrap_under_get_rule(bounds_dict.as_concrete_TypeRef()) };

            let x = cf_dict_f64(&bounds_typed, "X").unwrap_or(0.0).round() as i32;
            let y = cf_dict_f64(&bounds_typed, "Y").unwrap_or(0.0).round() as i32;
            let w = cf_dict_f64(&bounds_typed, "Width").unwrap_or(0.0).round() as u32;
            let h = cf_dict_f64(&bounds_typed, "Height").unwrap_or(0.0).round() as u32;
            if w < 48 || h < 48 {
                continue;
            }

            let cx = x + (w as i32 / 2);
            let cy = y + (h as i32 / 2);
            let matching_display = displays
                .iter()
                .find(|d| {
                    let b = d.logical_bounds;
                    cx >= b.x
                        && cx < b.x + b.width as i32
                        && cy >= b.y
                        && cy < b.y + b.height as i32
                })
                .or_else(|| displays.first());

            let Some(display) = matching_display else {
                continue;
            };

            let local_x = (x - display.logical_bounds.x).max(0);
            let local_y = (y - display.logical_bounds.y).max(0);
            let max_w = display.logical_bounds.width.saturating_sub(local_x as u32);
            let max_h = display.logical_bounds.height.saturating_sub(local_y as u32);
            if max_w < 32 || max_h < 32 {
                continue;
            }

            let win_id = cf_dict_i64(dict, "kCGWindowNumber").unwrap_or(0) as u32;
            let owner_name = cf_dict_string(dict, "kCGWindowOwnerName").unwrap_or_default();
            let title = cf_dict_string(dict, "kCGWindowName").unwrap_or_default();

            windows.push(WindowInfo {
                id: win_id,
                title,
                owner_name,
                bounds: Rect {
                    x,
                    y,
                    width: w,
                    height: h,
                },
                local_bounds: Rect {
                    x: local_x,
                    y: local_y,
                    width: w.min(max_w),
                    height: h.min(max_h),
                },
                display_id: display.id,
            });
        }

        Ok(windows)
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

    fn capture_window(&self, window_id: u32) -> Result<CaptureFrame, CaptureError> {
        if !unsafe { CGPreflightScreenCaptureAccess() } {
            return Err(CaptureError::PermissionDenied);
        }
        let window = self
            .list_windows()?
            .into_iter()
            .find(|window| window.id == window_id)
            .ok_or(CaptureError::WindowNotFound(window_id))?;
        crate::macos_window::capture_window(window_id, window.display_id)
    }
}
