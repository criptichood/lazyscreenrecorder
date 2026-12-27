pub mod capture;
pub mod recording;
pub mod status;

pub use capture::{clamp_region_to_display, CaptureService, CaptureStatus, CaptureTarget};
pub use recording::{RecordingService, RecordingServiceError};
pub use status::{service_status, ServiceStatus};
