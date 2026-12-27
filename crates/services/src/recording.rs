use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use lsr_media::{
    CompletedRecording, MediaError, OrphanedRecording, RecordingConfig, RecordingPhase,
    RecordingTelemetry, StagingManager,
};
use serde::{Deserialize, Serialize};
use thiserror::Error;

#[cfg(target_os = "macos")]
use lsr_media::macos_helper::ActiveMacOsRecording;

#[derive(Debug, Error)]
pub enum RecordingServiceError {
    #[error("A recording is already in progress.")]
    AlreadyRecording,
    #[error("No active recording")]
    NotRecording,
    #[error("The active recording is controlled by another session.")]
    NotOwned,
    #[error("Screen recording backend for this OS arrives in Phase 4.")]
    StartUnsupported,
    #[error("Not supported on this OS yet")]
    Unsupported,
    #[error("recording state is unavailable")]
    StateUnavailable,
    #[error(transparent)]
    Media(#[from] MediaError),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum RecordingOrigin {
    User,
    Agent { token_id: String, session_id: String },
}

impl RecordingOrigin {
    pub fn is_agent(&self) -> bool {
        matches!(self, RecordingOrigin::Agent { .. })
    }

    pub fn agent_token_id(&self) -> Option<&str> {
        match self {
            RecordingOrigin::Agent { token_id, .. } => Some(token_id),
            RecordingOrigin::User => None,
        }
    }

    pub fn matches_agent(&self, token_id: Option<&str>, session_id: Option<&str>) -> bool {
        match self {
            RecordingOrigin::Agent {
                token_id: owner_token,
                session_id: owner_session,
            } => {
                token_id.map(|t| t == owner_token).unwrap_or(true)
                    && session_id.map(|s| s == owner_session).unwrap_or(true)
            }
            RecordingOrigin::User => false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RecordingSnapshot {
    pub active: bool,
    pub phase: Option<RecordingPhase>,
    pub origin: Option<RecordingOrigin>,
    pub telemetry: Option<RecordingTelemetry>,
    pub generation: Option<u64>,
}

#[cfg(target_os = "macos")]
struct ActiveRecording {
    recording: ActiveMacOsRecording,
    origin: RecordingOrigin,
    generation: u64,
}

struct RecordingInner {
    start_lock: Mutex<()>,
    next_generation: AtomicU64,
    #[cfg(target_os = "macos")]
    active: Mutex<Option<ActiveRecording>>,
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
                next_generation: AtomicU64::new(1),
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

    pub fn origin(&self) -> Option<RecordingOrigin> {
        #[cfg(target_os = "macos")]
        {
            self.inner
                .active
                .lock()
                .ok()
                .and_then(|guard| guard.as_ref().map(|active| active.origin.clone()))
        }
        #[cfg(not(target_os = "macos"))]
        {
            None
        }
    }

    pub fn snapshot(&self) -> RecordingSnapshot {
        #[cfg(target_os = "macos")]
        {
            self.inner
                .active
                .lock()
                .ok()
                .and_then(|guard| {
                    guard.as_ref().map(|active| {
                        let telemetry = active.recording.current_telemetry();
                        RecordingSnapshot {
                            active: true,
                            phase: Some(telemetry.phase),
                            origin: Some(active.origin.clone()),
                            telemetry: Some(telemetry),
                            generation: Some(active.generation),
                        }
                    })
                })
                .unwrap_or(RecordingSnapshot {
                    active: false,
                    phase: None,
                    origin: None,
                    telemetry: None,
                    generation: None,
                })
        }
        #[cfg(not(target_os = "macos"))]
        {
            RecordingSnapshot {
                active: false,
                phase: None,
                origin: None,
                telemetry: None,
                generation: None,
            }
        }
    }

    pub fn current_telemetry(&self) -> Option<RecordingTelemetry> {
        #[cfg(target_os = "macos")]
        {
            self.inner
                .active
                .lock()
                .ok()
                .and_then(|guard| guard.as_ref().map(|rec| rec.recording.current_telemetry()))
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
        self.start_for_origin(
            config,
            RecordingOrigin::User,
            on_telemetry,
            on_error,
            on_follow,
        )?;
        Ok(())
    }

    pub fn start_for_origin<F, E, G>(
        &self,
        config: &RecordingConfig,
        origin: RecordingOrigin,
        on_telemetry: F,
        on_error: E,
        on_follow: G,
    ) -> Result<u64, RecordingServiceError>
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
            let generation = self.inner.next_generation.fetch_add(1, Ordering::SeqCst);
            let staging = StagingManager::default_dir()?;
            let weak_inner = Arc::downgrade(&self.inner);
            let on_error_wrapped = move |message: String| {
                if let Some(inner) = weak_inner.upgrade() {
                    if let Ok(mut active) = inner.active.lock() {
                        if active
                            .as_ref()
                            .map(|rec| rec.generation == generation)
                            .unwrap_or(false)
                        {
                            let _ = active.take();
                        }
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
            *active = Some(ActiveRecording {
                recording,
                origin,
                generation,
            });
            Ok(generation)
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = (config, origin, on_telemetry, on_error, on_follow);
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
            recording
                .recording
                .stop()
                .map_err(RecordingServiceError::Media)
        }
        #[cfg(not(target_os = "macos"))]
        {
            Err(RecordingServiceError::Unsupported)
        }
    }

    pub fn stop_for_origin(
        &self,
        expected: &RecordingOrigin,
    ) -> Result<CompletedRecording, RecordingServiceError> {
        #[cfg(target_os = "macos")]
        {
            let recording = {
                let mut active = self
                    .inner
                    .active
                    .lock()
                    .map_err(|_| RecordingServiceError::StateUnavailable)?;
                match active.as_ref() {
                    None => return Err(RecordingServiceError::NotRecording),
                    Some(current) if &current.origin != expected => {
                        return Err(RecordingServiceError::NotOwned)
                    }
                    Some(_) => active.take(),
                }
            };
            let recording = recording.ok_or(RecordingServiceError::NotRecording)?;
            recording
                .recording
                .stop()
                .map_err(RecordingServiceError::Media)
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = expected;
            Err(RecordingServiceError::Unsupported)
        }
    }

    pub fn stop_agent_for_token(
        &self,
        token_id: &str,
    ) -> Result<Option<CompletedRecording>, RecordingServiceError> {
        #[cfg(target_os = "macos")]
        {
            let recording = {
                let mut active = self
                    .inner
                    .active
                    .lock()
                    .map_err(|_| RecordingServiceError::StateUnavailable)?;
                let matches = active
                    .as_ref()
                    .map(|current| current.origin.matches_agent(Some(token_id), None))
                    .unwrap_or(false);
                if matches {
                    active.take()
                } else {
                    None
                }
            };
            match recording {
                Some(recording) => recording
                    .recording
                    .stop()
                    .map(Some)
                    .map_err(RecordingServiceError::Media),
                None => Ok(None),
            }
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = token_id;
            Ok(None)
        }
    }

    pub fn stop_agent_any(&self) -> Result<Option<CompletedRecording>, RecordingServiceError> {
        #[cfg(target_os = "macos")]
        {
            let recording = {
                let mut active = self
                    .inner
                    .active
                    .lock()
                    .map_err(|_| RecordingServiceError::StateUnavailable)?;
                let matches = active
                    .as_ref()
                    .map(|current| current.origin.is_agent())
                    .unwrap_or(false);
                if matches {
                    active.take()
                } else {
                    None
                }
            };
            match recording {
                Some(recording) => recording
                    .recording
                    .stop()
                    .map(Some)
                    .map_err(RecordingServiceError::Media),
                None => Ok(None),
            }
        }
        #[cfg(not(target_os = "macos"))]
        {
            Ok(None)
        }
    }

    pub fn is_generation_active(&self, generation: u64) -> bool {
        #[cfg(target_os = "macos")]
        {
            self.inner
                .active
                .lock()
                .map(|active| {
                    active
                        .as_ref()
                        .map(|current| current.generation == generation)
                        .unwrap_or(false)
                })
                .unwrap_or(false)
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = generation;
            false
        }
    }

    pub fn stop_agent_generation(&self, generation: u64) -> Result<Option<CompletedRecording>, RecordingServiceError> {
        #[cfg(target_os = "macos")]
        {
            let recording = {
                let mut active = self
                    .inner
                    .active
                    .lock()
                    .map_err(|_| RecordingServiceError::StateUnavailable)?;
                let matches = active
                    .as_ref()
                    .map(|current| current.generation == generation && current.origin.is_agent())
                    .unwrap_or(false);
                if matches {
                    active.take()
                } else {
                    None
                }
            };
            match recording {
                Some(recording) => recording
                    .recording
                    .stop()
                    .map(Some)
                    .map_err(RecordingServiceError::Media),
                None => Ok(None),
            }
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = generation;
            Ok(None)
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
            recording.recording.pause().map_err(RecordingServiceError::Media)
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
            recording.recording.resume().map_err(RecordingServiceError::Media)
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
                .recording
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
                .recording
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
                let _ = recording.recording.stop();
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

    pub fn discard_completed_recording(
        &self,
        completed: &CompletedRecording,
    ) -> Result<(), RecordingServiceError> {
        let staging = StagingManager::default_dir()?;
        let safe_video = staging.verify_staged_file(&completed.video_path)?;
        staging.remove_staged_recording(&safe_video)?;
        if let Some(audio) = &completed.separate_audio_path {
            let safe_audio = staging.verify_staged_file(audio)?;
            staging.remove_staged_file(&safe_audio)?;
        }
        Ok(())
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
        assert!(!service.snapshot().active);
        assert!(service.origin().is_none());
        assert!(service.stop_agent_for_token("token").unwrap().is_none());
        assert!(service.stop_agent_any().unwrap().is_none());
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
        assert!(matches!(
            service.stop_for_origin(&RecordingOrigin::User),
            Err(RecordingServiceError::NotRecording)
        ));
    }

    #[test]
    fn origin_matching_distinguishes_user_and_agent_sessions() {
        let user = RecordingOrigin::User;
        assert!(!user.is_agent());
        assert!(!user.matches_agent(None, None));

        let agent = RecordingOrigin::Agent {
            token_id: "token-a".into(),
            session_id: "session-1".into(),
        };
        assert!(agent.is_agent());
        assert_eq!(agent.agent_token_id(), Some("token-a"));
        assert!(agent.matches_agent(Some("token-a"), Some("session-1")));
        assert!(!agent.matches_agent(Some("token-b"), None));
        assert!(!agent.matches_agent(None, Some("session-2")));
        let encoded = serde_json::to_value(&agent).unwrap();
        assert_eq!(encoded["kind"], "agent");
        let decoded: RecordingOrigin = serde_json::from_value(encoded).unwrap();
        assert_eq!(decoded, agent);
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
