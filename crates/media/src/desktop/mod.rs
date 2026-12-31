mod audio;
mod export;
mod ffmpeg;
mod motion;
mod recording;

pub use audio::{list_audio_inputs, ActiveMicMonitor};
pub use export::export_dual_outputs;
pub use ffmpeg::generate_video_thumbnail_png;
pub(crate) use ffmpeg::probe_encoder_capabilities;
pub use recording::ActiveDesktopRecording;
