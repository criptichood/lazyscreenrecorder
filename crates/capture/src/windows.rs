use lsr_core::geometry::{DisplayInfo, WindowInfo};

use crate::xcap_backend::XcapBackend;
use crate::{CaptureBackend, CaptureError, CaptureFrame, PermissionStatus};

pub struct WindowsBackend {
    inner: XcapBackend,
}

impl WindowsBackend {
    pub fn new() -> Self {
        Self {
            inner: XcapBackend::new("windows-wgc", "windows", None),
        }
    }
}

impl Default for WindowsBackend {
    fn default() -> Self {
        Self::new()
    }
}

impl CaptureBackend for WindowsBackend {
    fn backend_name(&self) -> &'static str {
        self.inner.backend_name()
    }

    fn permissions(&self) -> PermissionStatus {
        self.inner.permissions()
    }

    fn list_displays(&self) -> Result<Vec<DisplayInfo>, CaptureError> {
        self.inner.list_displays()
    }

    fn list_windows(&self) -> Result<Vec<WindowInfo>, CaptureError> {
        self.inner.list_windows()
    }

    fn capture_display(&self, display_id: u32) -> Result<CaptureFrame, CaptureError> {
        self.inner.capture_display(display_id)
    }

    fn capture_window(&self, window_id: u32) -> Result<CaptureFrame, CaptureError> {
        self.inner.capture_window(window_id)
    }
}
