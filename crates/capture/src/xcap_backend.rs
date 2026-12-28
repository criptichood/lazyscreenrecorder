use lsr_core::geometry::{DisplayInfo, Rect, WindowInfo};
use xcap::{Monitor, Window, XCapError};

use crate::normalize::{
    local_window_bounds, monitor_to_display, raw_rect_contains, sanitize_scale,
};
use crate::{CaptureBackend, CaptureError, CaptureFrame, PermissionStatus};

pub(crate) struct XcapBackend {
    backend_name: &'static str,
    platform: &'static str,
    permission_note: Option<&'static str>,
}

struct MonitorEntry {
    monitor: Monitor,
    display: DisplayInfo,
    raw_bounds: Rect,
}

impl XcapBackend {
    pub(crate) const fn new(
        backend_name: &'static str,
        platform: &'static str,
        permission_note: Option<&'static str>,
    ) -> Self {
        Self {
            backend_name,
            platform,
            permission_note,
        }
    }

    fn raw_coords_are_physical() -> bool {
        cfg!(target_os = "windows")
    }

    fn monitor_entries(&self) -> Result<Vec<MonitorEntry>, CaptureError> {
        let monitors = Monitor::all().map_err(|err| backend_error("Could not enumerate displays", err))?;
        let mut entries = Vec::with_capacity(monitors.len());
        for (index, monitor) in monitors.into_iter().enumerate() {
            let width = monitor
                .width()
                .map_err(|err| backend_error("Could not read display width", err))?;
            let height = monitor
                .height()
                .map_err(|err| backend_error("Could not read display height", err))?;
            let x = monitor.x().unwrap_or(0);
            let y = monitor.y().unwrap_or(0);
            let scale_factor = sanitize_scale(monitor.scale_factor().unwrap_or(1.0) as f64);
            let id = monitor
                .id()
                .ok()
                .filter(|id| *id != 0)
                .unwrap_or_else(|| index as u32 + 1);
            let name = monitor
                .friendly_name()
                .ok()
                .filter(|name| !name.trim().is_empty())
                .or_else(|| {
                    monitor
                        .name()
                        .ok()
                        .filter(|name| !name.trim().is_empty())
                })
                .unwrap_or_else(|| format!("Display {}", index + 1));
            let is_primary = monitor.is_primary().unwrap_or(false);
            let raw_bounds = Rect {
                x,
                y,
                width: width.max(1),
                height: height.max(1),
            };
            let display = monitor_to_display(
                id,
                name,
                x,
                y,
                width,
                height,
                scale_factor,
                is_primary,
                Self::raw_coords_are_physical(),
            );
            entries.push(MonitorEntry {
                monitor,
                display,
                raw_bounds,
            });
        }

        if !entries.is_empty() && !entries.iter().any(|entry| entry.display.is_primary) {
            entries[0].display.is_primary = true;
        }
        entries.sort_by_key(|entry| !entry.display.is_primary);
        Ok(entries)
    }

    fn display_entry<'a>(
        entries: &'a [MonitorEntry],
        display_id: u32,
    ) -> Result<&'a MonitorEntry, CaptureError> {
        entries
            .iter()
            .find(|entry| entry.display.id == display_id)
            .ok_or(CaptureError::DisplayNotFound(display_id))
    }

    fn entry_for_raw_point<'a>(
        entries: &'a [MonitorEntry],
        x: i64,
        y: i64,
    ) -> Option<&'a MonitorEntry> {
        entries
            .iter()
            .find(|entry| raw_rect_contains(entry.raw_bounds, x, y))
            .or_else(|| entries.first())
    }
}

impl CaptureBackend for XcapBackend {
    fn backend_name(&self) -> &'static str {
        self.backend_name
    }

    fn permissions(&self) -> PermissionStatus {
        PermissionStatus {
            screen_recording: true,
            microphone: true,
            platform: self.platform.into(),
            note: self.permission_note.map(str::to_string),
        }
    }

    fn list_displays(&self) -> Result<Vec<DisplayInfo>, CaptureError> {
        Ok(self
            .monitor_entries()?
            .into_iter()
            .map(|entry| entry.display)
            .collect())
    }

    fn list_windows(&self) -> Result<Vec<WindowInfo>, CaptureError> {
        let entries = self.monitor_entries()?;
        if entries.is_empty() {
            return Ok(Vec::new());
        }
        let windows =
            Window::all().map_err(|err| backend_error("Could not enumerate windows", err))?;
        let self_pid = std::process::id();
        let mut result = Vec::new();

        for window in windows {
            if window.pid().ok() == Some(self_pid) {
                continue;
            }
            if window.is_minimized().unwrap_or(false) {
                continue;
            }
            let Ok(id) = window.id() else {
                continue;
            };
            let (Ok(x), Ok(y), Ok(width), Ok(height)) = (
                window.x(),
                window.y(),
                window.width(),
                window.height(),
            ) else {
                continue;
            };
            if width < 48 || height < 48 {
                continue;
            }
            let raw_bounds = Rect {
                x,
                y,
                width,
                height,
            };
            let center_x = i64::from(x) + i64::from(width) / 2;
            let center_y = i64::from(y) + i64::from(height) / 2;
            let Some(entry) = Self::entry_for_raw_point(&entries, center_x, center_y) else {
                continue;
            };
            let Some(local_bounds) = local_window_bounds(
                raw_bounds,
                entry.raw_bounds,
                &entry.display,
                Self::raw_coords_are_physical(),
            ) else {
                continue;
            };
            let bounds = Rect {
                x: entry.display.logical_bounds.x + local_bounds.x,
                y: entry.display.logical_bounds.y + local_bounds.y,
                width: local_bounds.width,
                height: local_bounds.height,
            };
            result.push(WindowInfo {
                id,
                title: window.title().unwrap_or_default(),
                owner_name: window.app_name().unwrap_or_default(),
                bounds,
                local_bounds,
                display_id: entry.display.id,
            });
        }

        Ok(result)
    }

    fn capture_display(&self, display_id: u32) -> Result<CaptureFrame, CaptureError> {
        let entries = self.monitor_entries()?;
        let entry = Self::display_entry(&entries, display_id)?;
        let image = entry
            .monitor
            .capture_image()
            .map_err(|err| capture_error("Could not capture display", err))?;
        let (width, height) = image.dimensions();
        if width == 0 || height == 0 {
            return Err(CaptureError::Backend(
                "Capture returned an empty display image".into(),
            ));
        }
        Ok(CaptureFrame {
            width,
            height,
            scale_factor: entry.display.scale_factor,
            display_id,
            rgba: image.into_raw(),
        })
    }

    fn capture_window(&self, window_id: u32) -> Result<CaptureFrame, CaptureError> {
        let entries = self.monitor_entries()?;
        if entries.is_empty() {
            return Err(CaptureError::DisplayNotFound(0));
        }
        let windows =
            Window::all().map_err(|err| backend_error("Could not enumerate windows", err))?;
        let window = windows
            .into_iter()
            .find(|window| window.id().ok() == Some(window_id))
            .ok_or(CaptureError::WindowNotFound(window_id))?;
        let entry = window
            .current_monitor()
            .ok()
            .and_then(|monitor| monitor.id().ok())
            .and_then(|monitor_id| entries.iter().find(|entry| entry.display.id == monitor_id))
            .or_else(|| {
                let x = window.x().ok()?;
                let y = window.y().ok()?;
                let width = window.width().ok()?;
                let height = window.height().ok()?;
                let center_x = i64::from(x) + i64::from(width) / 2;
                let center_y = i64::from(y) + i64::from(height) / 2;
                Self::entry_for_raw_point(&entries, center_x, center_y)
            })
            .unwrap_or(&entries[0]);
        let image = window
            .capture_image()
            .map_err(window_capture_error)?;
        let (width, height) = image.dimensions();
        if width == 0 || height == 0 {
            return Err(CaptureError::Backend(
                "Capture returned an empty window image".into(),
            ));
        }
        Ok(CaptureFrame {
            width,
            height,
            scale_factor: entry.display.scale_factor,
            display_id: entry.display.id,
            rgba: image.into_raw(),
        })
    }
}

fn backend_error(context: &str, err: XCapError) -> CaptureError {
    match err {
        XCapError::InvalidCaptureRegion(message) => CaptureError::InvalidRegion(message),
        XCapError::NotSupported => CaptureError::Backend(format!("{context}: not supported")),
        other => CaptureError::Backend(format!("{context}: {other}")),
    }
}

fn capture_error(context: &str, err: XCapError) -> CaptureError {
    match err {
        XCapError::InvalidCaptureRegion(message) => CaptureError::InvalidRegion(message),
        other => CaptureError::Backend(format!("{context}: {other}")),
    }
}

fn window_capture_error(err: XCapError) -> CaptureError {
    match err {
        XCapError::NotSupported => CaptureError::WindowCaptureUnsupported,
        XCapError::InvalidCaptureRegion(message) => CaptureError::InvalidRegion(message),
        other => CaptureError::Backend(format!("Could not capture window: {other}")),
    }
}
