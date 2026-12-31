use lsr_capture::{CaptureBackend, CaptureError, CaptureFrame, PermissionStatus};
use lsr_core::geometry::{DisplayInfo, Rect, WindowInfo};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum CaptureTarget {
    Display { display_id: u32 },
    Window { window_id: u32 },
    Region { display_id: u32, rect: Rect },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CaptureStatus {
    pub backend: String,
    pub permissions: PermissionStatus,
    pub display_count: usize,
}

pub struct CaptureService {
    backend: Box<dyn CaptureBackend>,
}

impl CaptureService {
    pub fn new(backend: Box<dyn CaptureBackend>) -> Self {
        Self { backend }
    }

    pub fn default_backend() -> Self {
        Self::new(lsr_capture::default_backend())
    }

    pub fn backend_name(&self) -> &'static str {
        self.backend.backend_name()
    }

    pub fn permissions(&self) -> PermissionStatus {
        self.backend.permissions()
    }

    pub fn status(&self) -> CaptureStatus {
        CaptureStatus {
            backend: self.backend.backend_name().to_string(),
            permissions: self.backend.permissions(),
            display_count: self
                .backend
                .list_displays()
                .map(|list| list.len())
                .unwrap_or(0),
        }
    }

    pub fn list_displays(&self) -> Result<Vec<DisplayInfo>, CaptureError> {
        self.backend.list_displays()
    }

    pub fn list_windows(&self) -> Result<Vec<WindowInfo>, CaptureError> {
        self.backend.list_windows()
    }

    pub fn capture_display(&self, display_id: u32) -> Result<CaptureFrame, CaptureError> {
        self.backend.capture_display(display_id)
    }

    pub fn capture_window(&self, window_id: u32) -> Result<CaptureFrame, CaptureError> {
        self.backend.capture_window(window_id)
    }

    pub fn capture_region(
        &self,
        display_id: u32,
        local_logical_region: Rect,
    ) -> Result<CaptureFrame, CaptureError> {
        let displays = self.backend.list_displays()?;
        let display = displays
            .iter()
            .find(|display| display.id == display_id)
            .ok_or(CaptureError::DisplayNotFound(display_id))?;
        let clamped = clamp_region_to_display(display, local_logical_region)?;
        self.backend.capture_region(display_id, clamped)
    }

    pub fn capture_target(&self, target: CaptureTarget) -> Result<CaptureFrame, CaptureError> {
        match target {
            CaptureTarget::Display { display_id } => self.capture_display(display_id),
            CaptureTarget::Window { window_id } => self.capture_window(window_id),
            CaptureTarget::Region { display_id, rect } => self.capture_region(display_id, rect),
        }
    }
}

pub fn clamp_region_to_display(display: &DisplayInfo, rect: Rect) -> Result<Rect, CaptureError> {
    if rect.width == 0 || rect.height == 0 {
        return Err(CaptureError::InvalidRegion(
            "region width and height must be positive".into(),
        ));
    }
    let display_w = display.logical_bounds.width as i64;
    let display_h = display.logical_bounds.height as i64;
    if display_w <= 0 || display_h <= 0 {
        return Err(CaptureError::InvalidRegion(
            "display has an empty logical bounds".into(),
        ));
    }
    let left = i64::from(rect.x).max(0);
    let top = i64::from(rect.y).max(0);
    let right = (i64::from(rect.x) + i64::from(rect.width)).min(display_w);
    let bottom = (i64::from(rect.y) + i64::from(rect.height)).min(display_h);
    if right <= left || bottom <= top {
        return Err(CaptureError::InvalidRegion(
            "region does not intersect the display".into(),
        ));
    }
    Ok(Rect {
        x: left as i32,
        y: top as i32,
        width: (right - left) as u32,
        height: (bottom - top) as u32,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use lsr_capture::synthetic::SyntheticBackend;

    fn service() -> CaptureService {
        CaptureService::new(Box::new(SyntheticBackend::default()))
    }

    #[test]
    fn synthetic_service_lists_and_captures_targets() {
        let service = service();
        assert_eq!(service.backend_name(), "synthetic");
        assert_eq!(service.status().display_count, 2);
        assert_eq!(service.list_displays().unwrap().len(), 2);
        assert_eq!(service.list_windows().unwrap().len(), 1);

        let display = service.capture_display(1).unwrap();
        assert_eq!((display.width, display.height), (1280, 800));

        let window = service
            .capture_target(CaptureTarget::Window { window_id: 101 })
            .unwrap();
        assert_eq!((window.width, window.height), (800, 520));

        let region = service
            .capture_target(CaptureTarget::Region {
                display_id: 1,
                rect: Rect {
                    x: 10,
                    y: 20,
                    width: 100,
                    height: 50,
                },
            })
            .unwrap();
        assert_eq!((region.width, region.height), (200, 100));
    }

    #[test]
    fn region_validation_rejects_empty_and_clamps_partial_overlap() {
        let service = service();
        let invalid = [
            Rect {
                x: 0,
                y: 0,
                width: 0,
                height: 10,
            },
            Rect {
                x: 0,
                y: 0,
                width: 10,
                height: 0,
            },
            Rect {
                x: -20,
                y: 0,
                width: 10,
                height: 10,
            },
            Rect {
                x: 640,
                y: 0,
                width: 20,
                height: 10,
            },
            Rect {
                x: 0,
                y: 400,
                width: 10,
                height: 20,
            },
        ];
        for rect in invalid {
            assert!(matches!(
                service.capture_region(1, rect),
                Err(CaptureError::InvalidRegion(_))
            ));
        }
        let partial = service
            .capture_region(
                1,
                Rect {
                    x: -10,
                    y: -5,
                    width: 50,
                    height: 40,
                },
            )
            .unwrap();
        assert_eq!((partial.width, partial.height), (80, 70));
        let edge = service
            .capture_region(
                2,
                Rect {
                    x: 860,
                    y: 490,
                    width: 100,
                    height: 50,
                },
            )
            .unwrap();
        assert_eq!((edge.width, edge.height), (100, 50));
    }

    #[test]
    fn unknown_targets_fail_clearly() {
        let service = service();
        assert!(matches!(
            service.capture_display(99),
            Err(CaptureError::DisplayNotFound(99))
        ));
        assert!(matches!(
            service.capture_window(999),
            Err(CaptureError::WindowNotFound(999))
        ));
        assert!(matches!(
            service.capture_region(
                99,
                Rect {
                    x: 0,
                    y: 0,
                    width: 10,
                    height: 10,
                }
            ),
            Err(CaptureError::DisplayNotFound(99))
        ));
    }
}
