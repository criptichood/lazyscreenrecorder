use std::path::Path;
use std::time::Instant;

use lsr_core::geometry::Rect;
use serde::{Deserialize, Serialize};

pub(crate) const FOLLOW_DEAD_ZONE_HALF_WIDTH: f64 = 0.36;
pub(crate) const FOLLOW_SMOOTHING_RATE: f64 = 6.5;
pub(crate) const FOLLOW_MAX_SPEED: f64 = 1.8;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct FollowKeyframe {
    pub t: f64,
    pub pos: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct FollowMotionFile {
    pub version: u32,
    pub master_width: u32,
    pub master_height: u32,
    pub mobile_width: u32,
    pub keyframes: Vec<FollowKeyframe>,
}

pub(crate) struct CursorMapper {
    display_origin_x: f64,
    display_scale: f64,
    display_logical_width: f64,
    crop: Option<Rect>,
}

impl CursorMapper {
    pub(crate) fn new(
        display_origin_x: f64,
        display_scale: f64,
        display_logical_width: f64,
        crop: Option<Rect>,
    ) -> Self {
        Self {
            display_origin_x,
            display_scale: if display_scale.is_finite() && display_scale > 0.0 {
                display_scale
            } else {
                1.0
            },
            display_logical_width: display_logical_width.max(1.0),
            crop,
        }
    }

    pub(crate) fn cursor_u(&self) -> Option<f64> {
        let (raw_x, _) = global_cursor_position()?;
        let local_logical = if cfg!(target_os = "windows") {
            (raw_x - self.display_origin_x) / self.display_scale
        } else {
            raw_x / self.display_scale - self.display_origin_x
        };
        let (crop_x, crop_width) = match self.crop {
            Some(rect) => (f64::from(rect.x), f64::from(rect.width)),
            None => (0.0, self.display_logical_width),
        };
        if crop_width <= 0.0 {
            return None;
        }
        Some(((local_logical - crop_x) / crop_width).clamp(0.0, 1.0))
    }
}

#[cfg(target_os = "windows")]
fn global_cursor_position() -> Option<(f64, f64)> {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;
    let mut point = POINT::default();
    unsafe { GetCursorPos(&mut point) }.ok()?;
    Some((f64::from(point.x), f64::from(point.y)))
}

#[cfg(target_os = "linux")]
fn global_cursor_position() -> Option<(f64, f64)> {
    if std::env::var_os("WAYLAND_DISPLAY").is_some()
        || std::env::var_os("WAYLAND_SOCKET").is_some()
    {
        return None;
    }
    let (conn, screen_num) = xcb::Connection::connect(None).ok()?;
    let screen = conn.get_setup().roots().nth(screen_num as usize)?;
    let cookie = conn.send_request(&xcb::x::QueryPointer {
        window: screen.root(),
    });
    let reply = conn.wait_for_reply(cookie).ok()?;
    Some((f64::from(reply.root_x()), f64::from(reply.root_y())))
}

pub(crate) fn initial_follow_position(cursor_u: f64, portrait_frac: f64) -> f64 {
    let clamped_u = cursor_u.clamp(0.0, 1.0);
    let slack = (1.0 - portrait_frac).max(1e-6);
    let left = clamped_u - portrait_frac * 0.5;
    (left / slack).clamp(0.0, 1.0)
}

pub(crate) fn next_follow_position(
    current: f64,
    cursor_u: f64,
    portrait_frac: f64,
    dt: f64,
    paused: bool,
) -> f64 {
    let pos = current.clamp(0.0, 1.0);
    if paused {
        return pos;
    }
    let clamped_u = cursor_u.clamp(0.0, 1.0);
    let frac = portrait_frac.max(1e-6);
    let slack = (1.0 - frac).max(1e-6);
    let crop_left = pos * slack;
    let relative = (clamped_u - crop_left) / frac;
    let right_edge = 0.5 + FOLLOW_DEAD_ZONE_HALF_WIDTH;
    let left_edge = 0.5 - FOLLOW_DEAD_ZONE_HALF_WIDTH;
    let target = if relative > right_edge {
        (clamped_u - frac * right_edge) / slack
    } else if relative < left_edge {
        (clamped_u - frac * left_edge) / slack
    } else {
        pos
    }
    .clamp(0.0, 1.0);

    let step_dt = dt.max(1.0 / 240.0);
    let alpha = 1.0 - (-step_dt * FOLLOW_SMOOTHING_RATE).exp();
    let mut next = pos + (target - pos) * alpha;
    let max_delta = FOLLOW_MAX_SPEED * step_dt;
    if next > pos + max_delta {
        next = pos + max_delta;
    }
    if next < pos - max_delta {
        next = pos - max_delta;
    }
    next.clamp(0.0, 1.0)
}

pub(crate) fn simplify_motion_keyframes(
    points: &[(f64, f64)],
    tolerance: f64,
) -> Vec<(f64, f64)> {
    if points.len() <= 2 {
        return points.to_vec();
    }
    let mut keep = vec![false; points.len()];
    keep[0] = true;
    keep[points.len() - 1] = true;
    let mut stack = vec![(0usize, points.len() - 1)];
    while let Some((start, end)) = stack.pop() {
        if end <= start + 1 {
            continue;
        }
        let (t0, p0) = points[start];
        let (t1, p1) = points[end];
        let span = (t1 - t0).max(1e-9);
        let mut max_err = 0.0;
        let mut max_idx = None;
        for (idx, &(t, pos)) in points.iter().enumerate().take(end).skip(start + 1) {
            let expected = p0 + (p1 - p0) * ((t - t0) / span);
            let err = (pos - expected).abs();
            if err > max_err {
                max_err = err;
                max_idx = Some(idx);
            }
        }
        if max_err > tolerance {
            if let Some(idx) = max_idx {
                if idx > start {
                    keep[idx] = true;
                    stack.push((start, idx));
                    stack.push((idx, end));
                }
            }
        }
    }
    points
        .iter()
        .enumerate()
        .filter(|(idx, _)| keep[*idx])
        .map(|(_, &point)| point)
        .collect()
}

pub(crate) struct MotionTracker {
    enabled: bool,
    master_width: u32,
    master_height: u32,
    mobile_width: u32,
    portrait_frac: f64,
    position: f64,
    initialized: bool,
    last_sample_secs: f64,
    last_keyframe_secs: f64,
    last_emit_wall: Option<Instant>,
    last_emitted_offset: f64,
    keyframes: Vec<FollowKeyframe>,
}

impl MotionTracker {
    pub(crate) fn new(
        enabled: bool,
        master_width: u32,
        master_height: u32,
        mobile_width: u32,
    ) -> Self {
        let portrait_frac = if master_width > 0 {
            f64::from(mobile_width) / f64::from(master_width)
        } else {
            0.5625
        };
        Self {
            enabled,
            master_width,
            master_height,
            mobile_width,
            portrait_frac,
            position: 0.5,
            initialized: false,
            last_sample_secs: 0.0,
            last_keyframe_secs: -1.0,
            last_emit_wall: None,
            last_emitted_offset: 99.0,
            keyframes: Vec::new(),
        }
    }

    pub(crate) fn update<F>(
        &mut self,
        timeline_secs: f64,
        cursor_u: Option<f64>,
        paused: bool,
        mut on_follow: F,
    ) where
        F: FnMut(f64),
    {
        if !self.enabled {
            return;
        }
        let dt = if self.last_sample_secs > 0.0 {
            (timeline_secs - self.last_sample_secs).clamp(0.0, 0.25)
        } else {
            0.0
        };
        self.last_sample_secs = timeline_secs;
        if !self.initialized {
            self.position = initial_follow_position(cursor_u.unwrap_or(0.5), self.portrait_frac);
            self.initialized = true;
        } else if let Some(u) = cursor_u {
            self.position = next_follow_position(
                self.position,
                u,
                self.portrait_frac,
                dt,
                paused,
            );
        }
        self.position = self.position.clamp(0.0, 1.0);
        if self.keyframes.is_empty()
            || timeline_secs - self.last_keyframe_secs >= (1.0 / 30.0 - 0.002)
        {
            self.keyframes.push(FollowKeyframe {
                t: timeline_secs.max(0.0),
                pos: self.position,
            });
            self.last_keyframe_secs = timeline_secs;
        }
        let offset_ratio = self.position * 2.0 - 1.0;
        let now = Instant::now();
        let should_emit = self
            .last_emit_wall
            .map(|last| now.duration_since(last) >= std::time::Duration::from_millis(33))
            .unwrap_or(true)
            && (offset_ratio - self.last_emitted_offset).abs() >= 0.0005;
        if should_emit {
            self.last_emit_wall = Some(now);
            self.last_emitted_offset = offset_ratio;
            on_follow(offset_ratio);
        }
    }

    pub(crate) fn save(&self, path: &Path) -> bool {
        if !self.enabled || self.keyframes.is_empty() {
            return false;
        }
        let file = FollowMotionFile {
            version: 1,
            master_width: self.master_width,
            master_height: self.master_height,
            mobile_width: self.mobile_width,
            keyframes: self.keyframes.clone(),
        };
        let Ok(json) = serde_json::to_vec(&file) else {
            return false;
        };
        let tmp = path.with_extension("motion.json.tmp");
        if std::fs::write(&tmp, json).is_err() {
            return false;
        }
        std::fs::rename(&tmp, path).is_ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn follow_position_tracks_dead_zone_and_smoothing() {
        let pos = initial_follow_position(0.5, 0.5625);
        assert!((pos - 0.5).abs() < 1e-6);
        let steady = next_follow_position(pos, 0.5, 0.5625, 1.0 / 60.0, false);
        assert!((steady - pos).abs() < 1e-6);
        let edge = next_follow_position(pos, 1.0, 0.5625, 1.0 / 60.0, false);
        assert!(edge > pos);
        let paused = next_follow_position(pos, 1.0, 0.5625, 1.0 / 60.0, true);
        assert!((paused - pos).abs() < 1e-6);
    }

    #[test]
    fn simplify_motion_keeps_linear_endpoints() {
        let points: Vec<(f64, f64)> = (0..100)
            .map(|i| (i as f64 * 0.033, 0.2 + 0.6 * (i as f64 / 99.0)))
            .collect();
        let simplified = simplify_motion_keyframes(&points, 0.0015);
        assert_eq!(simplified.len(), 2);
        assert!((simplified[0].1 - 0.2).abs() < 1e-6);
        assert!((simplified[1].1 - 0.8).abs() < 1e-6);
    }
}
