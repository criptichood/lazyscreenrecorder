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

fn default_encoder_preference() -> EncoderPreference {
    EncoderPreference::Auto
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
    #[serde(default = "default_encoder_preference")]
    pub encoder_preference: EncoderPreference,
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
    #[cfg(any(target_os = "windows", target_os = "linux"))]
    {
        desktop::probe_encoder_capabilities()
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        vec![EncoderCapability {
            kind: EncoderKind::FfmpegLgplFallback,
            display_name: "FFmpeg H.264 (Software)".into(),
            codec: "h264".into(),
            hardware_accelerated: false,
            zero_copy: false,
            available: false,
        }]
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DesktopTarget {
    Windows,
    Linux,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum FfmpegH264Encoder {
    Nvenc,
    QuickSync,
    Amf,
    Vaapi,
    Libx264,
}

impl FfmpegH264Encoder {
    pub fn ffmpeg_name(self) -> &'static str {
        match self {
            FfmpegH264Encoder::Nvenc => "h264_nvenc",
            FfmpegH264Encoder::QuickSync => "h264_qsv",
            FfmpegH264Encoder::Amf => "h264_amf",
            FfmpegH264Encoder::Vaapi => "h264_vaapi",
            FfmpegH264Encoder::Libx264 => "libx264",
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            FfmpegH264Encoder::Nvenc => "NVENC H.264 (Hardware)",
            FfmpegH264Encoder::QuickSync => "QuickSync H.264 (Hardware)",
            FfmpegH264Encoder::Amf => "AMF H.264 (Hardware)",
            FfmpegH264Encoder::Vaapi => "VAAPI H.264 (Hardware)",
            FfmpegH264Encoder::Libx264 => "FFmpeg H.264 (Software)",
        }
    }

    pub fn kind(self) -> EncoderKind {
        match self {
            FfmpegH264Encoder::Nvenc => EncoderKind::Nvenc,
            FfmpegH264Encoder::QuickSync => EncoderKind::QuickSync,
            FfmpegH264Encoder::Amf => EncoderKind::Amf,
            FfmpegH264Encoder::Vaapi => EncoderKind::Vaapi,
            FfmpegH264Encoder::Libx264 => EncoderKind::FfmpegLgplFallback,
        }
    }

    pub fn hardware_accelerated(self) -> bool {
        !matches!(self, FfmpegH264Encoder::Libx264)
    }

    pub fn capability(self, available: bool) -> EncoderCapability {
        EncoderCapability {
            kind: self.kind(),
            display_name: self.display_name().into(),
            codec: "h264".into(),
            hardware_accelerated: self.hardware_accelerated(),
            zero_copy: false,
            available,
        }
    }
}

pub fn platform_hardware_encoder_order(platform: DesktopTarget) -> &'static [FfmpegH264Encoder] {
    match platform {
        DesktopTarget::Windows => &[
            FfmpegH264Encoder::Nvenc,
            FfmpegH264Encoder::QuickSync,
            FfmpegH264Encoder::Amf,
        ],
        DesktopTarget::Linux => &[
            FfmpegH264Encoder::Nvenc,
            FfmpegH264Encoder::Vaapi,
            FfmpegH264Encoder::QuickSync,
            FfmpegH264Encoder::Amf,
        ],
    }
}

pub fn parse_ffmpeg_h264_encoders(stdout: &str) -> Vec<FfmpegH264Encoder> {
    let mut found = Vec::new();
    for line in stdout.lines() {
        let mut parts = line.split_whitespace();
        let Some(flags) = parts.next() else {
            continue;
        };
        let Some(name) = parts.next() else {
            continue;
        };
        if flags.len() != 6 || !flags.starts_with('V') {
            continue;
        }
        let encoder = match name {
            "h264_nvenc" => Some(FfmpegH264Encoder::Nvenc),
            "h264_qsv" => Some(FfmpegH264Encoder::QuickSync),
            "h264_amf" => Some(FfmpegH264Encoder::Amf),
            "h264_vaapi" => Some(FfmpegH264Encoder::Vaapi),
            "libx264" => Some(FfmpegH264Encoder::Libx264),
            _ => None,
        };
        if let Some(enc) = encoder {
            if !found.contains(&enc) {
                found.push(enc);
            }
        }
    }
    found
}

pub fn select_ffmpeg_encoder_candidates(
    probed: &[FfmpegH264Encoder],
    pref: EncoderPreference,
    platform: DesktopTarget,
) -> Vec<FfmpegH264Encoder> {
    match pref {
        EncoderPreference::SoftwareOnly => vec![FfmpegH264Encoder::Libx264],
        EncoderPreference::Auto | EncoderPreference::PreferHardware => {
            let mut candidates: Vec<FfmpegH264Encoder> = platform_hardware_encoder_order(platform)
                .iter()
                .copied()
                .filter(|enc| probed.contains(enc))
                .collect();
            candidates.push(FfmpegH264Encoder::Libx264);
            candidates
        }
    }
}

pub fn desktop_capabilities_from_probed(
    probed: &[FfmpegH264Encoder],
    platform: DesktopTarget,
    ffmpeg_available: bool,
) -> Vec<EncoderCapability> {
    if !ffmpeg_available {
        return vec![FfmpegH264Encoder::Libx264.capability(false)];
    }
    let mut caps: Vec<EncoderCapability> = platform_hardware_encoder_order(platform)
        .iter()
        .copied()
        .filter(|enc| probed.contains(enc))
        .map(|enc| enc.capability(true))
        .collect();
    let has_sw = probed.contains(&FfmpegH264Encoder::Libx264);
    caps.push(FfmpegH264Encoder::Libx264.capability(has_sw));
    caps
}

pub fn build_recording_ffmpeg_args(
    encoder: FfmpegH264Encoder,
    output_width: u32,
    output_height: u32,
    fps: u32,
    bitrate_mbps: u32,
    output_path: &str,
    vaapi_device: Option<&str>,
) -> Vec<String> {
    let bitrate_k = format!("{}k", bitrate_mbps.max(1) * 1000);
    let mut args = vec![
        "-y".to_string(),
        "-hide_banner".to_string(),
        "-loglevel".to_string(),
        "error".to_string(),
    ];
    if encoder == FfmpegH264Encoder::Vaapi {
        args.extend([
            "-vaapi_device".to_string(),
            vaapi_device.unwrap_or("/dev/dri/renderD128").to_string(),
        ]);
    }
    args.extend([
        "-f".to_string(),
        "rawvideo".to_string(),
        "-pixel_format".to_string(),
        "rgba".to_string(),
        "-video_size".to_string(),
        format!("{output_width}x{output_height}"),
        "-framerate".to_string(),
        fps.to_string(),
        "-i".to_string(),
        "-".to_string(),
        "-an".to_string(),
    ]);
    match encoder {
        FfmpegH264Encoder::Libx264 => {
            args.extend([
                "-c:v".to_string(),
                "libx264".to_string(),
                "-preset".to_string(),
                "veryfast".to_string(),
                "-pix_fmt".to_string(),
                "yuv420p".to_string(),
                "-b:v".to_string(),
                bitrate_k,
            ]);
        }
        FfmpegH264Encoder::Nvenc => {
            args.extend([
                "-c:v".to_string(),
                "h264_nvenc".to_string(),
                "-preset".to_string(),
                "p4".to_string(),
                "-pix_fmt".to_string(),
                "yuv420p".to_string(),
                "-b:v".to_string(),
                bitrate_k,
            ]);
        }
        FfmpegH264Encoder::QuickSync => {
            args.extend([
                "-c:v".to_string(),
                "h264_qsv".to_string(),
                "-preset".to_string(),
                "veryfast".to_string(),
                "-pix_fmt".to_string(),
                "nv12".to_string(),
                "-b:v".to_string(),
                bitrate_k,
            ]);
        }
        FfmpegH264Encoder::Amf => {
            args.extend([
                "-c:v".to_string(),
                "h264_amf".to_string(),
                "-quality".to_string(),
                "speed".to_string(),
                "-pix_fmt".to_string(),
                "yuv420p".to_string(),
                "-b:v".to_string(),
                bitrate_k,
            ]);
        }
        FfmpegH264Encoder::Vaapi => {
            args.extend([
                "-vf".to_string(),
                "format=nv12,hwupload".to_string(),
                "-c:v".to_string(),
                "h264_vaapi".to_string(),
                "-b:v".to_string(),
                bitrate_k,
            ]);
        }
    }
    args.extend([
        "-movflags".to_string(),
        "+frag_keyframe+empty_moov+default_base_moof".to_string(),
        output_path.to_string(),
    ]);
    args
}

pub fn build_export_ffmpeg_args(
    encoder: FfmpegH264Encoder,
    master_path: &str,
    base_video_filter: &str,
    output_path: &str,
    vaapi_device: Option<&str>,
) -> Vec<String> {
    let mut args = vec![
        "-y".to_string(),
        "-hide_banner".to_string(),
        "-loglevel".to_string(),
        "error".to_string(),
    ];
    if encoder == FfmpegH264Encoder::Vaapi {
        args.extend([
            "-vaapi_device".to_string(),
            vaapi_device.unwrap_or("/dev/dri/renderD128").to_string(),
        ]);
    }
    let video_filter = match encoder {
        FfmpegH264Encoder::Vaapi => format!("{base_video_filter},format=nv12,hwupload"),
        FfmpegH264Encoder::QuickSync => format!("{base_video_filter},format=nv12"),
        _ => format!("{base_video_filter},format=yuv420p"),
    };
    args.extend([
        "-i".to_string(),
        master_path.to_string(),
        "-vf".to_string(),
        video_filter,
        "-map".to_string(),
        "0:v:0".to_string(),
        "-map".to_string(),
        "0:a?".to_string(),
    ]);
    match encoder {
        FfmpegH264Encoder::Libx264 => {
            args.extend([
                "-c:v".to_string(),
                "libx264".to_string(),
                "-preset".to_string(),
                "veryfast".to_string(),
                "-crf".to_string(),
                "18".to_string(),
                "-pix_fmt".to_string(),
                "yuv420p".to_string(),
            ]);
        }
        FfmpegH264Encoder::Nvenc => {
            args.extend([
                "-c:v".to_string(),
                "h264_nvenc".to_string(),
                "-preset".to_string(),
                "p4".to_string(),
                "-cq".to_string(),
                "19".to_string(),
                "-pix_fmt".to_string(),
                "yuv420p".to_string(),
            ]);
        }
        FfmpegH264Encoder::QuickSync => {
            args.extend([
                "-c:v".to_string(),
                "h264_qsv".to_string(),
                "-preset".to_string(),
                "veryfast".to_string(),
                "-global_quality".to_string(),
                "20".to_string(),
                "-pix_fmt".to_string(),
                "nv12".to_string(),
            ]);
        }
        FfmpegH264Encoder::Amf => {
            args.extend([
                "-c:v".to_string(),
                "h264_amf".to_string(),
                "-quality".to_string(),
                "balanced".to_string(),
                "-rc".to_string(),
                "cqp".to_string(),
                "-qp_i".to_string(),
                "18".to_string(),
                "-qp_p".to_string(),
                "20".to_string(),
                "-pix_fmt".to_string(),
                "yuv420p".to_string(),
            ]);
        }
        FfmpegH264Encoder::Vaapi => {
            args.extend([
                "-c:v".to_string(),
                "h264_vaapi".to_string(),
                "-qp".to_string(),
                "20".to_string(),
            ]);
        }
    }
    args.extend([
        "-c:a".to_string(),
        "aac".to_string(),
        "-b:a".to_string(),
        "192k".to_string(),
        "-movflags".to_string(),
        "+faststart".to_string(),
        output_path.to_string(),
    ]);
    args
}

pub fn run_with_encoder_fallback<T, F>(
    candidates: &[FfmpegH264Encoder],
    mut attempt: F,
) -> Result<(FfmpegH264Encoder, T), MediaError>
where
    F: FnMut(FfmpegH264Encoder) -> Result<T, MediaError>,
{
    let mut last_err: Option<MediaError> = None;
    for &encoder in candidates {
        match attempt(encoder) {
            Ok(value) => return Ok((encoder, value)),
            Err(err) => last_err = Some(err),
        }
    }
    Err(last_err.unwrap_or(MediaError::NoEncoder))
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

    #[test]
    fn parses_ffmpeg_encoders_output_for_h264_candidates() {
        let sample = r#"
Encoders:
 V..... = Video
 A..... = Audio
 ------
 V..... libx264              libx264 H.264 / AVC / MPEG-4 AVC / MPEG-4 part 10 (codec h264)
 V....D h264_nvenc           NVIDIA NVENC H.264 encoder (codec h264)
 V..... h264_qsv             H.264 / AVC (Intel Quick Sync Video acceleration) (codec h264)
 V....D h264_amf             AMD AMF H.264 Encoder (codec h264)
 V....D h264_vaapi           H.264/AVC (VAAPI) (codec h264)
 V....D h264_nvenc           duplicate line ignored
 A..... aac                  AAC (Advanced Audio Coding)
 V..... libvpx               libvpx VP8
"#;
        let parsed = parse_ffmpeg_h264_encoders(sample);
        assert_eq!(
            parsed,
            vec![
                FfmpegH264Encoder::Libx264,
                FfmpegH264Encoder::Nvenc,
                FfmpegH264Encoder::QuickSync,
                FfmpegH264Encoder::Amf,
                FfmpegH264Encoder::Vaapi,
            ]
        );
    }

    #[test]
    fn orders_candidates_by_platform_and_respects_preference() {
        let all = vec![
            FfmpegH264Encoder::Libx264,
            FfmpegH264Encoder::Amf,
            FfmpegH264Encoder::Vaapi,
            FfmpegH264Encoder::QuickSync,
            FfmpegH264Encoder::Nvenc,
        ];

        assert_eq!(
            select_ffmpeg_encoder_candidates(&all, EncoderPreference::Auto, DesktopTarget::Windows),
            vec![
                FfmpegH264Encoder::Nvenc,
                FfmpegH264Encoder::QuickSync,
                FfmpegH264Encoder::Amf,
                FfmpegH264Encoder::Libx264,
            ]
        );
        assert_eq!(
            select_ffmpeg_encoder_candidates(
                &all,
                EncoderPreference::PreferHardware,
                DesktopTarget::Linux,
            ),
            vec![
                FfmpegH264Encoder::Nvenc,
                FfmpegH264Encoder::Vaapi,
                FfmpegH264Encoder::QuickSync,
                FfmpegH264Encoder::Amf,
                FfmpegH264Encoder::Libx264,
            ]
        );
        assert_eq!(
            select_ffmpeg_encoder_candidates(
                &all,
                EncoderPreference::SoftwareOnly,
                DesktopTarget::Windows,
            ),
            vec![FfmpegH264Encoder::Libx264]
        );
        assert_eq!(
            select_ffmpeg_encoder_candidates(
                &[FfmpegH264Encoder::Libx264],
                EncoderPreference::Auto,
                DesktopTarget::Linux,
            ),
            vec![FfmpegH264Encoder::Libx264]
        );
    }

    #[test]
    fn builds_accurate_desktop_capabilities_from_probed_encoders() {
        let caps = desktop_capabilities_from_probed(
            &[FfmpegH264Encoder::Vaapi, FfmpegH264Encoder::Libx264],
            DesktopTarget::Linux,
            true,
        );
        assert_eq!(caps.len(), 2);
        assert_eq!(caps[0].kind, EncoderKind::Vaapi);
        assert!(caps[0].hardware_accelerated);
        assert!(caps[0].available);
        assert_eq!(caps[1].kind, EncoderKind::FfmpegLgplFallback);
        assert!(!caps[1].hardware_accelerated);
        assert!(caps[1].available);

        let missing = desktop_capabilities_from_probed(&[], DesktopTarget::Windows, false);
        assert_eq!(missing.len(), 1);
        assert!(!missing[0].available);
        assert!(!missing[0].hardware_accelerated);
    }

    #[test]
    fn builds_recording_and_export_args_for_hw_and_sw_encoders() {
        let vaapi_rec = build_recording_ffmpeg_args(
            FfmpegH264Encoder::Vaapi,
            1920,
            1080,
            60,
            12,
            "out.mp4",
            Some("/dev/dri/renderD129"),
        );
        assert!(vaapi_rec
            .windows(2)
            .any(|w| w == ["-vaapi_device", "/dev/dri/renderD129"]));
        assert!(vaapi_rec
            .windows(2)
            .any(|w| w == ["-vf", "format=nv12,hwupload"]));
        assert!(vaapi_rec.windows(2).any(|w| w == ["-c:v", "h264_vaapi"]));
        assert!(vaapi_rec.windows(2).any(|w| w == ["-b:v", "12000k"]));

        let nvenc_exp = build_export_ffmpeg_args(
            FfmpegH264Encoder::Nvenc,
            "master.mp4",
            "crop=1920:1080:0:0,scale=1920:1080:flags=lanczos",
            "desktop.mp4",
            None,
        );
        assert!(nvenc_exp.windows(2).any(|w| w == ["-c:v", "h264_nvenc"]));
        assert!(nvenc_exp.windows(2).any(|w| w == ["-c:a", "aac"]));
        assert!(nvenc_exp.windows(2).any(|w| w == ["-b:a", "192k"]));
        assert!(nvenc_exp
            .windows(2)
            .any(|w| w == ["-movflags", "+faststart"]));

        let sw_exp = build_export_ffmpeg_args(
            FfmpegH264Encoder::Libx264,
            "master.mp4",
            "crop=1080:1920:0:0,scale=1080:1920:flags=lanczos",
            "mobile.mp4",
            None,
        );
        assert!(sw_exp.windows(2).any(|w| w == ["-c:v", "libx264"]));
        assert!(sw_exp.windows(2).any(|w| w == ["-pix_fmt", "yuv420p"]));
    }

    #[test]
    fn runtime_fallback_selects_next_encoder_and_reports_actual_used() {
        let candidates = [
            FfmpegH264Encoder::Nvenc,
            FfmpegH264Encoder::QuickSync,
            FfmpegH264Encoder::Libx264,
        ];
        let mut tried = Vec::new();
        let (used, value) = run_with_encoder_fallback(&candidates, |enc| {
            tried.push(enc);
            if enc == FfmpegH264Encoder::Libx264 {
                Ok("ok")
            } else {
                Err(MediaError::Encoder(format!(
                    "{} unavailable",
                    enc.ffmpeg_name()
                )))
            }
        })
        .unwrap();
        assert_eq!(tried, candidates);
        assert_eq!(used, FfmpegH264Encoder::Libx264);
        assert_eq!(value, "ok");

        let err = run_with_encoder_fallback::<(), _>(&[FfmpegH264Encoder::Nvenc], |_| {
            Err(MediaError::Encoder("init failed".into()))
        })
        .unwrap_err();
        assert!(err.to_string().contains("init failed"));
    }
}
