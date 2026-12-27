use std::path::PathBuf;

use clap::{Parser, Subcommand};
use lsr_capture::{default_backend, synthetic::SyntheticBackend, CaptureBackend};
use lsr_core::{presets::presets_for_source, APP_NAME, APP_VERSION};
use lsr_media::probe_baseline_encoders;
use serde::Serialize;

#[derive(Parser)]
#[command(name = "lazyscreenrecorder-cli", version = APP_VERSION, about = "Headless CLI harness for LazyScreenRecorder")]
struct Cli {
    /// Use the deterministic synthetic backend (no OS permissions required).
    #[arg(long, global = true)]
    synthetic: bool,

    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    /// Print OS permissions, attached displays, presets, and baseline encoders as JSON.
    Probe,
    /// Capture a display to a PNG file.
    Snip {
        /// Display ID to capture (defaults to primary display).
        #[arg(long)]
        display: Option<u32>,
        /// Output PNG path.
        #[arg(short, long)]
        output: PathBuf,
        /// Downscale Retina 2x capture to 1x logical size.
        #[arg(long)]
        scale_1x: bool,
    },
    /// Capture a single window to a PNG file using its window ID.
    #[command(name = "capture-window")]
    CaptureWindow {
        /// Window ID to capture (from list_windows).
        #[arg(long)]
        window_id: u32,
        /// Output PNG path.
        #[arg(short, long)]
        output: PathBuf,
        /// Downscale Retina 2x capture to 1x logical size.
        #[arg(long)]
        scale_1x: bool,
    },
}

#[derive(Serialize)]
struct ProbeReport {
    app: &'static str,
    version: &'static str,
    backend: &'static str,
    permissions: lsr_capture::PermissionStatus,
    displays: Vec<lsr_core::geometry::DisplayInfo>,
    encoders: Vec<lsr_media::EncoderCapability>,
}

fn main() {
    let cli = Cli::parse();
    let backend: Box<dyn CaptureBackend> = if cli.synthetic {
        Box::new(SyntheticBackend::default())
    } else {
        default_backend()
    };

    match cli.command {
        Commands::Probe => {
            let permissions = backend.permissions();
            let displays = backend.list_displays().unwrap_or_default();
            let encoders = probe_baseline_encoders();
            let report = ProbeReport {
                app: APP_NAME,
                version: APP_VERSION,
                backend: backend.backend_name(),
                permissions,
                displays,
                encoders,
            };
            println!("{}", serde_json::to_string_pretty(&report).unwrap());
        }
        Commands::Snip {
            display,
            output,
            scale_1x,
        } => {
            let displays = backend.list_displays().expect("failed to list displays");
            let target = if let Some(id) = display {
                id
            } else {
                displays
                    .iter()
                    .find(|d| d.is_primary)
                    .or_else(|| displays.first())
                    .expect("no displays found")
                    .id
            };

            let mut frame = backend
                .capture_display(target)
                .expect("failed to capture display");
            if scale_1x {
                frame = frame.downscale_to_1x();
            }

            let png = frame.to_png_bytes().expect("failed to encode PNG");
            std::fs::write(&output, &png).expect("failed to write PNG");

            let presets = presets_for_source(frame.width, frame.height);
            let out_json = serde_json::json!({
                "output": output.display().to_string(),
                "display_id": frame.display_id,
                "width": frame.width,
                "height": frame.height,
                "scale_factor": frame.scale_factor,
                "bytes": png.len(),
                "selectable_presets": presets.iter().filter(|p| p.selectable).map(|p| &p.label).collect::<Vec<_>>(),
            });
            println!("{}", serde_json::to_string_pretty(&out_json).unwrap());
        }
        Commands::CaptureWindow {
            window_id,
            output,
            scale_1x,
        } => {
            let mut frame = backend
                .capture_window(window_id)
                .expect("failed to capture window");
            if scale_1x {
                frame = frame.downscale_to_1x();
            }

            let png = frame.to_png_bytes().expect("failed to encode PNG");
            std::fs::write(&output, &png).expect("failed to write PNG");

            let out_json = serde_json::json!({
                "output": output.display().to_string(),
                "window_id": window_id,
                "display_id": frame.display_id,
                "width": frame.width,
                "height": frame.height,
                "scale_factor": frame.scale_factor,
                "bytes": png.len(),
            });
            println!("{}", serde_json::to_string_pretty(&out_json).unwrap());
        }
    }
}
