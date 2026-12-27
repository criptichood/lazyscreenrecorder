use lsr_core::geometry::{DisplayInfo, Rect, WindowInfo};

use crate::{CaptureBackend, CaptureError, CaptureFrame, PermissionStatus};

/// Deterministic synthetic capture backend for CI & unit tests (zero OS permissions required).
#[derive(Debug, Clone)]
pub struct SyntheticBackend {
    displays: Vec<DisplayInfo>,
}

impl Default for SyntheticBackend {
    fn default() -> Self {
        Self {
            displays: vec![
                DisplayInfo {
                    id: 1,
                    name: "Synthetic Retina Display".into(),
                    is_primary: true,
                    logical_bounds: Rect {
                        x: 0,
                        y: 0,
                        width: 640,
                        height: 400,
                    },
                    physical_width: 1280,
                    physical_height: 800,
                    scale_factor: 2.0,
                },
                DisplayInfo {
                    id: 2,
                    name: "Synthetic External 1080p".into(),
                    is_primary: false,
                    logical_bounds: Rect {
                        x: 640,
                        y: 0,
                        width: 960,
                        height: 540,
                    },
                    physical_width: 960,
                    physical_height: 540,
                    scale_factor: 1.0,
                },
            ],
        }
    }
}

impl CaptureBackend for SyntheticBackend {
    fn backend_name(&self) -> &'static str {
        "synthetic"
    }

    fn permissions(&self) -> PermissionStatus {
        PermissionStatus {
            screen_recording: true,
            microphone: true,
            platform: std::env::consts::OS.to_string(),
            note: Some("Synthetic backend requires no OS permissions".into()),
        }
    }

    fn list_displays(&self) -> Result<Vec<DisplayInfo>, CaptureError> {
        Ok(self.displays.clone())
    }

    fn list_windows(&self) -> Result<Vec<WindowInfo>, CaptureError> {
        Ok(vec![WindowInfo {
            id: 101,
            title: "Synthetic Editor".into(),
            owner_name: "Code".into(),
            bounds: Rect {
                x: 40,
                y: 40,
                width: 400,
                height: 260,
            },
            local_bounds: Rect {
                x: 40,
                y: 40,
                width: 400,
                height: 260,
            },
            display_id: 1,
        }])
    }

    fn capture_window(&self, window_id: u32) -> Result<CaptureFrame, CaptureError> {
        let window = self
            .list_windows()?
            .into_iter()
            .find(|window| window.id == window_id)
            .ok_or(CaptureError::WindowNotFound(window_id))?;
        let display = self
            .displays
            .iter()
            .find(|display| display.id == window.display_id)
            .ok_or(CaptureError::DisplayNotFound(window.display_id))?;
        let frame = self.capture_display(display.id)?;
        let physical = display.logical_region_to_physical(window.local_bounds);
        frame.crop(physical)
    }

    fn capture_display(&self, display_id: u32) -> Result<CaptureFrame, CaptureError> {
        let display = self
            .displays
            .iter()
            .find(|d| d.id == display_id)
            .ok_or(CaptureError::DisplayNotFound(display_id))?;

        let w = display.physical_width;
        let h = display.physical_height;
        let mut rgba = vec![0u8; (w * h * 4) as usize];

        for y in 0..h {
            for x in 0..w {
                let idx = ((y * w + x) * 4) as usize;
                let is_grid = x % 64 == 0 || y % 64 == 0;
                if is_grid {
                    rgba[idx] = 240;
                    rgba[idx + 1] = 244;
                    rgba[idx + 2] = 248;
                    rgba[idx + 3] = 255;
                } else {
                    rgba[idx] = ((x * 255) / w.max(1)) as u8;
                    rgba[idx + 1] = ((y * 255) / h.max(1)) as u8;
                    rgba[idx + 2] = if display.is_primary { 160 } else { 90 };
                    rgba[idx + 3] = 255;
                }
            }
        }

        Ok(CaptureFrame {
            width: w,
            height: h,
            scale_factor: display.scale_factor,
            display_id,
            rgba,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn synthetic_capture_crop_and_png_roundtrip() {
        let backend = SyntheticBackend::default();
        let displays = backend.list_displays().unwrap();
        assert_eq!(displays.len(), 2);

        let region = backend
            .capture_region(
                1,
                Rect {
                    x: 10,
                    y: 20,
                    width: 100,
                    height: 50,
                },
            )
            .unwrap();
        // Display 1 is 2x Retina -> 200x100 physical pixels
        assert_eq!(region.width, 200);
        assert_eq!(region.height, 100);

        let png = region.to_png_bytes().unwrap();
        assert!(png.starts_with(&[137, 80, 78, 71])); // PNG signature

        let decoded = CaptureFrame::from_png_bytes(&png, 1, 2.0).unwrap();
        assert_eq!(decoded.width, 200);
        assert_eq!(decoded.height, 100);
        assert_eq!(decoded.rgba.len(), 200 * 100 * 4);

        let downscaled = decoded.downscale_to_1x();
        assert_eq!(downscaled.width, 100);
        assert_eq!(downscaled.height, 50);

        let window = backend.capture_window(101).unwrap();
        assert_eq!(window.display_id, 1);
        assert_eq!(window.width, 800);
        assert_eq!(window.height, 520);
        assert_eq!(window.rgba.len(), 800 * 520 * 4);
        assert!(matches!(
            backend.capture_window(999),
            Err(CaptureError::WindowNotFound(999))
        ));
    }
}
