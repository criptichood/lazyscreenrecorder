#[cfg(target_os = "macos")]
use std::io::{BufRead, BufReader, Write};
#[cfg(target_os = "macos")]
use std::path::{Path, PathBuf};
#[cfg(target_os = "macos")]
use std::process::{Child, ChildStdin, Command, Stdio};
#[cfg(target_os = "macos")]
use std::sync::{Arc, Mutex};

#[cfg(target_os = "macos")]
use lsr_core::geometry::{centered_16x9_crop, dual_mode_portrait_crop, Rect};
#[cfg(target_os = "macos")]
use lsr_core::presets::FramingMode;
#[cfg(target_os = "macos")]
use lsr_core::settings::SeparateAudioFormat;
#[cfg(target_os = "macos")]
use serde::Serialize;

#[cfg(target_os = "macos")]
use crate::{
    motion_sidecar_path, AudioInputDevice, CompletedRecording, DualExportRequest, DualExportResult,
    EncoderCapability, MediaError, MicMonitorSample, RecordingConfig, RecordingPhase,
    RecordingTelemetry, StagingManager,
};

#[cfg(all(target_os = "macos", debug_assertions))]
const SWIFT_SOURCE: &str = include_str!("../native/macos_recorder.swift");

/// Persistent log for the most recent recorder helper session (stderr + session config).
#[cfg(target_os = "macos")]
pub fn recorder_log_path() -> PathBuf {
    dirs::cache_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("LazyScreenRecorder")
        .join("recorder_last.log")
}

/// Ensure the native macOS ScreenCaptureKit + VideoToolbox helper binary is available.
#[cfg(target_os = "macos")]
pub fn ensure_helper_binary() -> Result<PathBuf, MediaError> {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let bundled = dir.join("lsr-macos-recorder");
            if bundled.is_file() {
                lsr_core::macos_code_sign::verify_bundled_executable(
                    &bundled,
                    "lsr-macos-recorder",
                )
                .map_err(|message| {
                    MediaError::Encoder(format!(
                        "The bundled macOS recorder helper is invalid: {message}"
                    ))
                })?;
                return Ok(bundled);
            }
        }
    }

    #[cfg(debug_assertions)]
    {
        return compile_dev_helper();
    }

    #[cfg(not(debug_assertions))]
    {
        Err(MediaError::Encoder(
            "The bundled macOS recorder helper is missing. Reinstall LazyScreenRecorder.".into(),
        ))
    }
}

#[cfg(all(target_os = "macos", debug_assertions))]
fn compile_dev_helper() -> Result<PathBuf, MediaError> {
    let cache_base = dirs::cache_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("LazyScreenRecorder")
        .join("bin");
    std::fs::create_dir_all(&cache_base)?;

    let mut hash: u64 = 0xcbf29ce484222325;
    for &b in SWIFT_SOURCE.as_bytes() {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    let hash_tag = format!("v{}_{:016x}", lsr_core::APP_VERSION, hash);
    let bin_path = cache_base.join(format!("lsr-macos-recorder-{hash_tag}"));
    if bin_path.is_file() {
        return Ok(bin_path);
    }

    let pid = std::process::id();
    let src_path = cache_base.join(format!("macos_recorder_{pid}.swift"));
    let tmp_bin_path = cache_base.join(format!("lsr-macos-recorder-{hash_tag}.{pid}.tmp"));
    std::fs::write(&src_path, SWIFT_SOURCE)?;

    let output = Command::new("swiftc")
        .arg("-O")
        .arg(&src_path)
        .arg("-o")
        .arg(&tmp_bin_path)
        .args([
            "-framework",
            "AVFoundation",
            "-framework",
            "CoreGraphics",
            "-framework",
            "CoreMedia",
            "-framework",
            "CoreVideo",
            "-framework",
            "ScreenCaptureKit",
            "-framework",
            "VideoToolbox",
        ])
        .output()?;

    let _ = std::fs::remove_file(&src_path);

    if !output.status.success() {
        let _ = std::fs::remove_file(&tmp_bin_path);
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(MediaError::Encoder(format!(
            "Failed to compile macOS recorder helper: {stderr}"
        )));
    }

    if std::fs::rename(&tmp_bin_path, &bin_path).is_err() {
        let _ = std::fs::remove_file(&tmp_bin_path);
        if !bin_path.is_file() {
            return Err(MediaError::Encoder(
                "Failed to publish compiled macOS recorder helper".into(),
            ));
        }
    }

    Ok(bin_path)
}

#[cfg(target_os = "macos")]
pub fn list_audio_inputs() -> Result<Vec<AudioInputDevice>, MediaError> {
    let bin = ensure_helper_binary()?;
    let out = Command::new(bin).arg("list-mics").output()?;
    if !out.status.success() {
        return Err(MediaError::Encoder(
            String::from_utf8_lossy(&out.stderr).to_string(),
        ));
    }
    let devices: Vec<AudioInputDevice> = serde_json::from_slice(&out.stdout)?;
    Ok(devices)
}

#[cfg(target_os = "macos")]
pub fn probe_live_encoders() -> Result<Vec<EncoderCapability>, MediaError> {
    let bin = ensure_helper_binary()?;
    let out = Command::new(bin).arg("probe-encoders").output()?;
    if !out.status.success() {
        return Err(MediaError::Encoder(
            String::from_utf8_lossy(&out.stderr).to_string(),
        ));
    }
    let caps: Vec<EncoderCapability> = serde_json::from_slice(&out.stdout)?;
    Ok(caps)
}

#[cfg(target_os = "macos")]
#[derive(Serialize)]
struct HelperJobConfig {
    display_id: u32,
    crop_rect: Option<lsr_core::geometry::Rect>,
    output_width: u32,
    output_height: u32,
    fps: u32,
    bitrate_mbps: u32,
    capture_mic: bool,
    mic_device_id: Option<String>,
    mic_gain: f64,
    voice_limiter: bool,
    capture_system_audio: bool,
    show_cursor: bool,
    video_path: String,
    separate_audio_path: Option<String>,
    separate_audio_format: Option<String>,
    exclude_bundle_id: Option<String>,
    mouse_follow: bool,
}

#[cfg(target_os = "macos")]
pub struct ActiveMacOsRecording {
    child: Child,
    stdin: ChildStdin,
    config_path: PathBuf,
    output_width: u32,
    output_height: u32,
    fps: u32,
    completed: Arc<Mutex<Option<Result<CompletedRecording, String>>>>,
    telemetry: Arc<Mutex<RecordingTelemetry>>,
}

#[cfg(target_os = "macos")]
impl Drop for ActiveMacOsRecording {
    fn drop(&mut self) {
        if let Ok(None) = self.child.try_wait() {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
        let _ = std::fs::remove_file(&self.config_path);
    }
}

#[cfg(target_os = "macos")]
impl ActiveMacOsRecording {
    pub fn start<F, E, G>(
        config: &RecordingConfig,
        staging: &StagingManager,
        on_telemetry: F,
        on_error: E,
        on_follow: G,
    ) -> Result<Self, MediaError>
    where
        F: Fn(RecordingTelemetry) + Send + 'static,
        E: Fn(String) + Send + 'static,
        G: Fn(f64) + Send + 'static,
    {
        let bin = ensure_helper_binary()?;
        let mode_tag = match config.framing_mode {
            FramingMode::Desktop16x9 => "landscape",
            FramingMode::Portrait9x16 => "portrait",
            FramingMode::CustomRegion => "region",
            FramingMode::DualMode => "dual",
        };
        let session_id = format!(
            "{mode_tag}_{}",
            chrono::Local::now().format("%Y%m%d_%H%M%S")
        );
        let (video_path, mut audio_path) = staging.allocate_session_paths(&session_id)?;
        if matches!(config.separate_audio_format, SeparateAudioFormat::Wav) {
            audio_path.set_extension("wav");
        }

        let separate_audio_path = if config.save_separate_audio {
            Some(audio_path.display().to_string())
        } else {
            None
        };

        let job = HelperJobConfig {
            display_id: config.display_id,
            crop_rect: config.crop_rect,
            output_width: config.output_width,
            output_height: config.output_height,
            fps: config.fps,
            bitrate_mbps: config.bitrate_mbps,
            capture_mic: config.capture_mic,
            mic_device_id: config.mic_device_id.clone(),
            mic_gain: config.mic_gain,
            voice_limiter: config.voice_limiter,
            capture_system_audio: config.capture_system_audio,
            show_cursor: config.show_cursor,
            video_path: video_path.display().to_string(),
            separate_audio_path,
            separate_audio_format: Some(match config.separate_audio_format {
                SeparateAudioFormat::M4a => "m4a".into(),
                SeparateAudioFormat::Wav => "wav".into(),
            }),
            exclude_bundle_id: Some("com.lazyscreenrecorder.desktop".into()),
            mouse_follow: config.mouse_follow,
        };

        let config_path = staging.dir().join(format!("job_{session_id}.json"));
        let job_json = serde_json::to_string_pretty(&job)?;
        std::fs::write(&config_path, &job_json)?;

        let log_path = recorder_log_path();
        if let Some(parent) = log_path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if let Ok(mut log_file) = std::fs::File::create(&log_path) {
            let _ = writeln!(
                log_file,
                "=== LazyScreenRecorder helper session {session_id} ==="
            );
            let _ = writeln!(log_file, "config: {job_json}");
            let _ = log_file.flush();
        }

        let mut child = Command::new(bin)
            .args([
                "record",
                "--config",
                config_path.to_str().unwrap_or("job.json"),
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?;

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| MediaError::Encoder("Failed to open recorder stdin".into()))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| MediaError::Encoder("Failed to open recorder stdout".into()))?;

        // Always drain stderr (prevents pipe backpressure deadlocks) and persist it to
        // recorder_last.log for diagnosing AVAssetWriter/VideoToolbox failures.
        if let Some(stderr) = child.stderr.take() {
            std::thread::spawn(move || {
                let reader = BufReader::new(stderr);
                let mut log_file = std::fs::OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(&log_path)
                    .ok();
                for line in reader.lines().map_while(Result::ok) {
                    if let Some(file) = log_file.as_mut() {
                        let _ = writeln!(file, "{line}");
                        let _ = file.flush();
                    }
                }
            });
        }

        let telemetry = Arc::new(Mutex::new(RecordingTelemetry {
            phase: RecordingPhase::Recording,
            elapsed_ms: 0,
            mic_level: 0.0,
            system_level: 0.0,
            mic_muted: false,
            mouse_follow: false,
            mouse_follow_paused: false,
            dropped_frames: 0,
            active_encoder: "VideoToolbox H.264 (Hardware)".into(),
            staging_video_path: Some(video_path.display().to_string()),
        }));
        let completed: Arc<Mutex<Option<Result<CompletedRecording, String>>>> =
            Arc::new(Mutex::new(None));

        let telemetry_bg = Arc::clone(&telemetry);
        let completed_bg = Arc::clone(&completed);
        let staging_vid_str = video_path.display().to_string();
        let is_dual_mode = matches!(config.framing_mode, FramingMode::DualMode);

        std::thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines().map_while(Result::ok) {
                let Ok(val) = serde_json::from_str::<serde_json::Value>(&line) else {
                    continue;
                };
                match val.get("type").and_then(|t| t.as_str()) {
                    Some("telemetry") => {
                        let phase = match val.get("phase").and_then(|p| p.as_str()) {
                            Some("paused") => RecordingPhase::Paused,
                            _ => RecordingPhase::Recording,
                        };
                        let t = RecordingTelemetry {
                            phase,
                            elapsed_ms: val.get("elapsed_ms").and_then(|v| v.as_u64()).unwrap_or(0),
                            mic_level: val.get("mic_level").and_then(|v| v.as_f64()).unwrap_or(0.0)
                                as f32,
                            system_level: val
                                .get("system_level")
                                .and_then(|v| v.as_f64())
                                .unwrap_or(0.0) as f32,
                            mic_muted: val
                                .get("mic_muted")
                                .and_then(|v| v.as_bool())
                                .unwrap_or(false),
                            mouse_follow: val
                                .get("mouse_follow")
                                .and_then(|v| v.as_bool())
                                .unwrap_or(false),
                            mouse_follow_paused: val
                                .get("mouse_follow_paused")
                                .and_then(|v| v.as_bool())
                                .unwrap_or(false),
                            dropped_frames: val
                                .get("dropped_frames")
                                .and_then(|v| v.as_u64())
                                .unwrap_or(0),
                            active_encoder: val
                                .get("active_encoder")
                                .and_then(|v| v.as_str())
                                .unwrap_or("VideoToolbox H.264 (Hardware)")
                                .to_string(),
                            staging_video_path: Some(staging_vid_str.clone()),
                        };
                        if let Ok(mut guard) = telemetry_bg.lock() {
                            *guard = t.clone();
                        }
                        on_telemetry(t);
                    }
                    Some("follow_offset") => {
                        if let Some(offset) = val.get("offset_ratio").and_then(|v| v.as_f64()) {
                            on_follow(offset);
                        }
                    }
                    Some("completed") => {
                        let rec = CompletedRecording {
                            video_path: val
                                .get("video_path")
                                .and_then(|v| v.as_str())
                                .unwrap_or(&staging_vid_str)
                                .to_string(),
                            separate_audio_path: val
                                .get("separate_audio_path")
                                .and_then(|v| v.as_str())
                                .map(ToString::to_string),
                            duration_ms: val
                                .get("duration_ms")
                                .and_then(|v| v.as_u64())
                                .unwrap_or(0),
                            width: val.get("width").and_then(|v| v.as_u64()).unwrap_or(0) as u32,
                            height: val.get("height").and_then(|v| v.as_u64()).unwrap_or(0) as u32,
                            fps: val.get("fps").and_then(|v| v.as_u64()).unwrap_or(60) as u32,
                            size_bytes: val.get("size_bytes").and_then(|v| v.as_u64()).unwrap_or(0),
                            active_encoder: val
                                .get("active_encoder")
                                .and_then(|v| v.as_str())
                                .unwrap_or("VideoToolbox H.264 (Hardware)")
                                .to_string(),
                            is_dual_mode,
                            follow_mouse: val
                                .get("follow_mouse")
                                .and_then(|v| v.as_bool())
                                .unwrap_or(false),
                        };
                        if let Ok(mut guard) = completed_bg.lock() {
                            *guard = Some(Ok(rec));
                        }
                    }
                    Some("error") => {
                        let msg = val
                            .get("message")
                            .and_then(|v| v.as_str())
                            .unwrap_or("Recorder error")
                            .to_string();
                        if let Ok(mut guard) = completed_bg.lock() {
                            *guard = Some(Err(msg.clone()));
                        }
                        on_error(msg);
                    }
                    _ => {}
                }
            }
        });

        Ok(Self {
            child,
            stdin,
            config_path,
            output_width: config.output_width,
            output_height: config.output_height,
            fps: config.fps,
            completed,
            telemetry,
        })
    }

    pub fn pause(&mut self) -> Result<(), MediaError> {
        writeln!(self.stdin, "{{\"cmd\":\"pause\"}}")?;
        self.stdin.flush()?;
        Ok(())
    }

    pub fn resume(&mut self) -> Result<(), MediaError> {
        writeln!(self.stdin, "{{\"cmd\":\"resume\"}}")?;
        self.stdin.flush()?;
        Ok(())
    }

    pub fn set_mic_muted(&mut self, muted: bool) -> Result<(), MediaError> {
        let cmd = if muted { "mute_mic" } else { "unmute_mic" };
        writeln!(self.stdin, "{{\"cmd\":\"{cmd}\"}}")?;
        self.stdin.flush()?;
        Ok(())
    }

    pub fn set_mouse_follow_paused(&mut self, paused: bool) -> Result<(), MediaError> {
        let cmd = if paused {
            "pause_follow"
        } else {
            "resume_follow"
        };
        writeln!(self.stdin, "{{\"cmd\":\"{cmd}\"}}")?;
        self.stdin.flush()?;
        Ok(())
    }

    pub fn current_telemetry(&self) -> RecordingTelemetry {
        self.telemetry
            .lock()
            .map(|g| g.clone())
            .unwrap_or_else(|_| RecordingTelemetry {
                phase: RecordingPhase::Recording,
                elapsed_ms: 0,
                mic_level: 0.0,
                system_level: 0.0,
                mic_muted: false,
                mouse_follow: false,
                mouse_follow_paused: false,
                dropped_frames: 0,
                active_encoder: "VideoToolbox H.264 (Hardware)".into(),
                staging_video_path: None,
            })
    }

    pub fn stop(mut self) -> Result<CompletedRecording, MediaError> {
        let _ = writeln!(self.stdin, "{{\"cmd\":\"stop\"}}");
        let _ = self.stdin.flush();

        // Wait up to 10 seconds for clean AVAssetWriter finalization before force-killing
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        loop {
            match self.child.try_wait() {
                Ok(Some(_)) => break,
                Ok(None) if std::time::Instant::now() < deadline => {
                    std::thread::sleep(std::time::Duration::from_millis(35));
                }
                _ => {
                    let _ = self.child.kill();
                    let _ = self.child.wait();
                    break;
                }
            }
        }
        let _ = std::fs::remove_file(&self.config_path);

        // Wait briefly for stdout reader thread to parse the final `completed` JSON line
        for _ in 0..40 {
            if let Ok(mut guard) = self.completed.lock() {
                if let Some(res) = guard.take() {
                    return res.map_err(MediaError::Encoder);
                }
            }
            std::thread::sleep(std::time::Duration::from_millis(40));
        }

        // Crash-safe fallback: if fragmented MP4 on disk already has valid data, recover it
        // instead of discarding the user's recording!
        let tel = self.current_telemetry();
        if let Some(path_str) = tel.staging_video_path {
            if let Ok(meta) = std::fs::metadata(&path_str) {
                if meta.len() >= 1024 {
                    let is_dual_mode = path_str.contains("rec_dual_");
                    let follow_mouse = motion_sidecar_path(Path::new(&path_str)).is_file();
                    return Ok(CompletedRecording {
                        video_path: path_str,
                        separate_audio_path: None,
                        duration_ms: tel.elapsed_ms,
                        width: self.output_width & !1,
                        height: self.output_height & !1,
                        fps: self.fps,
                        size_bytes: meta.len(),
                        active_encoder: tel.active_encoder,
                        is_dual_mode,
                        follow_mouse,
                    });
                }
            }
        }

        Err(MediaError::Encoder(
            "Recorder exited without returning completion metadata".into(),
        ))
    }
}

#[cfg(target_os = "macos")]
pub struct ActiveMicMonitor {
    child: Child,
    stdin: ChildStdin,
}

#[cfg(target_os = "macos")]
impl Drop for ActiveMicMonitor {
    fn drop(&mut self) {
        if let Ok(None) = self.child.try_wait() {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}

#[cfg(target_os = "macos")]
impl ActiveMicMonitor {
    pub fn start<F>(device_id: Option<&str>, gain: f64, on_sample: F) -> Result<Self, MediaError>
    where
        F: Fn(MicMonitorSample) + Send + 'static,
    {
        let bin = ensure_helper_binary()?;
        let mut cmd = Command::new(bin);
        cmd.arg("monitor-mic")
            .arg("--gain")
            .arg(format!("{:.2}", gain.clamp(0.0, 2.5)));
        if let Some(id) = device_id {
            if !id.is_empty() {
                cmd.arg("--device").arg(id);
            }
        }
        let mut child = cmd
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| MediaError::Encoder("Failed to open mic monitor stdin".into()))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| MediaError::Encoder("Failed to open mic monitor stdout".into()))?;

        std::thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines().map_while(Result::ok) {
                let Ok(val) = serde_json::from_str::<serde_json::Value>(&line) else {
                    continue;
                };
                if val.get("type").and_then(|t| t.as_str()) == Some("mic_level") {
                    let sample = MicMonitorSample {
                        level: val.get("level").and_then(|v| v.as_f64()).unwrap_or(0.0) as f32,
                        db: val.get("db").and_then(|v| v.as_f64()).unwrap_or(-60.0) as f32,
                    };
                    on_sample(sample);
                }
            }
        });

        Ok(Self { child, stdin })
    }

    pub fn set_gain(&mut self, gain: f64) -> Result<(), MediaError> {
        writeln!(self.stdin, "{{\"gain\":{:.2}}}", gain.clamp(0.0, 2.5))?;
        self.stdin.flush()?;
        Ok(())
    }

    pub fn stop(mut self) {
        let _ = writeln!(self.stdin, "{{\"cmd\":\"stop\"}}");
        let _ = self.stdin.flush();
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[cfg(target_os = "macos")]
#[derive(Serialize)]
struct HelperDualExportConfig {
    master_path: String,
    desktop_output_path: String,
    mobile_output_path: String,
    desktop_crop: Rect,
    desktop_width: u32,
    desktop_height: u32,
    mobile_crop: Rect,
    mobile_width: u32,
    mobile_height: u32,
    fps: u32,
    master_width: u32,
    mobile_motion_path: Option<String>,
}

#[cfg(target_os = "macos")]
pub fn export_dual_outputs(req: &DualExportRequest) -> Result<DualExportResult, MediaError> {
    let bin = ensure_helper_binary()?;
    let staging = StagingManager::default_dir()?;
    let desktop_crop = centered_16x9_crop(req.master_width, req.master_height);
    let mobile_crop =
        dual_mode_portrait_crop(req.master_width, req.master_height, req.mobile_offset_ratio);

    // Mouse-follow trajectory sidecar written by the recorder beside the staged master.
    let motion_path = motion_sidecar_path(Path::new(&req.master_path));
    let mobile_motion_path = if motion_path.is_file() {
        Some(motion_path.display().to_string())
    } else {
        None
    };

    let helper_cfg = HelperDualExportConfig {
        master_path: req.master_path.clone(),
        desktop_output_path: req.desktop_output_path.clone(),
        mobile_output_path: req.mobile_output_path.clone(),
        desktop_crop,
        desktop_width: req.desktop_width,
        desktop_height: req.desktop_height,
        mobile_crop,
        mobile_width: req.mobile_width,
        mobile_height: req.mobile_height,
        fps: req.fps,
        master_width: req.master_width,
        mobile_motion_path,
    };

    let cfg_path = staging.dir().join(format!(
        "dual_export_{}.json",
        chrono::Local::now().format("%Y%m%d_%H%M%S")
    ));
    std::fs::write(&cfg_path, serde_json::to_string_pretty(&helper_cfg)?)?;

    let out = Command::new(bin)
        .args([
            "export-dual",
            "--config",
            cfg_path.to_str().unwrap_or("dual_export.json"),
        ])
        .output()?;
    let _ = std::fs::remove_file(&cfg_path);

    if !out.status.success() {
        return Err(MediaError::Encoder(
            String::from_utf8_lossy(&out.stderr).to_string(),
        ));
    }

    let val: serde_json::Value = serde_json::from_slice(&out.stdout)?;
    Ok(DualExportResult {
        desktop_path: val
            .get("desktop_path")
            .and_then(|v| v.as_str())
            .unwrap_or(&req.desktop_output_path)
            .to_string(),
        mobile_path: val
            .get("mobile_path")
            .and_then(|v| v.as_str())
            .unwrap_or(&req.mobile_output_path)
            .to_string(),
        audio_path: None,
        desktop_bytes: val
            .get("desktop_bytes")
            .and_then(|v| v.as_u64())
            .unwrap_or(0),
        mobile_bytes: val
            .get("mobile_bytes")
            .and_then(|v| v.as_u64())
            .unwrap_or(0),
        elapsed_ms: val.get("elapsed_ms").and_then(|v| v.as_u64()).unwrap_or(0),
    })
}
