use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc::{self, TryRecvError};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use lsr_core::geometry::{dual_mode_portrait_crop, Rect};
use lsr_core::presets::FramingMode;
use lsr_core::settings::SeparateAudioFormat;
use xcap::image::imageops::{crop_imm, resize, FilterType};
use xcap::image::RgbaImage;

use crate::desktop::audio::{
    open_mic_track, open_system_track, OpenAudioTrack, RecorderAudioControl,
};
use crate::desktop::ffmpeg::{
    find_ffmpeg, find_vaapi_render_device, select_desktop_encoders, VideoEncoderProcess,
};
use crate::desktop::motion::{CursorMapper, MotionTracker};
use crate::{
    build_recording_ffmpeg_args, motion_sidecar_path, run_with_encoder_fallback,
    CompletedRecording, MediaError, RecordingConfig, RecordingPhase, RecordingTelemetry,
    StagingManager,
};

type TelemetryCallback = Box<dyn Fn(RecordingTelemetry) + Send>;
type FollowCallback = Box<dyn Fn(f64) + Send>;

struct Clock {
    start: Instant,
    paused_started: Option<Instant>,
    paused_total: Duration,
}

impl Clock {
    fn new() -> Self {
        Self {
            start: Instant::now(),
            paused_started: None,
            paused_total: Duration::ZERO,
        }
    }

    fn active_elapsed(&self) -> Duration {
        let now = Instant::now();
        let current_pause = self
            .paused_started
            .map(|started| now.saturating_duration_since(started))
            .unwrap_or(Duration::ZERO);
        now.saturating_duration_since(self.start)
            .saturating_sub(self.paused_total)
            .saturating_sub(current_pause)
    }

    fn pause(&mut self) {
        if self.paused_started.is_none() {
            self.paused_started = Some(Instant::now());
        }
    }

    fn resume(&mut self) {
        if let Some(started) = self.paused_started.take() {
            self.paused_total += Instant::now().saturating_duration_since(started);
        }
    }
}

struct AudioTrack {
    is_mic: bool,
    path: PathBuf,
    sample_rate: u32,
    channels: u16,
    sink: Arc<Mutex<BufWriter<File>>>,
}

pub struct ActiveDesktopRecording {
    stop: Arc<AtomicBool>,
    paused: Arc<AtomicBool>,
    mic_muted: Arc<AtomicBool>,
    follow_paused: Arc<AtomicBool>,
    clock: Arc<Mutex<Clock>>,
    telemetry: Arc<Mutex<RecordingTelemetry>>,
    worker: Option<JoinHandle<Result<CompletedRecording, MediaError>>>,
}

impl ActiveDesktopRecording {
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
        let ffmpeg = find_ffmpeg()?;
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
            Some(audio_path)
        } else {
            None
        };

        let stop = Arc::new(AtomicBool::new(false));
        let paused = Arc::new(AtomicBool::new(false));
        let mic_muted = Arc::new(AtomicBool::new(false));
        let follow_paused = Arc::new(AtomicBool::new(false));
        let clock = Arc::new(Mutex::new(Clock::new()));
        let telemetry = Arc::new(Mutex::new(RecordingTelemetry {
            phase: RecordingPhase::Recording,
            elapsed_ms: 0,
            mic_level: 0.0,
            system_level: 0.0,
            mic_muted: false,
            mouse_follow: config.mouse_follow,
            mouse_follow_paused: false,
            dropped_frames: 0,
            active_encoder: "FFmpeg H.264".into(),
            staging_video_path: Some(video_path.display().to_string()),
        }));

        let worker_config = config.clone();
        let staging_dir = staging.dir().to_path_buf();
        let worker_stop = Arc::clone(&stop);
        let worker_paused = Arc::clone(&paused);
        let worker_muted = Arc::clone(&mic_muted);
        let worker_follow_paused = Arc::clone(&follow_paused);
        let worker_clock = Arc::clone(&clock);
        let worker_telemetry = Arc::clone(&telemetry);
        let (ready_tx, ready_rx) = mpsc::sync_channel::<Result<(), String>>(1);

        let worker = thread::Builder::new()
            .name("lsr-desktop-recorder".into())
            .spawn(move || {
                let result = run_worker(
                    worker_config,
                    staging_dir,
                    ffmpeg,
                    video_path,
                    separate_audio_path,
                    worker_stop,
                    worker_paused,
                    worker_muted,
                    worker_follow_paused,
                    worker_clock,
                    worker_telemetry,
                    ready_tx.clone(),
                    Box::new(on_telemetry),
                    Box::new(on_follow),
                );
                if let Err(err) = &result {
                    let _ = ready_tx.send(Err(err.to_string()));
                    on_error(err.to_string());
                }
                result
            })
            .map_err(|err| {
                MediaError::Encoder(format!("Could not start recording thread: {err}"))
            })?;

        match ready_rx.recv_timeout(Duration::from_secs(35)) {
            Ok(Ok(())) => Ok(Self {
                stop,
                paused,
                mic_muted,
                follow_paused,
                clock,
                telemetry,
                worker: Some(worker),
            }),
            Ok(Err(message)) => {
                let _ = stop.store(true, Ordering::Relaxed);
                let _ = worker.join();
                Err(MediaError::Encoder(message))
            }
            Err(_) => {
                stop.store(true, Ordering::Relaxed);
                let _ = worker.join();
                Err(MediaError::Encoder(
                    "Screen recorder did not start in time".into(),
                ))
            }
        }
    }

    pub fn pause(&mut self) -> Result<(), MediaError> {
        self.paused.store(true, Ordering::Relaxed);
        if let Ok(mut clock) = self.clock.lock() {
            clock.pause();
        }
        Ok(())
    }

    pub fn resume(&mut self) -> Result<(), MediaError> {
        if let Ok(mut clock) = self.clock.lock() {
            clock.resume();
        }
        self.paused.store(false, Ordering::Relaxed);
        Ok(())
    }

    pub fn set_mic_muted(&mut self, muted: bool) -> Result<(), MediaError> {
        self.mic_muted.store(muted, Ordering::Relaxed);
        Ok(())
    }

    pub fn set_mouse_follow_paused(&mut self, paused: bool) -> Result<(), MediaError> {
        self.follow_paused.store(paused, Ordering::Relaxed);
        Ok(())
    }

    pub fn current_telemetry(&self) -> RecordingTelemetry {
        self.telemetry
            .lock()
            .map(|guard| guard.clone())
            .unwrap_or_else(|_| RecordingTelemetry {
                phase: RecordingPhase::Recording,
                elapsed_ms: 0,
                mic_level: 0.0,
                system_level: 0.0,
                mic_muted: false,
                mouse_follow: false,
                mouse_follow_paused: false,
                dropped_frames: 0,
                active_encoder: "FFmpeg H.264".into(),
                staging_video_path: None,
            })
    }

    pub fn stop(mut self) -> Result<CompletedRecording, MediaError> {
        self.stop.store(true, Ordering::Relaxed);
        let Some(worker) = self.worker.take() else {
            return Err(MediaError::NotRecording);
        };
        match worker.join() {
            Ok(result) => result,
            Err(_) => Err(MediaError::Encoder("Recorder thread failed".into())),
        }
    }
}

impl Drop for ActiveDesktopRecording {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn run_worker(
    config: RecordingConfig,
    staging_dir: PathBuf,
    ffmpeg: PathBuf,
    video_path: PathBuf,
    separate_audio_path: Option<PathBuf>,
    stop: Arc<AtomicBool>,
    paused: Arc<AtomicBool>,
    mic_muted: Arc<AtomicBool>,
    follow_paused: Arc<AtomicBool>,
    clock: Arc<Mutex<Clock>>,
    telemetry: Arc<Mutex<RecordingTelemetry>>,
    ready_tx: mpsc::SyncSender<Result<(), String>>,
    on_telemetry: TelemetryCallback,
    on_follow: FollowCallback,
) -> Result<CompletedRecording, MediaError> {
    let output_width = (config.output_width & !1).max(2);
    let output_height = (config.output_height & !1).max(2);
    let fps = config.fps.max(1);
    let is_dual = matches!(config.framing_mode, FramingMode::DualMode);

    let monitors = xcap::Monitor::all()
        .map_err(|err| MediaError::Encoder(format!("Could not enumerate displays: {err}")))?;
    let monitor = monitors
        .into_iter()
        .find(|monitor| monitor.id().ok() == Some(config.display_id))
        .ok_or_else(|| MediaError::Encoder(format!("Display {} not found", config.display_id)))?;
    let monitor_width_raw = monitor
        .width()
        .map_err(|err| MediaError::Encoder(format!("Could not read display size: {err}")))?
        as f64;
    let monitor_height_raw = monitor
        .height()
        .map_err(|err| MediaError::Encoder(format!("Could not read display size: {err}")))?
        as f64;
    let monitor_x_raw = monitor.x().unwrap_or(0) as f64;
    let scale_factor = monitor
        .scale_factor()
        .ok()
        .map(f64::from)
        .filter(|value| value.is_finite() && *value > 0.0)
        .unwrap_or(1.0);
    let (logical_width, logical_height) = if cfg!(target_os = "windows") {
        (
            (monitor_width_raw / scale_factor).round().max(1.0),
            (monitor_height_raw / scale_factor).round().max(1.0),
        )
    } else {
        (monitor_width_raw.max(1.0), monitor_height_raw.max(1.0))
    };

    let (recorder, frames) = create_video_recorder(&monitor, &config)?;
    recorder
        .start()
        .map_err(|err| MediaError::Encoder(format!("Could not start screen capture: {err}")))?;
    let first_frame = wait_for_first_frame(&frames, Duration::from_secs(30))?;

    let stem = video_path
        .file_stem()
        .and_then(|name| name.to_str())
        .unwrap_or("recording")
        .to_string();
    let work_video = staging_dir.join(format!("{stem}.video.tmp.mp4"));
    let mic_path = staging_dir.join(format!("{stem}.mic.tmp.f32"));
    let sys_path = staging_dir.join(format!("{stem}.sys.tmp.f32"));
    for path in [&work_video, &mic_path, &sys_path] {
        let _ = std::fs::remove_file(path);
    }

    let mic_level = Arc::new(AtomicU32::new(0.0f32.to_bits()));
    let system_level = Arc::new(AtomicU32::new(0.0f32.to_bits()));
    let audio_control = RecorderAudioControl {
        paused: Arc::clone(&paused),
        mic_muted: Arc::clone(&mic_muted),
        mic_level: Arc::clone(&mic_level),
        system_level: Arc::clone(&system_level),
        gain: config.mic_gain,
        limiter: config.voice_limiter,
    };

    log_desktop(&format!(
        "starting desktop recording display={} out={}x{} fps={} mic={} system_audio={} mouse_follow={}",
        config.display_id,
        output_width,
        output_height,
        fps,
        config.capture_mic,
        config.capture_system_audio,
        config.mouse_follow
    ));
    let mut streams: Vec<cpal::Stream> = Vec::new();
    let mut tracks: Vec<AudioTrack> = Vec::new();
    if config.capture_mic {
        match open_mic_track(config.mic_device_id.as_deref(), &mic_path, &audio_control) {
            Ok(OpenAudioTrack {
                stream,
                sample_rate,
                channels,
                sink,
            }) => {
                streams.push(stream);
                tracks.push(AudioTrack {
                    is_mic: true,
                    path: mic_path.clone(),
                    sample_rate,
                    channels,
                    sink,
                });
            }
            Err(err) => log_desktop(&format!("microphone capture unavailable: {err}")),
        }
    }
    if config.capture_system_audio {
        match open_system_track(&sys_path, &audio_control) {
            Ok(OpenAudioTrack {
                stream,
                sample_rate,
                channels,
                sink,
            }) => {
                streams.push(stream);
                tracks.push(AudioTrack {
                    is_mic: false,
                    path: sys_path.clone(),
                    sample_rate,
                    channels,
                    sink,
                });
            }
            Err(err) => log_desktop(&format!("system audio capture unavailable: {err}")),
        }
    }

    let candidates = select_desktop_encoders(&ffmpeg, config.encoder_preference);
    let vaapi_device = find_vaapi_render_device();
    let first_crop = frame_crop_px(
        first_frame.width(),
        first_frame.height(),
        logical_width,
        logical_height,
        config.crop_rect,
    );
    let first_prepared = prepare_frame(&first_frame, first_crop, output_width, output_height);
    let work_video_str = work_video.display().to_string();

    let (selected_encoder, mut encoder) =
        match run_with_encoder_fallback(&candidates, |candidate| {
            let _ = std::fs::remove_file(&work_video);
            let encoder_args = build_recording_ffmpeg_args(
                candidate,
                output_width,
                output_height,
                fps,
                config.bitrate_mbps,
                &work_video_str,
                vaapi_device.as_deref(),
            );
            let mut proc = VideoEncoderProcess::spawn(&ffmpeg, &encoder_args)?;
            if let Err(err) = proc
                .stdin
                .write_all(first_prepared.as_raw())
                .and_then(|_| proc.stdin.flush())
            {
                proc.abort();
                let _ = std::fs::remove_file(&work_video);
                log_desktop(&format!(
                    "encoder {} rejected initial frame ({err}); trying fallback",
                    candidate.ffmpeg_name()
                ));
                return Err(MediaError::Encoder(format!(
                    "FFmpeg encoder {} failed on initial frame: {err}",
                    candidate.ffmpeg_name()
                )));
            }
            if candidate.hardware_accelerated() {
                std::thread::sleep(Duration::from_millis(120));
                if let Err(err) = proc.check_startup_alive() {
                    proc.abort();
                    let _ = std::fs::remove_file(&work_video);
                    log_desktop(&format!(
                        "hardware encoder {} failed during startup ({err}); falling back",
                        candidate.ffmpeg_name()
                    ));
                    return Err(err);
                }
            }
            Ok(proc)
        }) {
            Ok(selected) => selected,
            Err(err) => {
                drop(streams);
                cleanup_temps(&[&work_video, &mic_path, &sys_path]);
                return Err(err);
            }
        };
    let active_encoder_name = selected_encoder.display_name().to_string();
    log_desktop(&format!(
        "active desktop encoder={} (ffmpeg={})",
        active_encoder_name,
        selected_encoder.ffmpeg_name()
    ));

    {
        let mut guard = telemetry
            .lock()
            .map_err(|_| MediaError::Encoder("Recording telemetry lock failed".into()))?;
        guard.staging_video_path = Some(video_path.display().to_string());
        guard.active_encoder = active_encoder_name.clone();
        guard.mouse_follow = config.mouse_follow && is_dual;
    }

    let mobile_width = if is_dual {
        dual_mode_portrait_crop(output_width, output_height, 0.0).width
    } else {
        0
    };
    let mut motion = MotionTracker::new(
        config.mouse_follow && is_dual,
        output_width,
        output_height,
        mobile_width,
    );
    let cursor_mapper =
        CursorMapper::new(monitor_x_raw, scale_factor, logical_width, config.crop_rect);

    let _ = ready_tx.send(Ok(()));

    let frame_interval = Duration::from_secs_f64(1.0 / f64::from(fps));
    let mut latest_frame = Some(first_frame);
    let mut next_due = frame_interval;
    let mut frames_written: u64 = 1;
    let mut dropped_frames: u64 = 0;
    motion.update(
        0.0,
        cursor_mapper.cursor_u(),
        follow_paused.load(Ordering::Relaxed),
        |offset| on_follow(offset),
    );
    let mut last_telemetry_emit = Instant::now() - Duration::from_secs(1);
    let mut capture_disconnected = false;

    let loop_result: Result<(), MediaError> = loop {
        loop {
            match frames.try_recv() {
                Ok(frame) => {
                    if let Some(image) = RgbaImage::from_raw(frame.width, frame.height, frame.raw) {
                        latest_frame = Some(image);
                    }
                }
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => {
                    capture_disconnected = true;
                    break;
                }
            }
        }

        if stop.load(Ordering::Relaxed) {
            break Ok(());
        }
        if capture_disconnected {
            break Err(MediaError::Encoder(
                "Screen capture stream stopped unexpectedly".into(),
            ));
        }

        let active_elapsed = clock
            .lock()
            .map(|guard| guard.active_elapsed())
            .unwrap_or(Duration::ZERO);
        let is_paused = paused.load(Ordering::Relaxed);

        if !is_paused && active_elapsed >= next_due {
            if let Some(frame) = latest_frame.as_ref() {
                let crop = frame_crop_px(
                    frame.width(),
                    frame.height(),
                    logical_width,
                    logical_height,
                    config.crop_rect,
                );
                let prepared = prepare_frame(frame, crop, output_width, output_height);
                if let Err(err) = encoder.stdin.write_all(prepared.as_raw()) {
                    break Err(MediaError::Encoder(format!(
                        "FFmpeg stopped accepting video frames: {err}"
                    )));
                }
                frames_written += 1;
                next_due += frame_interval;
                if active_elapsed > next_due + frame_interval * 4 {
                    let skip = ((active_elapsed - next_due).as_secs_f64()
                        / frame_interval.as_secs_f64())
                    .floor() as u64;
                    if skip > 0 {
                        dropped_frames = dropped_frames.saturating_add(skip);
                        next_due = active_elapsed;
                    }
                }
                motion.update(
                    active_elapsed.as_secs_f64(),
                    cursor_mapper.cursor_u(),
                    follow_paused.load(Ordering::Relaxed) || is_paused,
                    |offset| on_follow(offset),
                );
            }
        }

        if last_telemetry_emit.elapsed() >= Duration::from_millis(90) {
            last_telemetry_emit = Instant::now();
            let mic = f32::from_bits(mic_level.load(Ordering::Relaxed));
            let system = f32::from_bits(system_level.load(Ordering::Relaxed));
            mic_level.store((mic * 0.86).to_bits(), Ordering::Relaxed);
            system_level.store((system * 0.86).to_bits(), Ordering::Relaxed);
            let elapsed_ms = active_elapsed.as_millis() as u64;
            let phase = if is_paused {
                RecordingPhase::Paused
            } else {
                RecordingPhase::Recording
            };
            let snapshot = {
                let mut guard = match telemetry.lock() {
                    Ok(guard) => guard,
                    Err(_) => {
                        break Err(MediaError::Encoder(
                            "Recording telemetry lock failed".into(),
                        ))
                    }
                };
                guard.phase = phase;
                guard.elapsed_ms = elapsed_ms;
                guard.mic_level = mic;
                guard.system_level = system;
                guard.mic_muted = mic_muted.load(Ordering::Relaxed);
                guard.mouse_follow = config.mouse_follow && is_dual;
                guard.mouse_follow_paused = follow_paused.load(Ordering::Relaxed);
                guard.dropped_frames = dropped_frames;
                guard.active_encoder = active_encoder_name.clone();
                guard.staging_video_path = Some(video_path.display().to_string());
                guard.clone()
            };
            on_telemetry(snapshot);
        }

        std::thread::sleep(Duration::from_millis(if is_paused { 20 } else { 2 }));
    };

    let _ = recorder.stop();
    drop(frames);
    let encoder_result = encoder.finish();
    drop(streams);
    for track in &tracks {
        if let Ok(mut writer) = track.sink.lock() {
            let _ = writer.flush();
        }
    }

    if let Err(err) = loop_result {
        cleanup_temps(&[&work_video, &mic_path, &sys_path]);
        return Err(err);
    }
    encoder_result?;

    if frames_written == 0 {
        cleanup_temps(&[&work_video, &mic_path, &sys_path]);
        return Err(MediaError::Encoder(
            "Recorder captured no video frames".into(),
        ));
    }

    let duration_secs = (frames_written as f64 / f64::from(fps.max(1))).max(0.05);
    let finalize_result = finalize_recording(
        &ffmpeg,
        &work_video,
        &video_path,
        &tracks,
        duration_secs,
        &config,
        separate_audio_path.as_deref(),
    );
    cleanup_temps(&[&work_video, &mic_path, &sys_path]);
    finalize_result?;

    let sidecar = motion_sidecar_path(&video_path);
    let follow_saved = motion.save(&sidecar);
    let size_bytes = std::fs::metadata(&video_path)
        .map(|meta| meta.len())
        .unwrap_or(0);
    if size_bytes == 0 {
        return Err(MediaError::Encoder("Recording output is empty".into()));
    }

    let separate_audio = separate_audio_path.filter(|path| path.is_file());
    Ok(CompletedRecording {
        video_path: video_path.display().to_string(),
        separate_audio_path: separate_audio.map(|path| path.display().to_string()),
        duration_ms: (duration_secs * 1000.0).round() as u64,
        width: output_width,
        height: output_height,
        fps,
        size_bytes,
        active_encoder: active_encoder_name,
        is_dual_mode: is_dual,
        follow_mouse: follow_saved,
    })
}

fn create_video_recorder(
    monitor: &xcap::Monitor,
    config: &RecordingConfig,
) -> Result<(xcap::VideoRecorder, xcap::FrameReceiver), MediaError> {
    #[cfg(target_os = "windows")]
    {
        let options = xcap::VideoRecorderOptions::default()
            .fps(config.fps.max(1))
            .captures_cursor(config.show_cursor)
            .excludes_own_windows(true)
            .channel_capacity(1);
        monitor
            .video_recorder_with_options(options)
            .map_err(|err| MediaError::Encoder(format!("Could not create screen recorder: {err}")))
    }
    #[cfg(target_os = "linux")]
    {
        let _ = config;
        monitor
            .video_recorder()
            .map_err(|err| MediaError::Encoder(format!("Could not create screen recorder: {err}")))
    }
}

fn wait_for_first_frame(
    frames: &xcap::FrameReceiver,
    timeout: Duration,
) -> Result<RgbaImage, MediaError> {
    let deadline = Instant::now() + timeout;
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(MediaError::Encoder(
                "Timed out waiting for the first screen frame".into(),
            ));
        }
        match frames.recv_timeout(remaining.min(Duration::from_millis(250))) {
            Ok(frame) => {
                if let Some(image) = RgbaImage::from_raw(frame.width, frame.height, frame.raw) {
                    return Ok(image);
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                return Err(MediaError::Encoder(
                    "Screen capture stopped before the first frame".into(),
                ));
            }
        }
    }
}

fn frame_crop_px(
    frame_width: u32,
    frame_height: u32,
    logical_width: f64,
    logical_height: f64,
    crop: Option<Rect>,
) -> (u32, u32, u32, u32) {
    let Some(rect) = crop else {
        return (0, 0, frame_width.max(2), frame_height.max(2));
    };
    let scale_x = f64::from(frame_width) / logical_width.max(1.0);
    let scale_y = f64::from(frame_height) / logical_height.max(1.0);
    let x = (f64::from(rect.x) * scale_x)
        .round()
        .clamp(0.0, f64::from(frame_width.saturating_sub(1))) as u32;
    let y = (f64::from(rect.y) * scale_y)
        .round()
        .clamp(0.0, f64::from(frame_height.saturating_sub(1))) as u32;
    let width = (f64::from(rect.width) * scale_x)
        .round()
        .clamp(2.0, f64::from(frame_width.saturating_sub(x).max(2))) as u32;
    let height = (f64::from(rect.height) * scale_y)
        .round()
        .clamp(2.0, f64::from(frame_height.saturating_sub(y).max(2))) as u32;
    (
        x,
        y,
        width.min(frame_width.saturating_sub(x)).max(1),
        height.min(frame_height.saturating_sub(y)).max(1),
    )
}

fn prepare_frame(
    frame: &RgbaImage,
    crop: (u32, u32, u32, u32),
    output_width: u32,
    output_height: u32,
) -> RgbaImage {
    let (x, y, width, height) = crop;
    let cropped = crop_imm(frame, x, y, width.max(1), height.max(1)).to_image();
    if cropped.width() == output_width && cropped.height() == output_height {
        cropped
    } else {
        resize(&cropped, output_width, output_height, FilterType::Triangle)
    }
}

#[allow(clippy::too_many_arguments)]
fn finalize_recording(
    ffmpeg: &Path,
    work_video: &Path,
    final_video: &Path,
    tracks: &[AudioTrack],
    duration_secs: f64,
    config: &RecordingConfig,
    separate_audio_path: Option<&Path>,
) -> Result<(), MediaError> {
    let live_tracks: Vec<&AudioTrack> = tracks
        .iter()
        .filter(|track| {
            std::fs::metadata(&track.path)
                .map(|meta| meta.len() > 0)
                .unwrap_or(false)
        })
        .collect();
    if live_tracks.is_empty() {
        if final_video.exists() {
            let _ = std::fs::remove_file(final_video);
        }
        std::fs::rename(work_video, final_video).map_err(|err| {
            MediaError::Encoder(format!("Could not publish recorded video: {err}"))
        })?;
        return Ok(());
    }

    let mut args: Vec<String> = vec![
        "-y".into(),
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-i".into(),
        work_video.display().to_string(),
    ];
    let mut filter_parts: Vec<String> = Vec::new();
    let mut labels: Vec<String> = Vec::new();
    for (index, track) in live_tracks.iter().enumerate() {
        let input_index = index + 1;
        args.extend([
            "-f".into(),
            "f32le".into(),
            "-ar".into(),
            track.sample_rate.to_string(),
            "-ac".into(),
            track.channels.to_string(),
            "-i".into(),
            track.path.display().to_string(),
        ]);
        let label = format!("a{index}");
        let mut chain = format!(
            "[{input_index}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo"
        );
        if track.is_mic {
            let gain = config.mic_gain.clamp(0.0, 2.5);
            if (gain - 1.0).abs() > 0.001 {
                chain.push_str(&format!(",volume={gain:.3}"));
            }
            if config.voice_limiter {
                chain.push_str(",alimiter=limit=0.98");
            }
        }
        chain.push_str(&format!("[{label}]"));
        filter_parts.push(chain);
        labels.push(format!("[{label}]"));
    }
    if labels.len() == 1 {
        filter_parts.push(format!("{}apad[aout]", labels[0]));
    } else {
        filter_parts.push(format!(
            "{}amix=inputs={}:duration=longest:normalize=0,apad[aout]",
            labels.concat(),
            labels.len()
        ));
    }
    args.extend([
        "-filter_complex".into(),
        filter_parts.join(";"),
        "-map".into(),
        "0:v:0".into(),
        "-map".into(),
        "[aout]".into(),
        "-c:v".into(),
        "copy".into(),
        "-c:a".into(),
        "aac".into(),
        "-b:a".into(),
        "192k".into(),
        "-t".into(),
        format!("{duration_secs:.3}"),
        "-movflags".into(),
        "+faststart".into(),
        final_video.display().to_string(),
    ]);
    crate::desktop::ffmpeg::run_ffmpeg_checked(ffmpeg, &args, "Could not mux recorded audio")?;

    if let Some(separate_path) = separate_audio_path {
        let sep_track = live_tracks
            .iter()
            .copied()
            .find(|track| track.is_mic)
            .or_else(|| live_tracks.first().copied())
            .ok_or_else(|| {
                MediaError::Encoder("No audio track available for separate export".into())
            })?;
        if separate_path.exists() {
            let _ = std::fs::remove_file(separate_path);
        }
        let mut filter =
            "aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo".to_string();
        if sep_track.is_mic {
            let gain = config.mic_gain.clamp(0.0, 2.5);
            if (gain - 1.0).abs() > 0.001 {
                filter.push_str(&format!(",volume={gain:.3}"));
            }
            if config.voice_limiter {
                filter.push_str(",alimiter=limit=0.98");
            }
        }
        let is_wav = matches!(config.separate_audio_format, SeparateAudioFormat::Wav);
        let codec = if is_wav { "pcm_s16le" } else { "aac" };
        let mut sep_args: Vec<String> = vec![
            "-y".into(),
            "-hide_banner".into(),
            "-loglevel".into(),
            "error".into(),
            "-f".into(),
            "f32le".into(),
            "-ar".into(),
            sep_track.sample_rate.to_string(),
            "-ac".into(),
            sep_track.channels.to_string(),
            "-i".into(),
            sep_track.path.display().to_string(),
            "-af".into(),
            filter,
            "-vn".into(),
            "-c:a".into(),
            codec.into(),
        ];
        if !is_wav {
            sep_args.extend(["-b:a".into(), "192k".into()]);
        }
        sep_args.extend([
            "-t".into(),
            format!("{duration_secs:.3}"),
            separate_path.display().to_string(),
        ]);
        crate::desktop::ffmpeg::run_ffmpeg_checked(
            ffmpeg,
            &sep_args,
            "Could not create separate audio file",
        )?;
    }

    Ok(())
}

fn cleanup_temps(paths: &[&Path]) {
    for path in paths {
        let _ = std::fs::remove_file(path);
    }
}

fn log_desktop(message: &str) {
    let log_path = dirs::cache_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("LazyScreenRecorder")
        .join("recorder_last.log");
    if let Some(parent) = log_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
    {
        let _ = writeln!(file, "[desktop] {message}");
    }
}
