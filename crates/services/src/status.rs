use lsr_capture::PermissionStatus;
use lsr_media::RecordingPhase;
use serde::{Deserialize, Serialize};

use crate::recording::RecordingOrigin;
use crate::{CaptureService, RecordingService};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ServiceStatus {
    pub app_version: String,
    pub backend: String,
    pub permissions: PermissionStatus,
    pub recording_active: bool,
    pub recording_phase: Option<RecordingPhase>,
    pub recording_origin: Option<RecordingOrigin>,
}

pub fn service_status(capture: &CaptureService, recording: &RecordingService) -> ServiceStatus {
    let telemetry = recording.current_telemetry();
    ServiceStatus {
        app_version: lsr_core::APP_VERSION.to_string(),
        backend: capture.backend_name().to_string(),
        permissions: capture.permissions(),
        recording_active: recording.is_active(),
        recording_phase: telemetry.map(|summary| summary.phase),
        recording_origin: recording.origin(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use lsr_capture::synthetic::SyntheticBackend;

    #[test]
    fn service_status_reports_backend_permissions_and_idle_recording() {
        let capture = CaptureService::new(Box::new(SyntheticBackend::default()));
        let recording = RecordingService::new();
        let status = service_status(&capture, &recording);
        assert_eq!(status.app_version, lsr_core::APP_VERSION);
        assert_eq!(status.backend, "synthetic");
        assert!(status.permissions.screen_recording);
        assert!(!status.recording_active);
        assert!(status.recording_phase.is_none());
    }
}
