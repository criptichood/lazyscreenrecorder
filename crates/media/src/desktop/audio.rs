use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{Data, Device, DeviceType, Host, SampleFormat, Stream};

use crate::{AudioInputDevice, MediaError, MicMonitorSample};

pub(crate) struct RecorderAudioControl {
    pub paused: Arc<AtomicBool>,
    pub mic_muted: Arc<AtomicBool>,
    pub mic_level: Arc<AtomicU32>,
    pub system_level: Arc<AtomicU32>,
    pub gain: f64,
    pub limiter: bool,
}

pub(crate) struct OpenAudioTrack {
    pub stream: Stream,
    pub sample_rate: u32,
    pub channels: u16,
    pub sink: Arc<Mutex<BufWriter<File>>>,
}

pub fn list_audio_inputs() -> Result<Vec<AudioInputDevice>, MediaError> {
    let host = cpal::default_host();
    let default_id = host
        .default_input_device()
        .and_then(|device| device.id().ok())
        .map(|id| id.to_string());
    let devices = match host.devices() {
        Ok(devices) => devices,
        Err(_) => return Ok(Vec::new()),
    };
    let mut result = Vec::new();
    for device in devices {
        if !device.supports_input() {
            continue;
        }
        let Ok(id) = device.id().map(|id| id.to_string()) else {
            continue;
        };
        let lower_id = id.to_lowercase();
        if lower_id.ends_with("default_input") || lower_id.ends_with("sink_default") {
            continue;
        }
        let description = device.description().ok();
        let name = description
            .as_ref()
            .map(|d| d.name().to_string())
            .unwrap_or_else(|| device.to_string());
        if name.to_lowercase().contains("monitor") || lower_id.contains("monitor") {
            continue;
        }
        if let Some(desc) = description.as_ref() {
            if matches!(
                desc.device_type(),
                DeviceType::Speaker | DeviceType::Headphones
            ) {
                continue;
            }
        }
        result.push(AudioInputDevice {
            is_default: default_id.as_deref() == Some(id.as_str()),
            id,
            name,
            manufacturer: description
                .as_ref()
                .and_then(|d| d.manufacturer())
                .unwrap_or("")
                .to_string(),
        });
    }
    result.sort_by(|a, b| {
        b.is_default
            .cmp(&a.is_default)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(result)
}

pub(crate) fn open_mic_track(
    device_id: Option<&str>,
    path: &Path,
    control: &RecorderAudioControl,
) -> Result<OpenAudioTrack, String> {
    let host = cpal::default_host();
    let device = find_mic_device(&host, device_id)?;
    let sink = create_sink(path)?;
    let paused = Arc::clone(&control.paused);
    let muted = Arc::clone(&control.mic_muted);
    let level = Arc::clone(&control.mic_level);
    let gain = control.gain.clamp(0.0, 2.5) as f32;
    let limiter = control.limiter;
    let sink_cb = Arc::clone(&sink);
    let handler = move |samples: &[f32], _channels: u16| {
        if paused.load(Ordering::Relaxed) {
            return;
        }
        if muted.load(Ordering::Relaxed) {
            level.store(0.0f32.to_bits(), Ordering::Relaxed);
            write_zero_bytes(&sink_cb, samples.len() * 4);
            return;
        }
        let mut processed = Vec::with_capacity(samples.len());
        let mut sum = 0.0f64;
        for &sample in samples {
            let mut value = sample * gain;
            if limiter {
                value = value.clamp(-0.98, 0.98);
            }
            sum += f64::from(value) * f64::from(value);
            processed.push(value);
        }
        if !processed.is_empty() {
            let rms = (sum / processed.len() as f64).sqrt();
            let normalized = ((rms * 4.0) as f32).clamp(0.0, 1.0);
            level.store(normalized.to_bits(), Ordering::Relaxed);
        }
        write_f32_samples(&sink_cb, &processed);
    };
    let (stream, sample_rate, channels) = open_raw_input(&device, false, handler)?;
    stream.play().map_err(|err| format!("Could not start microphone stream: {err}"))?;
    Ok(OpenAudioTrack {
        stream,
        sample_rate,
        channels,
        sink,
    })
}

pub(crate) fn open_system_track(
    path: &Path,
    control: &RecorderAudioControl,
) -> Result<OpenAudioTrack, String> {
    let host = cpal::default_host();
    let sink = create_sink(path)?;
    let paused = Arc::clone(&control.paused);
    let level = Arc::clone(&control.system_level);
    let sink_cb = Arc::clone(&sink);
    let handler = Arc::new(Mutex::new(move |samples: &[f32], _channels: u16| {
        if paused.load(Ordering::Relaxed) {
            return;
        }
        let mut sum = 0.0f64;
        for &sample in samples {
            sum += f64::from(sample) * f64::from(sample);
        }
        if !samples.is_empty() {
            let rms = (sum / samples.len() as f64).sqrt();
            let normalized = ((rms * 4.0) as f32).clamp(0.0, 1.0);
            level.store(normalized.to_bits(), Ordering::Relaxed);
        }
        write_f32_samples(&sink_cb, samples);
    }));

    let mut first_error: Option<String> = None;
    if let Some(output) = host.default_output_device() {
        match open_raw_input_shared(&output, true, Arc::clone(&handler)) {
            Ok((stream, sample_rate, channels)) => {
                stream
                    .play()
                    .map_err(|err| format!("Could not start system audio stream: {err}"))?;
                return Ok(OpenAudioTrack {
                    stream,
                    sample_rate,
                    channels,
                    sink,
                });
            }
            Err(err) => first_error = Some(err),
        }
    }

    if let Ok(devices) = host.devices() {
        for device in devices {
            if !device.supports_input() {
                continue;
            }
            let id = device.id().map(|id| id.to_string()).unwrap_or_default();
            let name = device
                .description()
                .map(|d| d.name().to_string())
                .unwrap_or_else(|_| device.to_string());
            let lower_name = name.to_lowercase();
            let lower_id = id.to_lowercase();
            if !(lower_name.contains("monitor")
                || lower_id.contains("monitor")
                || lower_id.ends_with(".monitor"))
            {
                continue;
            }
            if let Ok((stream, sample_rate, channels)) =
                open_raw_input_shared(&device, false, Arc::clone(&handler))
            {
                stream
                    .play()
                    .map_err(|err| format!("Could not start monitor audio stream: {err}"))?;
                return Ok(OpenAudioTrack {
                    stream,
                    sample_rate,
                    channels,
                    sink,
                });
            }
        }
    }

    Err(match first_error {
        Some(err) => format!("Could not open system audio loopback: {err}"),
        None => "No system audio output or monitor source is available.".to_string(),
    })
}

pub struct ActiveMicMonitor {
    tx: Sender<MicCommand>,
    join: Option<JoinHandle<()>>,
    gain_bits: Arc<AtomicU32>,
}

enum MicCommand {
    Stop,
}

impl ActiveMicMonitor {
    pub fn start<F>(
        device_id: Option<&str>,
        gain: f64,
        on_sample: F,
    ) -> Result<Self, MediaError>
    where
        F: Fn(MicMonitorSample) + Send + 'static,
    {
        let (ready_tx, ready_rx) = mpsc::sync_channel::<Result<(), String>>(1);
        let (tx, rx) = mpsc::channel::<MicCommand>();
        let gain_bits = Arc::new(AtomicU32::new((gain.clamp(0.0, 2.5) as f32).to_bits()));
        let gain_cb = Arc::clone(&gain_bits);
        let device_id = device_id.map(ToString::to_string);

        let join = thread::Builder::new()
            .name("lsr-mic-monitor".into())
            .spawn(move || {
                let host = cpal::default_host();
                let device = match find_mic_device(&host, device_id.as_deref()) {
                    Ok(device) => device,
                    Err(err) => {
                        let _ = ready_tx.send(Err(err));
                        return;
                    }
                };
                let mut last_emit = Instant::now() - Duration::from_secs(1);
                let mut smoothed = 0.0f32;
                let handler = move |samples: &[f32], _channels: u16| {
                    if samples.is_empty() {
                        return;
                    }
                    let mut sum = 0.0f64;
                    let gain = f32::from_bits(gain_cb.load(Ordering::Relaxed));
                    for &sample in samples {
                        let value = sample * gain;
                        sum += f64::from(value) * f64::from(value);
                    }
                    let rms = (sum / samples.len() as f64).sqrt();
                    let normalized = ((rms * 4.0) as f32).clamp(0.0, 1.0);
                    smoothed = if normalized > smoothed {
                        smoothed * 0.35 + normalized * 0.65
                    } else {
                        smoothed * 0.8 + normalized * 0.2
                    };
                    if last_emit.elapsed() >= Duration::from_millis(45) {
                        last_emit = Instant::now();
                        let db = (20.0 * (smoothed.max(1e-5)).log10()).clamp(-60.0, 0.0);
                        on_sample(MicMonitorSample {
                            level: smoothed,
                            db,
                        });
                    }
                };
                let stream = match open_raw_input(&device, false, handler) {
                    Ok((stream, _, _)) => stream,
                    Err(err) => {
                        let _ = ready_tx.send(Err(err));
                        return;
                    }
                };
                if let Err(err) = stream.play() {
                    let _ = ready_tx.send(Err(format!("Could not start microphone monitor: {err}")));
                    return;
                }
                let _ = ready_tx.send(Ok(()));
                loop {
                    match rx.recv_timeout(Duration::from_millis(250)) {
                        Ok(MicCommand::Stop) | Err(mpsc::RecvTimeoutError::Disconnected) => break,
                        Err(mpsc::RecvTimeoutError::Timeout) => continue,
                    }
                }
                drop(stream);
            })
            .map_err(|err| MediaError::Encoder(format!("Could not start microphone monitor thread: {err}")))?;

        match ready_rx.recv_timeout(Duration::from_secs(6)) {
            Ok(Ok(())) => Ok(Self {
                tx,
                join: Some(join),
                gain_bits,
            }),
            Ok(Err(err)) => {
                let _ = join.join();
                Err(MediaError::Encoder(err))
            }
            Err(_) => {
                let _ = tx.send(MicCommand::Stop);
                let _ = join.join();
                Err(MediaError::Encoder(
                    "Microphone monitor did not initialize in time".into(),
                ))
            }
        }
    }

    pub fn set_gain(&mut self, gain: f64) -> Result<(), MediaError> {
        self.gain_bits
            .store((gain.clamp(0.0, 2.5) as f32).to_bits(), Ordering::Relaxed);
        Ok(())
    }

    pub fn stop(mut self) {
        let _ = self.tx.send(MicCommand::Stop);
        if let Some(join) = self.join.take() {
            let _ = join.join();
        }
    }
}

impl Drop for ActiveMicMonitor {
    fn drop(&mut self) {
        let _ = self.tx.send(MicCommand::Stop);
        if let Some(join) = self.join.take() {
            let _ = join.join();
        }
    }
}

fn find_mic_device(host: &Host, device_id: Option<&str>) -> Result<Device, String> {
    if let Some(wanted) = device_id.filter(|id| !id.is_empty()) {
        if let Ok(devices) = host.devices() {
            for device in devices {
                if device.id().ok().map(|id| id.to_string()).as_deref() == Some(wanted)
                    && device.supports_input()
                {
                    return Ok(device);
                }
            }
        }
    }
    host.default_input_device()
        .ok_or_else(|| "No microphone input device is available.".to_string())
}

fn create_sink(path: &Path) -> Result<Arc<Mutex<BufWriter<File>>>, String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|err| format!("Could not create audio workspace: {err}"))?;
    }
    let file = File::create(path).map_err(|err| format!("Could not create audio file: {err}"))?;
    Ok(Arc::new(Mutex::new(BufWriter::with_capacity(64 * 1024, file))))
}

fn open_raw_input<H>(
    device: &Device,
    from_output_config: bool,
    handler: H,
) -> Result<(Stream, u32, u16), String>
where
    H: FnMut(&[f32], u16) + Send + 'static,
{
    let handler = Arc::new(Mutex::new(handler));
    open_raw_input_shared(device, from_output_config, handler)
}

fn open_raw_input_shared<H>(
    device: &Device,
    from_output_config: bool,
    handler: Arc<Mutex<H>>,
) -> Result<(Stream, u32, u16), String>
where
    H: FnMut(&[f32], u16) + Send + 'static,
{
    let supported = if from_output_config {
        device.default_output_config()
    } else {
        device.default_input_config()
    }
    .map_err(|err| format!("Audio device does not expose a usable config: {err}"))?;
    let sample_format = supported.sample_format();
    if !matches!(
        sample_format,
        SampleFormat::F32
            | SampleFormat::F64
            | SampleFormat::I16
            | SampleFormat::I32
            | SampleFormat::U16
            | SampleFormat::U32
            | SampleFormat::I8
            | SampleFormat::U8
    ) {
        return Err(format!("Unsupported audio sample format: {sample_format:?}"));
    }
    let channels = supported.channels();
    let sample_rate = supported.sample_rate();
    let config = supported.config();
    let mut scratch: Vec<f32> = Vec::new();
    let stream = device
        .build_input_stream_raw(
            config,
            sample_format,
            move |data, _info| {
                if convert_data(data, &mut scratch) {
                    if let Ok(mut callback) = handler.lock() {
                        callback(&scratch, channels);
                    }
                }
            },
            |_err| {},
            Some(Duration::from_secs(3)),
        )
        .map_err(|err| format!("Could not open audio stream: {err}"))?;
    Ok((stream, sample_rate, channels))
}

fn convert_data(data: &Data, out: &mut Vec<f32>) -> bool {
    out.clear();
    out.reserve(data.len());
    match data.sample_format() {
        SampleFormat::F32 => {
            let Some(values) = data.as_slice::<f32>() else {
                return false;
            };
            out.extend_from_slice(values);
        }
        SampleFormat::F64 => {
            let Some(values) = data.as_slice::<f64>() else {
                return false;
            };
            out.extend(values.iter().map(|value| *value as f32));
        }
        SampleFormat::I16 => {
            let Some(values) = data.as_slice::<i16>() else {
                return false;
            };
            out.extend(values.iter().map(|value| *value as f32 / 32768.0));
        }
        SampleFormat::U16 => {
            let Some(values) = data.as_slice::<u16>() else {
                return false;
            };
            out.extend(
                values
                    .iter()
                    .map(|value| (*value as f32 - 32768.0) / 32768.0),
            );
        }
        SampleFormat::I32 => {
            let Some(values) = data.as_slice::<i32>() else {
                return false;
            };
            out.extend(
                values
                    .iter()
                    .map(|value| *value as f32 / 2_147_483_648.0),
            );
        }
        SampleFormat::U32 => {
            let Some(values) = data.as_slice::<u32>() else {
                return false;
            };
            out.extend(
                values
                    .iter()
                    .map(|value| (*value as f32 - 2_147_483_648.0) / 2_147_483_648.0),
            );
        }
        SampleFormat::I8 => {
            let Some(values) = data.as_slice::<i8>() else {
                return false;
            };
            out.extend(values.iter().map(|value| *value as f32 / 128.0));
        }
        SampleFormat::U8 => {
            let Some(values) = data.as_slice::<u8>() else {
                return false;
            };
            out.extend(
                values
                    .iter()
                    .map(|value| (*value as f32 - 128.0) / 128.0),
            );
        }
        _ => return false,
    }
    true
}

fn write_f32_samples(sink: &Arc<Mutex<BufWriter<File>>>, samples: &[f32]) {
    let Ok(mut guard) = sink.lock() else {
        return;
    };
    let mut bytes = Vec::with_capacity(samples.len() * 4);
    for sample in samples {
        bytes.extend_from_slice(&sample.to_le_bytes());
    }
    let _ = guard.write_all(&bytes);
}

fn write_zero_bytes(sink: &Arc<Mutex<BufWriter<File>>>, count: usize) {
    let Ok(mut guard) = sink.lock() else {
        return;
    };
    let zeros = vec![0u8; count];
    let _ = guard.write_all(&zeros);
}
