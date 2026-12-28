pub mod frame;
pub mod synthetic;

#[cfg(target_os = "macos")]
pub mod macos;

#[cfg(target_os = "macos")]
mod macos_window;

#[cfg(any(target_os = "windows", target_os = "linux"))]
mod xcap_backend;

#[cfg(any(target_os = "windows", target_os = "linux", test))]
mod normalize;

#[cfg(target_os = "windows")]
pub mod windows;

#[cfg(target_os = "linux")]
pub mod linux;

use lsr_core::geometry::{DisplayInfo, Rect, WindowInfo};
use serde::{Deserialize, Serialize};
use thiserror::Error;

pub use frame::CaptureFrame;

#[derive(Debug, Error)]
pub enum CaptureError {
    #[error("screen recording permission not granted")]
    PermissionDenied,
    #[error("display {0} not found")]
    DisplayNotFound(u32),
    #[error("window {0} not found")]
    WindowNotFound(u32),
    #[error("window {0} is protected by macOS and cannot be captured")]
    ProtectedContent(u32),
    #[error("window capture is not supported on this platform")]
    WindowCaptureUnsupported,
    #[error("invalid capture region: {0}")]
    InvalidRegion(String),
    #[error("capture backend failed: {0}")]
    Backend(String),
    #[error("image encoding/decoding error: {0}")]
    Image(String),
    #[error("i/o error: {0}")]
    Io(#[from] std::io::Error),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PermissionStatus {
    pub screen_recording: bool,
    pub microphone: bool,
    pub platform: String,
    pub note: Option<String>,
}

/// Cross-platform capture contract shared by native OS backends and SyntheticBackend.
pub trait CaptureBackend: Send + Sync {
    fn backend_name(&self) -> &'static str;
    fn permissions(&self) -> PermissionStatus;
    fn list_displays(&self) -> Result<Vec<DisplayInfo>, CaptureError>;
    fn list_windows(&self) -> Result<Vec<WindowInfo>, CaptureError> {
        Ok(Vec::new())
    }
    fn capture_display(&self, display_id: u32) -> Result<CaptureFrame, CaptureError>;

    fn capture_window(&self, _window_id: u32) -> Result<CaptureFrame, CaptureError> {
        Err(CaptureError::WindowCaptureUnsupported)
    }

    fn capture_region(
        &self,
        display_id: u32,
        local_logical_region: Rect,
    ) -> Result<CaptureFrame, CaptureError> {
        let displays = self.list_displays()?;
        let display = displays
            .into_iter()
            .find(|d| d.id == display_id)
            .ok_or(CaptureError::DisplayNotFound(display_id))?;

        let full = self.capture_display(display_id)?;
        let phys_rect = display.logical_region_to_physical(local_logical_region);
        full.crop(phys_rect)
    }
}

/// Return the default native backend for the current operating system.
pub fn default_backend() -> Box<dyn CaptureBackend> {
    #[cfg(target_os = "macos")]
    {
        Box::new(macos::MacOsBackend::new())
    }
    #[cfg(target_os = "windows")]
    {
        Box::new(windows::WindowsBackend::new())
    }
    #[cfg(target_os = "linux")]
    {
        Box::new(linux::LinuxBackend::new())
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        Box::new(synthetic::SyntheticBackend::default())
    }
}
