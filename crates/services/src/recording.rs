use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use lsr_media::{
    CompletedRecording, MediaError, OrphanedRecording, RecordingConfig, RecordingTelemetry,
    StagingManager,
};
use thiserror::Error;

#[cfg(target_os = "macos")]
use lsr_media::macos_helper::ActiveMacOsRecording;

#[derive(Debug, Error)]
pub enum RecordingServiceError {
    #[error("A recording is already in progress.")]
    AlreadyRecording,
    #[error("No active recording")]
    NotRecording,
    #[error("Screen recording backend for this OS arrives in Phase 4.")]
    StartUnsupported,
    #[error("Not supported on this OS yet")]
    Unsupported,
    #[error("recording state is unavailable")]
    StateUnavailable,
    #[error(transparent)]
    Media(#[from] MediaError),
}

struct RecordingInner {
    start_lock: Mutex<()>,
    #[cfg(target_os = "macos")]
    active: Mutex<Option<ActiveMacOsRecording>>,
}

#[derive(Clone)]
pub struct RecordingService {
    inner: Arc<RecordingInner>,
}

impl Default for RecordingService {
    fn default() -> Self {
        Self::new()
    }
}

impl RecordingService {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(RecordingInner {
                start_lock: Mutex::new(()),
                #[cfg(target_os = "macos")]
                active: Mutex::new(None),
            }),
        }
    }

    pub fn is_active(&self) -> bool {
        #[cfg(target_os = "macos")]
        {
            self.inner
                .active
                .lock()
                .map(|guard| guard.is_some())
                .unwrap_or(false)
        }
        #[cfg(not(target_os = "macos"))]
        {
            false
        }
    }

    pub fn current_telemetry(&self) -> Option<RecordingTelemetry> {
        #[cfg(target_os = "macos")]
        {
            self.inner
                .active
                .lock()
                .ok()
                .and_then(|guard| guard.as_ref().map(|rec| rec.current_telemetry()))
        }
        #[cfg(not(target_os = "macos"))]
        {
            None
        }
    }

    pub fn start<F, E, G>(
        &self,
        config: &RecordingConfig,
        on_telemetry: F,
        on_error: E,
        on_follow: G,
    ) -> Result<(), RecordingServiceError>
    where
        F: Fn(RecordingTelemetry) + Send + 'static,
        E: Fn(String) + Send + 'static,
        G: Fn(f64) + Send + 'static,
    {
        #[cfg(target_os = "macos")]
        {
            let _start_guard = self
                .inner
                .start_lock
                .lock()
                .map_err(|_| RecordingServiceError::StateUnavailable)?;
            let mut active = self
                .inner
                .active
                .lock()
                .map_err(|_| RecordingServiceError::StateUnavailable)?;
            if active.is_some() {
                return Err(RecordingServiceError::AlreadyRecording);
            }
            let staging = StagingManager::default_dir()?;
            let weak_inner = Arc::downgrade(&self.inner);
            let on_error_wrapped = move |message: String| {
                if let Some(inner) = weak_inner.upgrade() {
                    if let Ok(mut active) = inner.active.lock() {
                        let _ = active.take();
                    }
                }
                on_error(message);
            };
            let recording = ActiveMacOsRecording::start(
                config,
                &staging,
                on_telemetry,
                on_error_wrapped,
                on_follow,
            )?;
            *active = Some(recording);
            Ok(())
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = (config, on_telemetry, on_error, on_follow);
            Err(RecordingServiceError::StartUnsupported)
        }
    }

    pub fn stop(&self) -> Result<CompletedRecording, RecordingServiceError> {
        #[cfg(target_os = "macos")]
        {
            let recording = self
                .inner
                .active
                .lock()
                .map_err(|_| RecordingServiceError::StateUnavailable)?
                .take()
                .ok_or(RecordingServiceError::NotRecording)?;
            recording.stop().map_err(RecordingServiceError::Media)
        }
        #[cfg(not(target_os = "macos"))]
        {
            Err(RecordingServiceError::Unsupported)
        }
    }

    pub fn pause(&self) -> Result<(), RecordingServiceError> {
        #[cfg(target_os = "macos")]
        {
            let mut active = self
                .inner
                .active
                .lock()
                .map_err(|_| RecordingServiceError::StateUnavailable)?;
            let recording = active
                .as_mut()
                .ok_or(RecordingServiceError::NotRecording)?;
            recording.pause().map_err(RecordingServiceError::Media)
        }
        #[cfg(not(target_os = "macos"))]
        {
            Err(RecordingServiceError::Unsupported)
        }
    }

    pub fn resume(&self) -> Result<(), RecordingServiceError> {
        #[cfg(target_os = "macos")]
        {
            let mut active = self
                .inner
                .active
                .lock()
                .map_err(|_| RecordingServiceError::StateUnavailable)?;
            let recording = active
                .as_mut()
                .ok_or(RecordingServiceError::NotRecording)?;
            recording.resume().map_err(RecordingServiceError::Media)
        }
        #[cfg(not(target_os = "macos"))]
        {
            Err(RecordingServiceError::Unsupported)
        }
    }

    pub fn set_mic_muted(&self, muted: bool) -> Result<(), RecordingServiceError> {
        #[cfg(target_os = "macos")]
        {
            let mut active = self
                .inner
                .active
                .lock()
                .map_err(|_| RecordingServiceError::StateUnavailable)?;
            let recording = active
                .as_mut()
                .ok_or(RecordingServiceError::NotRecording)?;
            recording
                .set_mic_muted(muted)
                .map_err(RecordingServiceError::Media)
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = muted;
            Ok(())
        }
    }

    pub fn set_mouse_follow_paused(&self, paused: bool) -> Result<(), RecordingServiceError> {
        #[cfg(target_os = "macos")]
        {
            let mut active = self
                .inner
                .active
                .lock()
                .map_err(|_| RecordingServiceError::StateUnavailable)?;
            let recording = active
                .as_mut()
                .ok_or(RecordingServiceError::NotRecording)?;
            recording
                .set_mouse_follow_paused(paused)
                .map_err(RecordingServiceError::Media)
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = paused;
            Ok(())
        }
    }

    pub fn shutdown(&self) {
        #[cfg(target_os = "macos")]
        {
            let recording = self
                .inner
                .active
                .lock()
                .ok()
                .and_then(|mut active| active.take());
            if let Some(recording) = recording {
                let _ = recording.stop();
            }
        }
    }

    pub fn verify_staged_file(&self, path: &str) -> Result<PathBuf, RecordingServiceError> {
        let staging = StagingManager::default_dir()?;
        Ok(staging.verify_staged_file(path)?)
    }

    pub fn list_staged_recordings(&self) -> Result<Vec<OrphanedRecording>, RecordingServiceError> {
        let staging = StagingManager::default_dir()?;
        Ok(staging.list_orphaned_recordings()?)
    }

    pub fn discard_staged_recording(&self, path: &str) -> Result<(), RecordingServiceError> {
        let staging = StagingManager::default_dir()?;
        let safe_path = staging.verify_staged_file(path)?;
        Ok(staging.remove_staged_recording(&safe_path)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inactive_service_reports_no_state() {
        let service = RecordingService::new();
        assert!(!service.is_active());
        assert!(service.current_telemetry().is_none());
        service.shutdown();
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn inactive_service_rejects_lifecycle_calls() {
        let service = RecordingService::new();
        assert!(matches!(service.stop(), Err(RecordingServiceError::NotRecording)));
        assert!(matches!(service.pause(), Err(RecordingServiceError::NotRecording)));
        assert!(matches!(service.resume(), Err(RecordingServiceError::NotRecording)));
        assert!(matches!(
            service.set_mic_muted(true),
            Err(RecordingServiceError::NotRecording)
        ));
        assert!(matches!(
            service.set_mouse_follow_paused(true),
            Err(RecordingServiceError::NotRecording)
        ));
    }

    #[test]
    fn staged_discard_rejects_paths_outside_staging() {
        let service = RecordingService::new();
        let outside = std::env::temp_dir().join("lsr_service_outside_guard.txt");
        std::fs::write(&outside, b"safe").unwrap();
        let result = service.discard_staged_recording(outside.to_str().unwrap());
        assert!(result.is_err());
        let _ = std::fs::remove_file(outside);
    }
}
