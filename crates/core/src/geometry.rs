use serde::{Deserialize, Serialize};

/// Logical or physical rectangle in screen space.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

/// Metadata for an attached monitor/display.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DisplayInfo {
    pub id: u32,
    pub name: String,
    pub is_primary: bool,
    /// Logical position & size in OS screen coordinates.
    pub logical_bounds: Rect,
    /// Physical backing pixel dimensions (logical * scale_factor).
    pub physical_width: u32,
    pub physical_height: u32,
    pub scale_factor: f64,
}

/// Metadata for a visible on-screen window (used for Window Snap hover highlight).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WindowInfo {
    pub id: u32,
    pub title: String,
    pub owner_name: String,
    /// Global logical screen bounds.
    pub bounds: Rect,
    /// Display-local logical bounds (relative to the display's origin) when projected onto a display.
    pub local_bounds: Rect,
    pub display_id: u32,
}

impl DisplayInfo {
    /// Convert a display-local logical region into clamped physical pixels.
    pub fn logical_region_to_physical(&self, local_logical: Rect) -> Rect {
        let px_x = ((local_logical.x.max(0) as f64) * self.scale_factor).round() as i32;
        let px_y = ((local_logical.y.max(0) as f64) * self.scale_factor).round() as i32;
        let px_w = ((local_logical.width as f64) * self.scale_factor).round() as u32;
        let px_h = ((local_logical.height as f64) * self.scale_factor).round() as u32;
        clamp_rect(
            Rect {
                x: px_x,
                y: px_y,
                width: px_w,
                height: px_h,
            },
            self.physical_width,
            self.physical_height,
        )
    }
}

/// Clamp a rectangle inside `[0..bounds_w, 0..bounds_h]`.
pub fn clamp_rect(r: Rect, bounds_w: u32, bounds_h: u32) -> Rect {
    let x = r.x.clamp(0, bounds_w.saturating_sub(1) as i32);
    let y = r.y.clamp(0, bounds_h.saturating_sub(1) as i32);
    let max_w = bounds_w.saturating_sub(x as u32);
    let max_h = bounds_h.saturating_sub(y as u32);
    Rect {
        x,
        y,
        width: r.width.clamp(1.min(max_w), max_w),
        height: r.height.clamp(1.min(max_h), max_h),
    }
}

/// Compute the centered (or horizontally nudged) 9:16 portrait crop inside a source frame.
/// `horizontal_offset_ratio` is in `[-1.0, 1.0]` where `0.0` is dead-center,
/// `-1.0` is flush-left, and `1.0` is flush-right.
/// Width & height are rounded down to even numbers for H.264 `yuv420p` compatibility.
pub fn dual_mode_portrait_crop(source_w: u32, source_h: u32, horizontal_offset_ratio: f64) -> Rect {
    let even_h = source_h & !1;
    let ideal_w = ((even_h as f64) * 9.0 / 16.0).round() as u32;
    let crop_w = (ideal_w.min(source_w)) & !1;
    let slack = source_w.saturating_sub(crop_w);
    let clamped_ratio = horizontal_offset_ratio.clamp(-1.0, 1.0);
    let normalized = (clamped_ratio + 1.0) * 0.5; // 0.0..=1.0
    let raw_x = ((slack as f64) * normalized).round() as u32;
    let even_x = (raw_x & !1).min(slack);
    Rect {
        x: even_x as i32,
        y: 0,
        width: crop_w.max(2),
        height: even_h.max(2),
    }
}

/// Compute the largest centered 16:9 crop inside a source frame (for 16:10 displays).
pub fn centered_16x9_crop(source_w: u32, source_h: u32) -> Rect {
    let target_h = ((source_w as f64) * 9.0 / 16.0).round() as u32;
    if target_h <= source_h {
        let even_h = target_h & !1;
        let even_w = source_w & !1;
        let y = ((source_h - even_h) / 2) & !1;
        Rect {
            x: 0,
            y: y as i32,
            width: even_w.max(2),
            height: even_h.max(2),
        }
    } else {
        let target_w = ((source_h as f64) * 16.0 / 9.0).round() as u32;
        let even_w = target_w.min(source_w) & !1;
        let even_h = source_h & !1;
        let x = ((source_w - even_w) / 2) & !1;
        Rect {
            x: x as i32,
            y: 0,
            width: even_w.max(2),
            height: even_h.max(2),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retina_dual_mode_crop_is_sharp_and_even() {
        // Reference MacBook Pro Retina (3072x1920 physical) -> exact 1080x1920!
        let r = dual_mode_portrait_crop(3072, 1920, 0.0);
        assert_eq!(r.width, 1080);
        assert_eq!(r.height, 1920);
        assert_eq!(r.x % 2, 0);
        assert_eq!(r.x, 996);

        // Scaled Retina backing store (3584x2240) -> 1260x2240 (sharp downscale to 1080x1920)
        let r2 = dual_mode_portrait_crop(3584, 2240, 0.0);
        assert_eq!(r2.width, 1260);
        assert_eq!(r2.height, 2240);
        assert_eq!(r2.x % 2, 0);
    }

    #[test]
    fn external_display_portrait_crop_and_nudge() {
        // Reference external DELL 2048x1152
        let center = dual_mode_portrait_crop(2048, 1152, 0.0);
        assert_eq!(center.width, 648);
        assert_eq!(center.height, 1152);
        assert_eq!(center.x, 700);

        let left = dual_mode_portrait_crop(2048, 1152, -1.0);
        assert_eq!(left.x, 0);

        let right = dual_mode_portrait_crop(2048, 1152, 1.0);
        assert_eq!(right.x, 2048 - 648);
    }

    #[test]
    fn centered_16x9_on_16x10_display() {
        let r = centered_16x9_crop(3072, 1920);
        assert_eq!(r.width, 3072);
        assert_eq!(r.height, 1728);
        assert_eq!(r.y, 96);
    }

    #[test]
    fn logical_to_physical_clamps_correctly() {
        let d = DisplayInfo {
            id: 1,
            name: "Retina".into(),
            is_primary: true,
            logical_bounds: Rect {
                x: 0,
                y: 0,
                width: 1792,
                height: 1120,
            },
            physical_width: 3584,
            physical_height: 2240,
            scale_factor: 2.0,
        };
        let phys = d.logical_region_to_physical(Rect {
            x: 100,
            y: 50,
            width: 2000,
            height: 500,
        });
        assert_eq!(phys.x, 200);
        assert_eq!(phys.y, 100);
        assert_eq!(phys.width, 3584 - 200);
        assert_eq!(phys.height, 1000);
    }
}
