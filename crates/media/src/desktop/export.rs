use std::path::Path;
use std::time::Instant;

use lsr_core::geometry::{centered_16x9_crop, dual_mode_portrait_crop};
use lsr_core::settings::EncoderPreference;

use crate::desktop::ffmpeg::{
    find_ffmpeg, find_vaapi_render_device, run_ffmpeg_checked, select_desktop_encoders,
};
use crate::desktop::motion::{simplify_motion_keyframes, FollowMotionFile};
use crate::{
    build_export_ffmpeg_args, motion_sidecar_path, run_with_encoder_fallback, DualExportRequest,
    DualExportResult, MediaError,
};

pub fn export_dual_outputs(req: &DualExportRequest) -> Result<DualExportResult, MediaError> {
    let ffmpeg = find_ffmpeg()?;
    let staged = crate::StagingManager::default_dir()?;
    let safe_master = staged.verify_staged_file(&req.master_path)?;
    let elapsed = Instant::now();

    let desktop_crop = centered_16x9_crop(req.master_width, req.master_height);
    let mobile_crop =
        dual_mode_portrait_crop(req.master_width, req.master_height, req.mobile_offset_ratio);
    let desktop_w = (req.desktop_width & !1).max(2);
    let desktop_h = (req.desktop_height & !1).max(2);
    let mobile_w = (req.mobile_width & !1).max(2);
    let mobile_h = (req.mobile_height & !1).max(2);

    let mut desktop_bytes = 0u64;
    let mut mobile_bytes = 0u64;

    if !req.desktop_output_path.is_empty() {
        let filter = format!(
            "crop={}:{}:{}:{},scale={}:{}:flags=lanczos",
            desktop_crop.width,
            desktop_crop.height,
            desktop_crop.x,
            desktop_crop.y,
            desktop_w,
            desktop_h
        );
        run_variant(
            &ffmpeg,
            &safe_master,
            &filter,
            &req.desktop_output_path,
            req.encoder_preference,
        )?;
        desktop_bytes = std::fs::metadata(&req.desktop_output_path)
            .map(|meta| meta.len())
            .unwrap_or(0);
    }

    if !req.mobile_output_path.is_empty() {
        let motion_path = motion_sidecar_path(Path::new(&req.master_path));
        let motion = std::fs::read(&motion_path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<FollowMotionFile>(&bytes).ok());
        let filter = if let Some(motion) = motion {
            let points: Vec<(f64, f64)> = motion
                .keyframes
                .iter()
                .filter(|k| k.t.is_finite() && k.pos.is_finite())
                .map(|k| (k.t.max(0.0), k.pos.clamp(0.0, 1.0)))
                .collect();
            if let Some(expr) = motion_x_expression(
                &points,
                f64::from(mobile_crop_slack(req, mobile_crop.width)),
            ) {
                format!(
                    "crop=w={}:h={}:x='{}':y={},scale={}:{}:flags=lanczos",
                    mobile_crop.width, mobile_crop.height, expr, mobile_crop.y, mobile_w, mobile_h
                )
            } else {
                mobile_static_filter(req, mobile_crop, mobile_w, mobile_h)
            }
        } else {
            mobile_static_filter(req, mobile_crop, mobile_w, mobile_h)
        };
        run_variant(
            &ffmpeg,
            &safe_master,
            &filter,
            &req.mobile_output_path,
            req.encoder_preference,
        )?;
        mobile_bytes = std::fs::metadata(&req.mobile_output_path)
            .map(|meta| meta.len())
            .unwrap_or(0);
    }

    Ok(DualExportResult {
        desktop_path: req.desktop_output_path.clone(),
        mobile_path: req.mobile_output_path.clone(),
        audio_path: None,
        desktop_bytes,
        mobile_bytes,
        elapsed_ms: elapsed.elapsed().as_millis() as u64,
    })
}

fn mobile_crop_slack(req: &DualExportRequest, mobile_crop_width: u32) -> u32 {
    req.master_width.saturating_sub(mobile_crop_width)
}

fn mobile_static_filter(
    req: &DualExportRequest,
    crop: lsr_core::geometry::Rect,
    mobile_w: u32,
    mobile_h: u32,
) -> String {
    let _ = req;
    format!(
        "crop={}:{}:{}:{},scale={}:{}:flags=lanczos",
        crop.width, crop.height, crop.x, crop.y, mobile_w, mobile_h
    )
}

fn run_variant(
    ffmpeg: &Path,
    master: &Path,
    base_video_filter: &str,
    output_path: &str,
    encoder_preference: EncoderPreference,
) -> Result<(), MediaError> {
    if let Some(parent) = Path::new(output_path).parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent).map_err(|err| {
                MediaError::Encoder(format!("Could not create export folder: {err}"))
            })?;
        }
    }
    let candidates = select_desktop_encoders(ffmpeg, encoder_preference);
    let vaapi_device = find_vaapi_render_device();
    let master_str = master.display().to_string();
    run_with_encoder_fallback(&candidates, |encoder| {
        let _ = std::fs::remove_file(output_path);
        let args = build_export_ffmpeg_args(
            encoder,
            &master_str,
            base_video_filter,
            output_path,
            vaapi_device.as_deref(),
        );
        let result = run_ffmpeg_checked(ffmpeg, &args, "Dual export failed").map(|_| ());
        if result.is_err() {
            let _ = std::fs::remove_file(output_path);
        }
        result
    })
    .map(|_| ())
}

pub(crate) fn motion_x_expression(points: &[(f64, f64)], slack: f64) -> Option<String> {
    if points.is_empty() {
        return None;
    }
    let mut cleaned = points.to_vec();
    cleaned.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    let mut samples: Vec<(f64, f64)> = Vec::new();
    for point in cleaned {
        if let Some(last) = samples.last() {
            if point.0 - last.0 < 0.001 {
                let idx = samples.len() - 1;
                samples[idx] = point;
                continue;
            }
        }
        samples.push(point);
    }
    if samples.is_empty() {
        return None;
    }
    if samples[0].0 > 0.001 {
        samples.insert(0, (0.0, samples[0].1));
    }
    let simplified = simplify_motion_keyframes(&samples, 0.0015);
    if simplified.is_empty() {
        return None;
    }
    if simplified.len() == 1 {
        return Some(format!("{:.3}", simplified[0].1 * slack));
    }
    let last = simplified[simplified.len() - 1];
    let mut expr = format!("{:.3}", last.1 * slack);
    for idx in (0..simplified.len() - 1).rev() {
        let (t0, p0) = simplified[idx];
        let (t1, p1) = simplified[idx + 1];
        let span = (t1 - t0).max(1e-6);
        let x0 = p0 * slack;
        let dx = (p1 - p0) * slack;
        let lerp = if t0 <= 1e-6 {
            format!("{x0:.3}+{dx:.3}*t/{span:.3}")
        } else {
            format!("{x0:.3}+{dx:.3}*(t-{t0:.3})/{span:.3}")
        };
        expr = format!("if(lt(t,{t1:.3}),{lerp},{expr})");
    }
    Some(expr)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn motion_expression_handles_single_and_multi_segment_paths() {
        assert_eq!(
            motion_x_expression(&[(0.0, 0.5)], 1000.0).as_deref(),
            Some("500.000")
        );
        let expr = motion_x_expression(&[(0.0, 0.0), (2.0, 1.0)], 1000.0).unwrap();
        assert!(expr.contains("if(lt(t,2.000)"));
        assert!(expr.contains("0.000+1000.000*t/2.000"));
        assert!(expr.ends_with("1000.000)"));
    }
}
