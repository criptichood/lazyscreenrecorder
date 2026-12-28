use lsr_core::geometry::{DisplayInfo, Rect};

pub(crate) fn sanitize_scale(scale: f64) -> f64 {
    if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    }
}

pub(crate) fn monitor_to_display(
    id: u32,
    name: String,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    scale_factor: f64,
    is_primary: bool,
    raw_coords_are_physical: bool,
) -> DisplayInfo {
    let scale = sanitize_scale(scale_factor);
    let width = width.max(1);
    let height = height.max(1);

    if raw_coords_are_physical {
        DisplayInfo {
            id,
            name,
            is_primary,
            logical_bounds: Rect {
                x: (x as f64 / scale).round() as i32,
                y: (y as f64 / scale).round() as i32,
                width: ((width as f64) / scale).round().max(1.0) as u32,
                height: ((height as f64) / scale).round().max(1.0) as u32,
            },
            physical_width: width,
            physical_height: height,
            scale_factor: scale,
        }
    } else {
        DisplayInfo {
            id,
            name,
            is_primary,
            logical_bounds: Rect {
                x,
                y,
                width,
                height,
            },
            physical_width: (width as f64 * scale).round().max(1.0) as u32,
            physical_height: (height as f64 * scale).round().max(1.0) as u32,
            scale_factor: scale,
        }
    }
}

pub(crate) fn raw_rect_contains(bounds: Rect, x: i64, y: i64) -> bool {
    let left = i64::from(bounds.x);
    let top = i64::from(bounds.y);
    x >= left
        && x < left + i64::from(bounds.width)
        && y >= top
        && y < top + i64::from(bounds.height)
}

pub(crate) fn local_window_bounds(
    window_raw: Rect,
    display_raw: Rect,
    display: &DisplayInfo,
    raw_coords_are_physical: bool,
) -> Option<Rect> {
    let (local_x, local_y, local_width, local_height) = if raw_coords_are_physical {
        let scale = sanitize_scale(display.scale_factor);
        (
            ((i64::from(window_raw.x) - i64::from(display_raw.x)) as f64 / scale).round() as i64,
            ((i64::from(window_raw.y) - i64::from(display_raw.y)) as f64 / scale).round() as i64,
            (f64::from(window_raw.width) / scale).round().max(1.0) as i64,
            (f64::from(window_raw.height) / scale).round().max(1.0) as i64,
        )
    } else {
        (
            i64::from(window_raw.x) - i64::from(display_raw.x),
            i64::from(window_raw.y) - i64::from(display_raw.y),
            i64::from(window_raw.width),
            i64::from(window_raw.height),
        )
    };

    let display_width = i64::from(display.logical_bounds.width);
    let display_height = i64::from(display.logical_bounds.height);
    let left = local_x.max(0);
    let top = local_y.max(0);
    let right = (local_x + local_width).min(display_width);
    let bottom = (local_y + local_height).min(display_height);
    if right <= left || bottom <= top {
        return None;
    }

    Some(Rect {
        x: left as i32,
        y: top as i32,
        width: (right - left) as u32,
        height: (bottom - top) as u32,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_physical_monitor_coords_are_normalized_to_logical_bounds() {
        let display = monitor_to_display(
            7,
            "Studio Display".into(),
            0,
            0,
            3840,
            2160,
            1.5,
            true,
            true,
        );
        assert_eq!(
            display.logical_bounds,
            Rect {
                x: 0,
                y: 0,
                width: 2560,
                height: 1440,
            }
        );
        assert_eq!(display.physical_width, 3840);
        assert_eq!(display.physical_height, 2160);
        assert_eq!(display.scale_factor, 1.5);
    }

    #[test]
    fn linux_logical_monitor_coords_compute_physical_dimensions() {
        let display = monitor_to_display(
            9,
            "DP-1".into(),
            0,
            0,
            2560,
            1440,
            2.0,
            false,
            false,
        );
        assert_eq!(display.logical_bounds.width, 2560);
        assert_eq!(display.logical_bounds.height, 1440);
        assert_eq!(display.physical_width, 5120);
        assert_eq!(display.physical_height, 2880);
        assert_eq!(display.scale_factor, 2.0);
    }

    #[test]
    fn invalid_scale_falls_back_to_one() {
        let display = monitor_to_display(1, "Bad".into(), 0, 0, 800, 600, 0.0, true, true);
        assert_eq!(display.scale_factor, 1.0);
        assert_eq!(display.physical_width, 800);
    }

    #[test]
    fn physical_window_bounds_convert_to_display_local_logical_rect() {
        let display = monitor_to_display(1, "HiDPI".into(), 0, 0, 3840, 2160, 1.5, true, true);
        let display_raw = Rect {
            x: 0,
            y: 0,
            width: 3840,
            height: 2160,
        };
        let window_raw = Rect {
            x: 150,
            y: 300,
            width: 900,
            height: 600,
        };
        let local = local_window_bounds(window_raw, display_raw, &display, true).unwrap();
        assert_eq!(
            local,
            Rect {
                x: 100,
                y: 200,
                width: 600,
                height: 400,
            }
        );
    }

    #[test]
    fn logical_window_bounds_are_clamped_to_display() {
        let display = monitor_to_display(2, "Left".into(), 0, 0, 1920, 1080, 1.0, false, false);
        let display_raw = display.logical_bounds;
        let window_raw = Rect {
            x: -80,
            y: 40,
            width: 500,
            height: 300,
        };
        let local = local_window_bounds(window_raw, display_raw, &display, false).unwrap();
        assert_eq!(
            local,
            Rect {
                x: 0,
                y: 40,
                width: 420,
                height: 300,
            }
        );
    }

    #[test]
    fn completely_offscreen_window_is_rejected() {
        let display = monitor_to_display(3, "Main".into(), 0, 0, 1920, 1080, 1.0, true, true);
        let display_raw = Rect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        };
        let offscreen = Rect {
            x: 2200,
            y: 100,
            width: 400,
            height: 300,
        };
        assert!(local_window_bounds(offscreen, display_raw, &display, true).is_none());
    }

    #[test]
    fn raw_rect_containment_handles_negative_origins() {
        let bounds = Rect {
            x: -1920,
            y: -200,
            width: 1920,
            height: 1080,
        };
        assert!(raw_rect_contains(bounds, -100, 100));
        assert!(!raw_rect_contains(bounds, 10, 100));
    }
}
