use lsr_core::geometry::DisplayInfo;

use crate::{CaptureBackend, CaptureError, CaptureFrame, PermissionStatus};

/// Linux XDG Desktop Portal / PipeWire capture backend stub (implemented in Phase 4).
pub struct LinuxBackend;

impl LinuxBackend {
    pub fn new() -> Self {
        Self
    }
}

impl Default for LinuxBackend {
    fn default() -> Self {
        Self::new()
    }
}

impl CaptureBackend for LinuxBackend {
    fn backend_name(&self) -> &'static str {
        "linux-portal"
    }

    fn permissions(&self) -> PermissionStatus {
        PermissionStatus {
            screen_recording: true,
            microphone: true,
            platform: "linux".into(),
            note: Some("Uses XDG Desktop Portal on Wayland".into()),
        }
    }

    fn list_displays(&self) -> Result<Vec<DisplayInfo>, CaptureError> {
        Err(CaptureError::Backend(
            "Linux portal backend not yet implemented on this target".into(),
        ))
    }

    fn capture_display(&self, _display_id: u32) -> Result<CaptureFrame, CaptureError> {
        Err(CaptureError::Backend(
            "Linux portal backend not yet implemented on this target".into(),
        ))
    }
}
