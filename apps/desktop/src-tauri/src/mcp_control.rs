use std::sync::Arc;
use std::time::Duration;

use lsr_capture::{CaptureError, CaptureFrame};
use lsr_core::geometry::{DisplayInfo, Rect};
use lsr_core::presets::{FramingMode, QualityPresetId};
use lsr_core::settings::{EncoderPreference, SeparateAudioFormat};
use lsr_mcp::{
    CaptureTarget as McpCaptureTarget, IpcRect, RecordingFraming, StartRecordingArgs,
    TakeScreenshotArgs, ToolArguments, ToolCallContext, ToolExecutionError, ToolExecutor,
    ToolName,
};
use lsr_media::{CompletedRecording, MediaError, RecordingConfig, StagingManager};
use lsr_services::{
    service_status, CaptureService, CaptureTarget as ServiceTarget, RecordingOrigin,
    RecordingService, RecordingServiceError,
};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};

pub struct DesktopToolExecutor {
    capture: Arc<CaptureService>,
    recording: Arc<RecordingService>,
    app: AppHandle,
}

impl DesktopToolExecutor {
    pub fn new(
        capture: Arc<CaptureService>,
        recording: Arc<RecordingService>,
        app: AppHandle,
    ) -> Self {
        Self {
            capture,
            recording,
            app,
        }
    }

    fn execute_tool(
        &self,
        context: &ToolCallContext,
        tool: ToolName,
        arguments: ToolArguments,
    ) -> Result<Value, ToolExecutionError> {
        match (tool, arguments) {
            (ToolName::GetStatus, _) => self.get_status(context),
            (ToolName::ListDisplays, _) => self.list_displays(),
            (ToolName::ListWindows, _) => self.list_windows(),
            (ToolName::ListAudioInputs, _) => self.list_audio_inputs(),
            (ToolName::TakeScreenshot, ToolArguments::TakeScreenshot(args)) => {
                self.take_screenshot(context, args)
            }
            (ToolName::StartRecording, ToolArguments::StartRecording(args)) => {
                self.start_recording(context, args)
            }
            (ToolName::GetRecordingState, _) => self.get_recording_state(),
            (ToolName::StopRecording, _) => self.stop_recording(context),
            (ToolName::CancelRecording, _) => self.cancel_recording(context),
            (ToolName::ListStagedRecordings, _) => self.list_staged_recordings(),
            _ => Err(ToolExecutionError::InvalidRequest(
                "Invalid tool arguments.".into(),
            )),
        }
    }

    fn get_status(&self, context: &ToolCallContext) -> Result<Value, ToolExecutionError> {
        let status = service_status(&self.capture, &self.recording);
        let recording_owner = status.recording_origin.as_ref().map(|origin| {
            if origin.is_agent() {
                "agent"
            } else {
                "user"
            }
        });
        Ok(json!({
            "app_version": status.app_version,
            "backend": status.backend,
            "permissions": status.permissions,
            "recording_active": status.recording_active,
            "recording_phase": status.recording_phase,
            "recording_owner": recording_owner,
            "session_id": context.session_id,
        }))
    }

    fn list_displays(&self) -> Result<Value, ToolExecutionError> {
        let displays = self
            .capture
            .list_displays()
            .map_err(map_capture_error)?;
        serde_json::to_value(displays).map_err(internal_json)
    }

    fn list_windows(&self) -> Result<Value, ToolExecutionError> {
        let windows = self.capture.list_windows().map_err(map_capture_error)?;
        serde_json::to_value(windows).map_err(internal_json)
    }

    fn list_audio_inputs(&self) -> Result<Value, ToolExecutionError> {
        let devices = lsr_media::list_audio_inputs().map_err(map_media_error)?;
        serde_json::to_value(devices).map_err(internal_json)
    }

    fn take_screenshot(
        &self,
        context: &ToolCallContext,
        args: TakeScreenshotArgs,
    ) -> Result<Value, ToolExecutionError> {
        if context.cancellation.is_cancelled() {
            return Err(ToolExecutionError::Forbidden(
                "The capture was cancelled.".into(),
            ));
        }
        let target_summary = describe_target(&args.target);
        let crop = args.crop;
        let zoom = args.zoom.unwrap_or(1.0);
        let hide_self = args.hide_self;
        let target = to_service_target(args.target);
        let mut restore_main = false;
        if hide_self {
            if let Some(main) = self.app.get_webview_window("main") {
                if main.is_visible().unwrap_or(false) {
                    let _ = main.hide();
                    restore_main = true;
                    std::thread::sleep(Duration::from_millis(280));
                }
            }
        }
        let outcome = (|| -> Result<Value, ToolExecutionError> {
            let source_frame = self
                .capture
                .capture_target(target)
                .map_err(map_capture_error)?;
            if context.cancellation.is_cancelled() {
                return Err(ToolExecutionError::Forbidden(
                    "The capture was cancelled.".into(),
                ));
            }
            let cropped_frame = apply_screenshot_crop(&source_frame, crop)?;
            let frame = apply_screenshot_zoom(&cropped_frame, zoom)?;
            let staging = StagingManager::default_dir().map_err(map_media_error)?;
            let path = staging
                .allocate_capture_path("mcp_screenshot")
                .map_err(map_media_error)?;
            let png = frame.to_png_bytes().map_err(map_capture_error)?;
            std::fs::write(&path, &png).map_err(|_| {
                ToolExecutionError::Internal("Could not stage the screenshot.".into())
            })?;
            if context.cancellation.is_cancelled() {
                let _ = std::fs::remove_file(&path);
                return Err(ToolExecutionError::Forbidden(
                    "The capture was cancelled.".into(),
                ));
            }
            let safe_path = staging
                .verify_staged_file(&path)
                .map_err(map_media_error)?;
            let crop_json = crop.map(|rect| {
                json!({
                    "x": rect.x,
                    "y": rect.y,
                    "width": rect.width,
                    "height": rect.height,
                })
            });
            Ok(json!({
                "path": safe_path.display().to_string(),
                "width": frame.width,
                "height": frame.height,
                "source_width": source_frame.width,
                "source_height": source_frame.height,
                "scale_factor": frame.scale_factor,
                "display_id": frame.display_id,
                "target": target_summary.clone(),
                "crop": crop_json,
                "zoom": zoom,
                "mime_type": "image/png",
            }))
        })();
        if restore_main {
            if let Some(main) = self.app.get_webview_window("main") {
                let _ = main.show();
            }
        }
        if outcome.is_ok() {
            let zoom_note = if zoom > 1.0 {
                format!(" at {}x zoom", trim_zoom_factor(zoom))
            } else {
                String::new()
            };
            let _ = self.app.emit(
                "app-toast",
                format!("MCP agent captured a screenshot of {target_summary}{zoom_note}."),
            );
        }
        outcome
    }

    fn build_recording_config(
        &self,
        args: &StartRecordingArgs,
    ) -> Result<(RecordingConfig, Value), ToolExecutionError> {
        let displays = self
            .capture
            .list_displays()
            .map_err(map_capture_error)?;
        let (display, base_bounds) = match &args.target {
            McpCaptureTarget::Display { display_id } => {
                let display = displays
                    .iter()
                    .find(|display| display.id == *display_id)
                    .cloned()
                    .ok_or_else(|| {
                        ToolExecutionError::NotFound("The selected display is no longer available.".into())
                    })?;
                let bounds = Rect {
                    x: 0,
                    y: 0,
                    width: display.logical_bounds.width,
                    height: display.logical_bounds.height,
                };
                (display, bounds)
            }
            McpCaptureTarget::Window { window_id } => {
                let windows = self.capture.list_windows().map_err(map_capture_error)?;
                let window = windows
                    .into_iter()
                    .find(|window| window.id == *window_id)
                    .ok_or_else(|| {
                        ToolExecutionError::NotFound("The selected window is no longer available.".into())
                    })?;
                let display = displays
                    .iter()
                    .find(|display| display.id == window.display_id)
                    .cloned()
                    .ok_or_else(|| {
                        ToolExecutionError::NotFound("The window's display is no longer available.".into())
                    })?;
                let bounds = clamp_to_display(&display, window.local_bounds)?;
                (display, bounds)
            }
            McpCaptureTarget::Region { display_id, rect } => {
                let display = displays
                    .iter()
                    .find(|display| display.id == *display_id)
                    .cloned()
                    .ok_or_else(|| {
                        ToolExecutionError::NotFound("The selected display is no longer available.".into())
                    })?;
                let bounds = lsr_services::clamp_region_to_display(
                    &display,
                    Rect {
                        x: rect.x,
                        y: rect.y,
                        width: rect.width,
                        height: rect.height,
                    },
                )
                .map_err(map_capture_error)?;
                (display, bounds)
            }
        };
        let crop = match args.framing {
            RecordingFraming::Desktop16x9 => centered_aspect_rect(base_bounds, 16, 9),
            RecordingFraming::Portrait9x16 => centered_aspect_rect(base_bounds, 9, 16),
            RecordingFraming::CustomRegion | RecordingFraming::DualMode => base_bounds,
        };
        if crop.width < 2 || crop.height < 2 {
            return Err(ToolExecutionError::InvalidRequest(
                "The selected recording target is too small.".into(),
            ));
        }
        if args.capture_mic {
            if let Some(device_id) = &args.mic_device_id {
                let devices = lsr_media::list_audio_inputs().map_err(map_media_error)?;
                if !devices.iter().any(|device| &device.id == device_id) {
                    return Err(ToolExecutionError::InvalidRequest(
                        "The selected microphone is no longer available.".into(),
                    ));
                }
            }
        }
        let physical_w = (crop.width as f64 * display.scale_factor).max(2.0);
        let physical_h = (crop.height as f64 * display.scale_factor).max(2.0);
        let (out_w, out_h) = match args.framing {
            RecordingFraming::Desktop16x9 => scale_to_fit(physical_w, physical_h, 1920.0, 1080.0),
            RecordingFraming::Portrait9x16 => scale_to_fit(physical_w, physical_h, 1080.0, 1920.0),
            RecordingFraming::CustomRegion => scale_to_fit(physical_w, physical_h, 4096.0, 4096.0),
            RecordingFraming::DualMode => scale_to_fit(physical_w, physical_h, 2560.0, 1440.0),
        };
        let fps = 30u32;
        let reference_area = 1920.0 * 1080.0 * 30.0;
        let mut bitrate = ((out_w as f64 * out_h as f64 * fps as f64) / reference_area * 8.0)
            .round()
            .clamp(2.0, 35.0) as u32;
        if matches!(args.framing, RecordingFraming::DualMode) {
            bitrate = bitrate.max(14);
        }
        let framing_mode = match args.framing {
            RecordingFraming::Desktop16x9 => FramingMode::Desktop16x9,
            RecordingFraming::Portrait9x16 => FramingMode::Portrait9x16,
            RecordingFraming::CustomRegion => FramingMode::CustomRegion,
            RecordingFraming::DualMode => FramingMode::DualMode,
        };
        let preset_id = match args.framing {
            RecordingFraming::Portrait9x16 => QualityPresetId::Mobile1080p,
            RecordingFraming::DualMode => QualityPresetId::YouTube1440p,
            RecordingFraming::Desktop16x9 | RecordingFraming::CustomRegion => {
                QualityPresetId::YouTube1080p
            }
        };
        let config = RecordingConfig {
            display_id: display.id,
            framing_mode,
            crop_rect: Some(crop),
            preset_id,
            output_width: out_w,
            output_height: out_h,
            fps,
            bitrate_mbps: bitrate,
            capture_mic: args.capture_mic,
            mic_device_id: if args.capture_mic {
                args.mic_device_id.clone()
            } else {
                None
            },
            mic_gain: 1.0,
            voice_limiter: false,
            capture_system_audio: args.capture_system_audio,
            show_cursor: args.show_cursor,
            encoder_preference: EncoderPreference::Auto,
            save_separate_audio: false,
            separate_audio_format: SeparateAudioFormat::M4a,
            mouse_follow: matches!(args.framing, RecordingFraming::DualMode),
        };
        let summary = json!({
            "display_id": display.id,
            "crop": {
                "x": crop.x,
                "y": crop.y,
                "width": crop.width,
                "height": crop.height,
            },
            "output_width": out_w,
            "output_height": out_h,
            "fps": fps,
            "bitrate_mbps": bitrate,
        });
        Ok((config, summary))
    }

    fn start_recording(
        &self,
        context: &ToolCallContext,
        args: StartRecordingArgs,
    ) -> Result<Value, ToolExecutionError> {
        if !self.capture.permissions().screen_recording {
            return Err(ToolExecutionError::PermissionDenied(
                "Screen Recording permission is not active. Enable it in System Settings, then try again."
                    .into(),
            ));
        }
        let (config, summary) = self.build_recording_config(&args)?;
        if context.cancellation.is_cancelled() {
            return Err(ToolExecutionError::Forbidden(
                "The recording start was cancelled.".into(),
            ));
        }
        let snapshot = self.recording.snapshot();
        if snapshot.active {
            let message = match snapshot.origin {
                Some(RecordingOrigin::User) => {
                    "A user-initiated recording is in progress and cannot be controlled by MCP."
                }
                _ => "A recording is already in progress.",
            };
            return Err(ToolExecutionError::Conflict(message.into()));
        }
        if args.countdown_seconds > 0 {
            let deadline =
                std::time::Instant::now() + Duration::from_secs(args.countdown_seconds as u64);
            while std::time::Instant::now() < deadline {
                if context.cancellation.is_cancelled() {
                    return Err(ToolExecutionError::Forbidden(
                        "The recording start was cancelled.".into(),
                    ));
                }
                std::thread::sleep(Duration::from_millis(100));
            }
        }
        let origin = RecordingOrigin::Agent {
            token_id: context.token_id.clone(),
            session_id: context.session_id.clone(),
        };
        let app_telemetry = self.app.clone();
        let app_error = self.app.clone();
        let app_follow = self.app.clone();
        let generation = self
            .recording
            .start_for_origin(
                &config,
                origin,
                move |telemetry| {
                    let _ = app_telemetry.emit("recording-telemetry", &telemetry);
                },
                move |message| {
                    crate::close_pill_window(&app_error);
                    crate::close_guide_window(&app_error);
                    let _ = app_error.emit("recording-failed", &message);
                    crate::refresh_mcp_tray(&app_error);
                },
                move |offset| {
                    let _ = app_follow.emit("guide-follow-offset", offset);
                },
            )
            .map_err(map_recording_error)?;
        if context.cancellation.is_cancelled() {
            let _ = self.recording.stop_agent_for_token(&context.token_id);
            return Err(ToolExecutionError::Forbidden(
                "The recording start was cancelled.".into(),
            ));
        }
        let displays = self.capture.list_displays().unwrap_or_default();
        let (pill_x, pill_y) =
            crate::recording_pill_position(&displays, config.display_id, config.crop_rect);
        crate::open_pill_window(&self.app, pill_x, pill_y);
        let _ = self.app.emit("recording-started", ());
        crate::refresh_mcp_tray(&self.app);
        let max_duration = args.max_duration_seconds as u64;
        let recording = Arc::clone(&self.recording);
        let app_timer = self.app.clone();
        std::thread::spawn(move || {
            let deadline = std::time::Instant::now() + Duration::from_secs(max_duration);
            while std::time::Instant::now() < deadline {
                if !recording.is_generation_active(generation) {
                    return;
                }
                std::thread::sleep(Duration::from_millis(250));
            }
            match recording.stop_agent_generation(generation) {
                Ok(Some(completed)) => {
                    crate::close_pill_window(&app_timer);
                    crate::close_guide_window(&app_timer);
                    crate::record_preview_path(&app_timer, &completed.video_path);
                    let _ = app_timer.emit("recording-completed", &completed);
                }
                Ok(None) => {}
                Err(_) => {
                    crate::close_pill_window(&app_timer);
                    crate::close_guide_window(&app_timer);
                    let _ = app_timer.emit(
                        "recording-failed",
                        "Agent recording reached its time limit and could not be finalized.",
                    );
                }
            }
            crate::refresh_mcp_tray(&app_timer);
        });
        Ok(json!({
            "started": true,
            "owner": "agent",
            "framing": framing_name(args.framing),
            "max_duration_seconds": args.max_duration_seconds,
            "config": summary,
        }))
    }

    fn get_recording_state(&self) -> Result<Value, ToolExecutionError> {
        let snapshot = self.recording.snapshot();
        let owner = snapshot.origin.as_ref().map(|origin| match origin {
            RecordingOrigin::User => "user",
            RecordingOrigin::Agent { .. } => "agent",
        });
        let telemetry = snapshot.telemetry.as_ref().map(|telemetry| {
            json!({
                "phase": telemetry.phase,
                "elapsed_ms": telemetry.elapsed_ms,
                "dropped_frames": telemetry.dropped_frames,
                "active_encoder": telemetry.active_encoder,
                "mic_muted": telemetry.mic_muted,
                "mouse_follow": telemetry.mouse_follow,
                "mouse_follow_paused": telemetry.mouse_follow_paused,
                "staging_video_path": telemetry.staging_video_path,
            })
        });
        Ok(json!({
            "active": snapshot.active,
            "phase": snapshot.phase,
            "owner": owner,
            "telemetry": telemetry,
        }))
    }

    fn agent_origin(context: &ToolCallContext) -> RecordingOrigin {
        RecordingOrigin::Agent {
            token_id: context.token_id.clone(),
            session_id: context.session_id.clone(),
        }
    }

    fn stop_recording(&self, context: &ToolCallContext) -> Result<Value, ToolExecutionError> {
        let snapshot = self.recording.snapshot();
        if !snapshot.active {
            return Err(ToolExecutionError::NotFound(
                "No active recording.".into(),
            ));
        }
        match &snapshot.origin {
            Some(RecordingOrigin::User) => {
                return Err(ToolExecutionError::Conflict(
                    "A user-initiated recording is in progress and cannot be controlled by MCP."
                        .into(),
                ));
            }
            Some(RecordingOrigin::Agent { .. }) => {}
            None => {
                return Err(ToolExecutionError::NotFound(
                    "No active recording.".into(),
                ))
            }
        }
        let origin = Self::agent_origin(context);
        let completed = self
            .recording
            .stop_for_origin(&origin)
            .map_err(map_recording_error)?;
        let video_path = self
            .recording
            .verify_staged_file(&completed.video_path)
            .map_err(map_recording_error)?;
        let audio_path = match &completed.separate_audio_path {
            Some(path) => Some(
                self.recording
                    .verify_staged_file(path)
                    .map_err(map_recording_error)?
                    .display()
                    .to_string(),
            ),
            None => None,
        };
        let mut value = serde_json::to_value(&completed).map_err(internal_json)?;
        if let Value::Object(map) = &mut value {
            map.insert("video_path".into(), json!(video_path.display().to_string()));
            map.insert("separate_audio_path".into(), json!(audio_path));
        }
        crate::close_pill_window(&self.app);
        crate::close_guide_window(&self.app);
        crate::record_preview_path(&self.app, &completed.video_path);
        let _ = self.app.emit("recording-completed", &completed);
        crate::refresh_mcp_tray(&self.app);
        Ok(value)
    }

    fn cancel_recording(&self, context: &ToolCallContext) -> Result<Value, ToolExecutionError> {
        let snapshot = self.recording.snapshot();
        if !snapshot.active {
            return Err(ToolExecutionError::NotFound(
                "No active recording.".into(),
            ));
        }
        match &snapshot.origin {
            Some(RecordingOrigin::User) => {
                return Err(ToolExecutionError::Conflict(
                    "A user-initiated recording is in progress and cannot be controlled by MCP."
                        .into(),
                ));
            }
            Some(RecordingOrigin::Agent { .. }) => {}
            None => {
                return Err(ToolExecutionError::NotFound(
                    "No active recording.".into(),
                ))
            }
        }
        let origin = Self::agent_origin(context);
        let completed = self
            .recording
            .stop_for_origin(&origin)
            .map_err(map_recording_error)?;
        self.recording
            .discard_completed_recording(&completed)
            .map_err(map_recording_error)?;
        crate::close_pill_window(&self.app);
        crate::close_guide_window(&self.app);
        let _ = self.app.emit("recording-failed", "Agent recording was cancelled.");
        crate::refresh_mcp_tray(&self.app);
        Ok(json!({ "cancelled": true }))
    }

    fn list_staged_recordings(&self) -> Result<Value, ToolExecutionError> {
        let recordings = self
            .recording
            .list_staged_recordings()
            .map_err(map_recording_error)?;
        serde_json::to_value(recordings).map_err(internal_json)
    }
}

impl ToolExecutor for DesktopToolExecutor {
    fn execute(
        &self,
        context: &ToolCallContext,
        tool: ToolName,
        arguments: ToolArguments,
    ) -> Result<Value, ToolExecutionError> {
        self.execute_tool(context, tool, arguments)
    }

    fn cancel_token(&self, token_id: &str) {
        let result = self.recording.stop_agent_for_token(token_id);
        self.handle_cancelled_agent_recording(result);
    }

    fn cancel_all(&self) {
        let result = self.recording.stop_agent_any();
        self.handle_cancelled_agent_recording(result);
    }
}

impl DesktopToolExecutor {
    fn handle_cancelled_agent_recording(
        &self,
        result: Result<Option<CompletedRecording>, RecordingServiceError>,
    ) {
        if matches!(result, Ok(Some(_))) || result.is_err() {
            crate::close_pill_window(&self.app);
            crate::close_guide_window(&self.app);
            let _ = self.app.emit(
                "recording-failed",
                "Agent recording stopped because the MCP session ended.",
            );
            crate::refresh_mcp_tray(&self.app);
        }
    }
}

const MAX_SCREENSHOT_OUTPUT_DIMENSION: u64 = 8192;
const MAX_SCREENSHOT_OUTPUT_PIXELS: u64 = 16_000_000;

fn trim_zoom_factor(zoom: f64) -> String {
    let text = format!("{zoom:.2}");
    text.trim_end_matches('0').trim_end_matches('.').to_string()
}

fn apply_screenshot_crop(
    frame: &CaptureFrame,
    crop: Option<IpcRect>,
) -> Result<CaptureFrame, ToolExecutionError> {
    let Some(crop) = crop else {
        return Ok(frame.clone());
    };
    let scale = frame.scale_factor.max(1.0);
    let phys_x = (crop.x as f64 * scale).round().max(0.0) as u32;
    let phys_y = (crop.y as f64 * scale).round().max(0.0) as u32;
    let phys_w = ((crop.width as f64 * scale).round() as u32).max(1);
    let phys_h = ((crop.height as f64 * scale).round() as u32).max(1);
    if phys_x >= frame.width
        || phys_y >= frame.height
        || phys_x.saturating_add(phys_w) > frame.width
        || phys_y.saturating_add(phys_h) > frame.height
    {
        let logical_w = (frame.width as f64 / scale).round().max(1.0) as u32;
        let logical_h = (frame.height as f64 / scale).round().max(1.0) as u32;
        return Err(ToolExecutionError::InvalidRequest(format!(
            "crop rectangle is outside the captured target ({logical_w}x{logical_h} logical pixels)"
        )));
    }
    frame
        .crop(Rect {
            x: phys_x as i32,
            y: phys_y as i32,
            width: phys_w,
            height: phys_h,
        })
        .map_err(|error| {
            ToolExecutionError::InvalidRequest(format!("Could not crop screenshot: {error}"))
        })
}

fn apply_screenshot_zoom(
    frame: &CaptureFrame,
    zoom: f64,
) -> Result<CaptureFrame, ToolExecutionError> {
    if zoom <= 1.0 {
        return Ok(frame.clone());
    }
    let out_w = (frame.width as f64 * zoom).round().max(1.0) as u64;
    let out_h = (frame.height as f64 * zoom).round().max(1.0) as u64;
    if out_w > MAX_SCREENSHOT_OUTPUT_DIMENSION
        || out_h > MAX_SCREENSHOT_OUTPUT_DIMENSION
        || out_w.saturating_mul(out_h) > MAX_SCREENSHOT_OUTPUT_PIXELS
    {
        return Err(ToolExecutionError::InvalidRequest(format!(
            "zoomed screenshot would be {out_w}x{out_h}, above the {MAX_SCREENSHOT_OUTPUT_DIMENSION}px / {} megapixel limit. Crop a smaller region or lower the zoom.",
            MAX_SCREENSHOT_OUTPUT_PIXELS / 1_000_000
        )));
    }
    let rgba = image::RgbaImage::from_raw(frame.width, frame.height, frame.rgba.clone()).ok_or_else(
        || ToolExecutionError::Internal("Could not read captured screenshot pixels.".into()),
    )?;
    let resized = image::DynamicImage::ImageRgba8(rgba)
        .resize_exact(out_w as u32, out_h as u32, image::imageops::FilterType::CatmullRom)
        .to_rgba8();
    Ok(CaptureFrame {
        width: out_w as u32,
        height: out_h as u32,
        scale_factor: frame.scale_factor,
        display_id: frame.display_id,
        rgba: resized.into_raw(),
    })
}

fn to_service_target(target: McpCaptureTarget) -> ServiceTarget {
    match target {
        McpCaptureTarget::Display { display_id } => ServiceTarget::Display { display_id },
        McpCaptureTarget::Window { window_id } => ServiceTarget::Window { window_id },
        McpCaptureTarget::Region { display_id, rect } => ServiceTarget::Region {
            display_id,
            rect: Rect {
                x: rect.x,
                y: rect.y,
                width: rect.width,
                height: rect.height,
            },
        },
    }
}

fn framing_name(framing: RecordingFraming) -> &'static str {
    match framing {
        RecordingFraming::Desktop16x9 => "desktop16x9",
        RecordingFraming::Portrait9x16 => "portrait9x16",
        RecordingFraming::CustomRegion => "custom_region",
        RecordingFraming::DualMode => "dual_mode",
    }
}

fn describe_target(target: &McpCaptureTarget) -> String {
    match target {
        McpCaptureTarget::Display { display_id } => format!("display {display_id}"),
        McpCaptureTarget::Window { window_id } => format!("window {window_id}"),
        McpCaptureTarget::Region { display_id, rect } => format!(
            "region display {} ({},{} {}x{})",
            display_id, rect.x, rect.y, rect.width, rect.height
        ),
    }
}

fn clamp_to_display(display: &DisplayInfo, rect: Rect) -> Result<Rect, ToolExecutionError> {
    lsr_services::clamp_region_to_display(display, rect).map_err(map_capture_error)
}

fn centered_aspect_rect(area: Rect, aspect_w: u32, aspect_h: u32) -> Rect {
    let area_w = area.width.max(2) as f64;
    let area_h = area.height.max(2) as f64;
    let ratio = aspect_w as f64 / aspect_h as f64;
    let mut width = area_w;
    let mut height = (width / ratio).round();
    if height > area_h {
        height = area_h;
        width = (height * ratio).round();
    }
    let width = ((width.round() as u32).max(2)) & !1;
    let height = ((height.round() as u32).max(2)) & !1;
    let width = width.min(area.width.max(2));
    let height = height.min(area.height.max(2));
    Rect {
        x: area.x + ((area.width.saturating_sub(width)) / 2) as i32,
        y: area.y + ((area.height.saturating_sub(height)) / 2) as i32,
        width,
        height,
    }
}

fn scale_to_fit(width: f64, height: f64, max_w: f64, max_h: f64) -> (u32, u32) {
    let scale = (max_w / width).min(max_h / height).min(1.0);
    let out_w = ((width * scale).round() as u32).max(2) & !1;
    let out_h = ((height * scale).round() as u32).max(2) & !1;
    (out_w, out_h)
}

fn map_capture_error(err: CaptureError) -> ToolExecutionError {
    match err {
        CaptureError::PermissionDenied => ToolExecutionError::PermissionDenied(
            "Screen Recording permission is not active. Enable it in System Settings, then try again."
                .into(),
        ),
        CaptureError::DisplayNotFound(_) => {
            ToolExecutionError::NotFound("The selected display is no longer available.".into())
        }
        CaptureError::WindowNotFound(_) => {
            ToolExecutionError::NotFound("The selected window is no longer available.".into())
        }
        CaptureError::ProtectedContent(_) => ToolExecutionError::PermissionDenied(
            "That window is protected by macOS and cannot be captured.".into(),
        ),
        CaptureError::WindowCaptureUnsupported => ToolExecutionError::Forbidden(
            "Window capture is not supported on this system.".into(),
        ),
        CaptureError::InvalidRegion(message) => ToolExecutionError::InvalidRequest(message),
        CaptureError::Backend(_) | CaptureError::Image(_) | CaptureError::Io(_) => {
            ToolExecutionError::Internal(
                "Capture failed. Check screen recording permission and try again.".into(),
            )
        }
    }
}

fn map_media_error(err: MediaError) -> ToolExecutionError {
    match err {
        MediaError::AlreadyRecording => {
            ToolExecutionError::Conflict("A recording is already in progress.".into())
        }
        MediaError::NotRecording => ToolExecutionError::NotFound("No active recording.".into()),
        MediaError::NoEncoder => {
            ToolExecutionError::Internal("No suitable encoder is available.".into())
        }
        _ => ToolExecutionError::Internal(
            "Recording failed. Check permissions and try again.".into(),
        ),
    }
}

fn map_recording_error(err: RecordingServiceError) -> ToolExecutionError {
    match err {
        RecordingServiceError::AlreadyRecording => {
            ToolExecutionError::Conflict("A recording is already in progress.".into())
        }
        RecordingServiceError::NotRecording => {
            ToolExecutionError::NotFound("No active recording.".into())
        }
        RecordingServiceError::NotOwned => ToolExecutionError::Conflict(
            "The active recording belongs to another session.".into(),
        ),
        RecordingServiceError::StartUnsupported | RecordingServiceError::Unsupported => {
            ToolExecutionError::Forbidden(
                "Screen recording is not supported on this system.".into(),
            )
        }
        RecordingServiceError::StateUnavailable => {
            ToolExecutionError::Internal("Recording state is unavailable.".into())
        }
        RecordingServiceError::Media(err) => map_media_error(err),
    }
}

fn internal_json(err: serde_json::Error) -> ToolExecutionError {
    ToolExecutionError::Internal(format!("Could not format result: {err}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn centered_aspect_rect_keeps_even_dimensions_inside_area() {
        let area = Rect {
            x: 10,
            y: 20,
            width: 640,
            height: 400,
        };
        let crop = centered_aspect_rect(area, 16, 9);
        assert_eq!(crop.width % 2, 0);
        assert_eq!(crop.height % 2, 0);
        assert!(crop.x >= area.x && crop.y >= area.y);
        assert!(crop.x as u32 + crop.width <= area.x as u32 + area.width);
        assert!(crop.y as u32 + crop.height <= area.y as u32 + area.height);
    }

    #[test]
    fn scale_to_fit_preserves_even_output_and_never_upscales() {
        assert_eq!(scale_to_fit(1280.0, 800.0, 1920.0, 1080.0), (1280, 800));
        let (w, h) = scale_to_fit(3584.0, 2240.0, 1920.0, 1080.0);
        assert!(w <= 1920 && h <= 1080);
        assert_eq!(w % 2, 0);
        assert_eq!(h % 2, 0);
    }

    #[test]
    fn capture_error_mapping_is_user_facing() {
        let err = map_capture_error(CaptureError::WindowNotFound(42));
        assert_eq!(err.code(), lsr_mcp::IpcErrorCode::NotFound);
        let err = map_capture_error(CaptureError::ProtectedContent(42));
        assert_eq!(err.code(), lsr_mcp::IpcErrorCode::PermissionDenied);
        let err = map_capture_error(CaptureError::Backend("internal".into()));
        assert!(!err.message().contains("internal"));
    }
}
