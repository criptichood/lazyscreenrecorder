use lsr_core::geometry::DisplayInfo;

use crate::{CaptureBackend, CaptureError, CaptureFrame, PermissionStatus};

/// Windows capture backend stub (WGC implementation wired in Phase 1A/4 on Windows).
pub struct WindowsBackend;

impl WindowsBackend {
    pub fn new() -> Self {
        Self
    }
}

impl Default for WindowsBackend {
    fn default() -> Self {
        Self::new()
    }
}

impl CaptureBackend for WindowsBackend {
    fn backend_name(&self) -> &'static str {
        "windows-wgc"
    }

    fn permissions(&self) -> PermissionStatus {
        PermissionStatus {
            screen_recording: true,
            microphone: true,
            platform: "windows".into(),
            note: None,
        }
    }

    fn list_displays(&self) -> Result<Vec<DisplayInfo>, CaptureError> {
        Err(CaptureError::Backend(
            "Windows WGC backend not yet implemented on this target".into(),
        ))
    }

    fn capture_display(&self, _display_id: u32) -> Result<CaptureFrame, CaptureError> {
        Err(CaptureError::Backend(
            "Windows WGC backend not yet implemented on this target".into(),
        ))
    }
}
