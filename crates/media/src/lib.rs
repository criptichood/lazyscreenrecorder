#[cfg(any(target_os = "windows", target_os = "linux"))]
pub mod desktop;
pub mod macos_helper;
pub mod staging;

#[cfg(not(target_os = "macos"))]
pub use desktop::generate_video_thumbnail_png;
#[cfg(not(target_os = "macos"))]
pub use desktop::ActiveDesktopRecording as ActivePlatformRecording;
#[cfg(not(target_os = "macos"))]
pub use desktop::ActiveMicMonitor as ActivePlatformMicMonitor;
#[cfg(target_os = "macos")]
pub use macos_helper::ActiveMacOsRecording as ActivePlatformRecording;
#[cfg(target_os = "macos")]
pub use macos_helper::ActiveMicMonitor as ActivePlatformMicMonitor;

use lsr_core::geometry::Rect;
use lsr_core::presets::{FramingMode, QualityPresetId};
use lsr_core::settings::{EncoderPreference, SeparateAudioFormat};
use serde::{Deserialize, Serialize};
use thiserror::Error;

pub use staging::{
    estimated_bytes_for_10min, motion_sidecar_path, OrphanedRecording, StagingManager,
};

#[derive(Debug, Error)]
pub enum MediaError {
    #[error("no suitable encoder available")]
    NoEncoder,
    #[error("recording already active")]
    AlreadyRecording,
    #[error("no active recording")]
    NotRecording,
    #[error("encoder/recorder failed: {0}")]
    Encoder(String),
    #[error("{0}")]
    InvalidPath(String),
    #[error("i/o error: {0}")]
    Io(#[from] std::io::Error),
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
}

fn default_mic_gain() -> f64 {
    1.0
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MicMonitorSample {
    pub level: f32,
    pub db: f32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EncoderKind {
    VideoToolboxHw,
    VideoToolboxSw,
    MediaFoundationHw,
    Nvenc,
    QuickSync,
    Amf,
    Vaapi,
    FfmpegLgplFallback,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EncoderCapability {
    pub kind: EncoderKind,
    pub display_name: String,
    pub codec: String,
    pub hardware_accelerated: bool,
    pub zero_copy: bool,
    pub available: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AudioInputDevice {
    pub id: String,
    pub name: String,
    pub manufacturer: String,
    pub is_default: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RecordingConfig {
    pub display_id: u32,
    pub framing_mode: FramingMode,
    /// Optional display-local logical crop rect (used for Custom Region, 16:9 on 16:10, or 9:16 Portrait).
    pub crop_rect: Option<Rect>,
    pub preset_id: QualityPresetId,
    pub output_width: u32,
    pub output_height: u32,
    pub fps: u32,
    pub bitrate_mbps: u32,
    pub capture_mic: bool,
    pub mic_device_id: Option<String>,
    #[serde(default = "default_mic_gain")]
    pub mic_gain: f64,
    #[serde(default)]
    pub voice_limiter: bool,
    pub capture_system_audio: bool,
    pub show_cursor: bool,
    pub encoder_preference: EncoderPreference,
    pub save_separate_audio: bool,
    pub separate_audio_format: SeparateAudioFormat,
    /// When true (Dual Mode), the 9:16 mobile crop follows the cursor across the
    /// recorded frame and a motion sidecar is written beside the staged master.
    #[serde(default)]
    pub mouse_follow: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RecordingPhase {
    Idle,
    Recording,
    Paused,
    Finalizing,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RecordingTelemetry {
    pub phase: RecordingPhase,
    pub elapsed_ms: u64,
    pub mic_level: f32,
    pub system_level: f32,
    #[serde(default)]
    pub mic_muted: bool,
    /// True when the active recording is tracking the cursor for a 9:16 portrait crop.
    #[serde(default)]
    pub mouse_follow: bool,
    /// True while mouse-follow panning is locked at its current crop position.
    #[serde(default)]
    pub mouse_follow_paused: bool,
    pub dropped_frames: u64,
    pub active_encoder: String,
    pub staging_video_path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CompletedRecording {
    pub video_path: String,
    pub separate_audio_path: Option<String>,
    pub duration_ms: u64,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub size_bytes: u64,
    pub active_encoder: String,
    pub is_dual_mode: bool,
    /// True when the recording captured a cursor-follow motion trajectory for the 9:16 crop.
    #[serde(default)]
    pub follow_mouse: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DualExportRequest {
    pub master_path: String,
    pub separate_audio_path: Option<String>,
    pub master_width: u32,
    pub master_height: u32,
    pub fps: u32,
    pub desktop_width: u32,
    pub desktop_height: u32,
    pub mobile_width: u32,
    pub mobile_height: u32,
    /// Horizontal offset in `[-1.0, 1.0]` (`0.0` = center).
    pub mobile_offset_ratio: f64,
    pub desktop_output_path: String,
    pub mobile_output_path: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DualExportResult {
    pub desktop_path: String,
    pub mobile_path: String,
    pub audio_path: Option<String>,
    pub desktop_bytes: u64,
    pub mobile_bytes: u64,
    pub elapsed_ms: u64,
}

/// Choose the best encoder from probed capabilities given the user's preference.
pub fn select_best_encoder(
    caps: &[EncoderCapability],
    pref: EncoderPreference,
) -> Option<&EncoderCapability> {
    let available: Vec<&EncoderCapability> = caps.iter().filter(|c| c.available).collect();
    match pref {
        EncoderPreference::SoftwareOnly => available
            .iter()
            .copied()
            .find(|c| !c.hardware_accelerated)
            .or_else(|| available.first().copied()),
        EncoderPreference::Auto | EncoderPreference::PreferHardware => available
            .iter()
            .copied()
            .find(|c| c.hardware_accelerated && c.zero_copy)
            .or_else(|| available.iter().copied().find(|c| c.hardware_accelerated))
            .or_else(|| available.first().copied()),
    }
}

/// Return platform baseline encoder capabilities.
pub fn probe_baseline_encoders() -> Vec<EncoderCapability> {
    #[cfg(target_os = "macos")]
    {
        vec![
            EncoderCapability {
                kind: EncoderKind::VideoToolboxHw,
                display_name: "VideoToolbox H.264 (Hardware)".into(),
                codec: "h264".into(),
                hardware_accelerated: true,
                zero_copy: true,
                available: true,
            },
            EncoderCapability {
                kind: EncoderKind::VideoToolboxSw,
                display_name: "VideoToolbox H.264 (Software)".into(),
                codec: "h264".into(),
                hardware_accelerated: false,
                zero_copy: false,
                available: true,
            },
        ]
    }
    #[cfg(target_os = "windows")]
    {
        let available = desktop::find_ffmpeg().is_ok();
        vec![
            EncoderCapability {
                kind: EncoderKind::MediaFoundationHw,
                display_name: "FFmpeg H.264 Encoder".into(),
                codec: "h264".into(),
                hardware_accelerated: false,
                zero_copy: false,
                available,
            },
            EncoderCapability {
                kind: EncoderKind::FfmpegLgplFallback,
                display_name: "LGPL FFmpeg Fallback".into(),
                codec: "h264".into(),
                hardware_accelerated: false,
                zero_copy: false,
                available,
            },
        ]
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let available = desktop::find_ffmpeg().is_ok();
        vec![
            EncoderCapability {
                kind: EncoderKind::Vaapi,
                display_name: "VAAPI H.264 (Hardware)".into(),
                codec: "h264".into(),
                hardware_accelerated: true,
                zero_copy: true,
                available: false,
            },
            EncoderCapability {
                kind: EncoderKind::FfmpegLgplFallback,
                display_name: "FFmpeg H.264".into(),
                codec: "h264".into(),
                hardware_accelerated: false,
                zero_copy: false,
                available,
            },
        ]
    }
}

/// List available microphone input devices on the current OS.
pub fn list_audio_inputs() -> Result<Vec<AudioInputDevice>, MediaError> {
    #[cfg(target_os = "macos")]
    {
        macos_helper::list_audio_inputs()
    }
    #[cfg(not(target_os = "macos"))]
    {
        desktop::list_audio_inputs()
    }
}

/// Export both 16:9 desktop and 9:16 mobile outputs from a hi-res Dual Mode master recording.
pub fn export_dual_outputs(req: &DualExportRequest) -> Result<DualExportResult, MediaError> {
    #[cfg(target_os = "macos")]
    {
        macos_helper::export_dual_outputs(req)
    }
    #[cfg(not(target_os = "macos"))]
    {
        desktop::export_dual_outputs(req)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prefers_zero_copy_hw_in_auto_mode_and_respects_sw_override() {
        let caps = vec![
            EncoderCapability {
                kind: EncoderKind::VideoToolboxSw,
                display_name: "SW".into(),
                codec: "h264".into(),
                hardware_accelerated: false,
                zero_copy: false,
                available: true,
            },
            EncoderCapability {
                kind: EncoderKind::VideoToolboxHw,
                display_name: "HW".into(),
                codec: "h264".into(),
                hardware_accelerated: true,
                zero_copy: true,
                available: true,
            },
        ];
        assert_eq!(
            select_best_encoder(&caps, EncoderPreference::Auto)
                .unwrap()
                .kind,
            EncoderKind::VideoToolboxHw
        );
        assert_eq!(
            select_best_encoder(&caps, EncoderPreference::SoftwareOnly)
                .unwrap()
                .kind,
            EncoderKind::VideoToolboxSw
        );
    }
}
