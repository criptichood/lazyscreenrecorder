use lsr_core::settings::EncoderPreference;
use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum MediaError {
    #[error("no suitable encoder available")]
    NoEncoder,
    #[error("encoder failed: {0}")]
    Encoder(String),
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

/// Return platform baseline encoder capabilities (full 1-second synthetic probe wired in Phase 2).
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
        vec![
            EncoderCapability {
                kind: EncoderKind::MediaFoundationHw,
                display_name: "Media Foundation H.264 (Hardware)".into(),
                codec: "h264".into(),
                hardware_accelerated: true,
                zero_copy: true,
                available: true,
            },
            EncoderCapability {
                kind: EncoderKind::FfmpegLgplFallback,
                display_name: "LGPL FFmpeg Fallback".into(),
                codec: "h264".into(),
                hardware_accelerated: false,
                zero_copy: false,
                available: false,
            },
        ]
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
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
                display_name: "LGPL FFmpeg Fallback".into(),
                codec: "h264".into(),
                hardware_accelerated: false,
                zero_copy: false,
                available: true,
            },
        ]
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
            select_best_encoder(&caps, EncoderPreference::Auto).unwrap().kind,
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
