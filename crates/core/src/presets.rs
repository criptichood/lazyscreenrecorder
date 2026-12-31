use serde::{Deserialize, Serialize};

use crate::geometry::dual_mode_portrait_crop;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FramingMode {
    Desktop16x9,
    Portrait9x16,
    CustomRegion,
    DualMode,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum QualityPresetId {
    YouTube4k,
    YouTube1440p,
    YouTube1080p,
    Compact720p,
    Mobile1080p,
    Mobile720p,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct QualityPreset {
    pub id: QualityPresetId,
    pub label: String,
    pub width: u32,
    pub height: u32,
    pub is_portrait: bool,
    pub bitrate_30fps_mbps: u32,
    pub bitrate_60fps_mbps: u32,
    pub selectable: bool,
    pub warning: Option<String>,
}

/// Evaluate all presets against the selected source's physical dimensions.
/// Enforces the no-upscale rule (disables presets larger than the source) and
/// warns when a Dual Mode mobile crop would upscale on shorter displays.
pub fn presets_for_source(source_w: u32, source_h: u32) -> Vec<QualityPreset> {
    let portrait_crop = dual_mode_portrait_crop(source_w, source_h, 0.0);

    let specs = [
        (
            QualityPresetId::YouTube4k,
            "YouTube 4K",
            3840,
            2160,
            false,
            35,
            50,
        ),
        (
            QualityPresetId::YouTube1440p,
            "YouTube 1440p QHD",
            2560,
            1440,
            false,
            16,
            24,
        ),
        (
            QualityPresetId::YouTube1080p,
            "YouTube 1080p HD",
            1920,
            1080,
            false,
            8,
            12,
        ),
        (
            QualityPresetId::Compact720p,
            "720p Compact",
            1280,
            720,
            false,
            5,
            6,
        ),
        (
            QualityPresetId::Mobile1080p,
            "Mobile 1080p (9:16)",
            1080,
            1920,
            true,
            8,
            12,
        ),
        (
            QualityPresetId::Mobile720p,
            "Mobile 720p (9:16)",
            720,
            1280,
            true,
            5,
            6,
        ),
    ];

    specs
        .into_iter()
        .map(|(id, label, w, h, is_portrait, b30, b60)| {
            let (avail_w, avail_h) = if is_portrait {
                (portrait_crop.width, portrait_crop.height)
            } else {
                (source_w, source_h)
            };

            let selectable = avail_w >= w && avail_h >= h;
            let warning = if !selectable {
                Some(format!(
                    "Source ({avail_w} × {avail_h}) is smaller than {w} × {h} - would require upscaling"
                ))
            } else {
                None
            };

            QualityPreset {
                id,
                label: label.to_string(),
                width: w,
                height: h,
                is_portrait,
                bitrate_30fps_mbps: b30,
                bitrate_60fps_mbps: b60,
                selectable,
                warning,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retina_disables_4k_but_enables_1440p_and_mobile_1080p() {
        let list = presets_for_source(3584, 2240);
        let find = |id| list.iter().find(|p| p.id == id).unwrap();
        assert!(!find(QualityPresetId::YouTube4k).selectable);
        assert!(find(QualityPresetId::YouTube1440p).selectable);
        assert!(find(QualityPresetId::YouTube1080p).selectable);
        assert!(find(QualityPresetId::Mobile1080p).selectable);
    }

    #[test]
    fn external_2048x1152_warns_on_mobile_1080p() {
        let list = presets_for_source(2048, 1152);
        let find = |id| list.iter().find(|p| p.id == id).unwrap();
        assert!(find(QualityPresetId::YouTube1080p).selectable);
        assert!(!find(QualityPresetId::Mobile1080p).selectable);
        assert!(find(QualityPresetId::Mobile1080p).warning.is_some());
    }
}
