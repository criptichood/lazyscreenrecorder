use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Output, Stdio};
use std::sync::{Arc, Mutex};

use lsr_core::settings::EncoderPreference;

use crate::{
    desktop_capabilities_from_probed, parse_ffmpeg_h264_encoders, select_ffmpeg_encoder_candidates,
    DesktopTarget, EncoderCapability, FfmpegH264Encoder, MediaError,
};

pub(crate) fn current_desktop_target() -> DesktopTarget {
    if cfg!(target_os = "windows") {
        DesktopTarget::Windows
    } else {
        DesktopTarget::Linux
    }
}

pub(crate) fn find_vaapi_render_device() -> Option<String> {
    #[cfg(target_os = "linux")]
    {
        if let Some(explicit) = std::env::var_os("LSR_VAAPI_DEVICE") {
            let path = PathBuf::from(explicit);
            if path.exists() {
                return Some(path.display().to_string());
            }
        }
        let default_node = Path::new("/dev/dri/renderD128");
        if default_node.exists() {
            return Some(default_node.display().to_string());
        }
        if let Ok(entries) = std::fs::read_dir("/dev/dri") {
            let mut nodes: Vec<PathBuf> = entries
                .filter_map(|entry| entry.ok().map(|e| e.path()))
                .filter(|path| {
                    path.file_name()
                        .and_then(|name| name.to_str())
                        .map(|name| name.starts_with("renderD"))
                        .unwrap_or(false)
                })
                .collect();
            nodes.sort();
            if let Some(first) = nodes.into_iter().next() {
                return Some(first.display().to_string());
            }
        }
        None
    }
    #[cfg(not(target_os = "linux"))]
    {
        None
    }
}

pub(crate) fn probe_ffmpeg_h264_encoders(ffmpeg: &Path) -> Vec<FfmpegH264Encoder> {
    let output = match Command::new(ffmpeg)
        .args(["-hide_banner", "-encoders"])
        .output()
    {
        Ok(output) if output.status.success() => output,
        _ => return Vec::new(),
    };
    let stdout = String::from_utf8_lossy(&output.stdout);
    let mut encoders = parse_ffmpeg_h264_encoders(&stdout);
    if current_desktop_target() == DesktopTarget::Linux && find_vaapi_render_device().is_none() {
        encoders.retain(|enc| *enc != FfmpegH264Encoder::Vaapi);
    }
    encoders
}

pub(crate) fn probe_encoder_capabilities() -> Vec<EncoderCapability> {
    let platform = current_desktop_target();
    match find_ffmpeg() {
        Ok(ffmpeg) => {
            let probed = probe_ffmpeg_h264_encoders(&ffmpeg);
            desktop_capabilities_from_probed(&probed, platform, true)
        }
        Err(_) => desktop_capabilities_from_probed(&[], platform, false),
    }
}

pub(crate) fn select_desktop_encoders(
    ffmpeg: &Path,
    pref: EncoderPreference,
) -> Vec<FfmpegH264Encoder> {
    if matches!(pref, EncoderPreference::SoftwareOnly) {
        return vec![FfmpegH264Encoder::Libx264];
    }
    let probed = probe_ffmpeg_h264_encoders(ffmpeg);
    select_ffmpeg_encoder_candidates(&probed, pref, current_desktop_target())
}

pub(crate) fn find_ffmpeg() -> Result<PathBuf, MediaError> {
    if let Some(explicit) = std::env::var_os("LSR_FFMPEG") {
        let path = PathBuf::from(explicit);
        if path.is_file() {
            return Ok(path);
        }
        return Err(MediaError::Encoder(format!(
            "LSR_FFMPEG points to a missing file: {}",
            path.display()
        )));
    }

    let names: &[&str] = if cfg!(target_os = "windows") {
        &["lsr-ffmpeg.exe", "ffmpeg.exe", "ffmpeg"]
    } else {
        &["lsr-ffmpeg", "ffmpeg"]
    };

    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            for name in names {
                let candidate = dir.join(name);
                if candidate.is_file() {
                    return Ok(candidate);
                }
            }
        }
    }

    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            for name in names {
                let candidate = dir.join(name);
                if candidate.is_file() {
                    return Ok(candidate);
                }
            }
        }
    }

    Err(MediaError::Encoder(
        "FFmpeg is required for Windows/Linux recording, export, and thumbnails. Reinstall LazyScreenRecorder, install ffmpeg and add it to PATH, or set LSR_FFMPEG to the executable path.".into(),
    ))
}

pub(crate) fn run_ffmpeg(ffmpeg: &Path, args: &[String]) -> Result<Output, MediaError> {
    let output = Command::new(ffmpeg)
        .args(args)
        .output()
        .map_err(|err| MediaError::Encoder(format!("Failed to launch FFmpeg: {err}")))?;
    if !output.status.success() {
        let detail = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let message = if detail.is_empty() {
            format!("FFmpeg exited with status {}", output.status)
        } else {
            detail
        };
        return Err(MediaError::Encoder(message));
    }
    Ok(output)
}

pub(crate) fn run_ffmpeg_checked(
    ffmpeg: &Path,
    args: &[String],
    context: &str,
) -> Result<Output, MediaError> {
    run_ffmpeg(ffmpeg, args).map_err(|err| match err {
        MediaError::Encoder(detail) => MediaError::Encoder(format!("{context}: {detail}")),
        other => other,
    })
}

pub(crate) struct VideoEncoderProcess {
    pub child: Child,
    pub stdin: ChildStdin,
    stderr_tail: Arc<Mutex<VecDeque<String>>>,
}

impl VideoEncoderProcess {
    pub fn spawn(ffmpeg: &Path, args: &[String]) -> Result<Self, MediaError> {
        let mut child = Command::new(ffmpeg)
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|err| MediaError::Encoder(format!("Failed to start FFmpeg encoder: {err}")))?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| MediaError::Encoder("FFmpeg encoder stdin is unavailable".into()))?;
        let stderr_tail = Arc::new(Mutex::new(VecDeque::new()));
        if let Some(stderr) = child.stderr.take() {
            let tail = Arc::clone(&stderr_tail);
            std::thread::spawn(move || {
                use std::io::{BufRead, BufReader};
                let reader = BufReader::new(stderr);
                for line in reader.lines().map_while(Result::ok) {
                    if let Ok(mut guard) = tail.lock() {
                        if guard.len() >= 24 {
                            guard.pop_front();
                        }
                        guard.push_back(line);
                    }
                }
            });
        }
        Ok(Self {
            child,
            stdin,
            stderr_tail,
        })
    }

    pub fn check_startup_alive(&mut self) -> Result<(), MediaError> {
        match self.child.try_wait() {
            Ok(None) => Ok(()),
            Ok(Some(status)) => {
                let detail = self
                    .stderr_tail
                    .lock()
                    .ok()
                    .map(|tail| tail.iter().cloned().collect::<Vec<_>>().join("\n"))
                    .unwrap_or_default();
                Err(MediaError::Encoder(if detail.is_empty() {
                    format!("FFmpeg encoder exited early with status {status}")
                } else {
                    format!("FFmpeg encoder failed to initialize: {detail}")
                }))
            }
            Err(err) => Err(MediaError::Encoder(format!(
                "FFmpeg encoder status check failed: {err}"
            ))),
        }
    }

    pub fn abort(mut self) {
        drop(self.stdin);
        let _ = self.child.kill();
        let _ = self.child.wait();
    }

    pub fn finish(self) -> Result<(), MediaError> {
        drop(self.stdin);
        let output = self
            .child
            .wait_with_output()
            .map_err(|err| MediaError::Encoder(format!("FFmpeg encoder wait failed: {err}")))?;
        if output.status.success() {
            return Ok(());
        }
        let mut detail = String::new();
        if let Ok(tail) = self.stderr_tail.lock() {
            detail = tail.iter().cloned().collect::<Vec<_>>().join("\n");
        }
        if detail.is_empty() {
            detail = String::from_utf8_lossy(&output.stderr).trim().to_string();
        }
        Err(MediaError::Encoder(if detail.is_empty() {
            format!("FFmpeg encoder exited with status {}", output.status)
        } else {
            format!("FFmpeg encoder failed: {detail}")
        }))
    }
}

pub fn generate_video_thumbnail_png(video_path: &Path) -> Result<Vec<u8>, MediaError> {
    let ffmpeg = find_ffmpeg()?;
    for seek in ["0.5", "0"] {
        let args = vec![
            "-hide_banner".into(),
            "-loglevel".into(),
            "error".into(),
            "-ss".into(),
            seek.into(),
            "-i".into(),
            video_path.display().to_string(),
            "-frames:v".into(),
            "1".into(),
            "-vf".into(),
            "scale=480:-2".into(),
            "-f".into(),
            "image2pipe".into(),
            "-vcodec".into(),
            "png".into(),
            "pipe:1".into(),
        ];
        let output = Command::new(&ffmpeg).args(&args).output().map_err(|err| {
            MediaError::Encoder(format!("Could not generate video thumbnail: {err}"))
        })?;
        if output.status.success() && !output.stdout.is_empty() {
            return Ok(output.stdout);
        }
    }
    Err(MediaError::Encoder(
        "FFmpeg could not produce a thumbnail for this video".into(),
    ))
}
