use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum SettingsError {
    #[error("failed to resolve config directory")]
    NoConfigDir,
    #[error("i/o error: {0}")]
    Io(#[from] std::io::Error),
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EncoderPreference {
    Auto,
    PreferHardware,
    SoftwareOnly,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SeparateAudioFormat {
    M4a,
    Wav,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExportScale {
    Native2x,
    Standard1x,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ImageExportFormat {
    Png,
    Webp,
    Jpg,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ThemePreference {
    System,
    Dark,
    Light,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AccentColor {
    Rose,
    Violet,
    Blue,
    Cyan,
    Emerald,
    Amber,
    Orange,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct AppSettings {
    pub schema_version: u32,
    pub snip_hotkey: String,
    pub record_hotkey: String,
    pub quick_menu_hotkey: String,
    pub default_save_dir: Option<String>,
    pub filename_prefix: String,
    pub auto_copy_after_snip: bool,
    pub export_scale: ExportScale,
    pub export_format: ImageExportFormat,
    pub export_quality: u8,
    pub countdown_seconds: u8,
    pub show_cursor: bool,
    pub highlight_clicks: bool,
    pub hide_main_window_on_record: bool,
    pub selected_display_id: Option<u32>,
    pub selected_mic_device_id: Option<String>,
    pub save_separate_audio: bool,
    pub separate_audio_format: SeparateAudioFormat,
    pub encoder_preference: EncoderPreference,
    pub theme: ThemePreference,
    pub accent: AccentColor,
}

impl Default for AppSettings {
    fn default() -> Self {
        #[cfg(target_os = "macos")]
        let (default_snip, default_record, default_menu) = (
            "Cmd+Option+S".to_string(),
            "Cmd+Option+R".to_string(),
            "Cmd+Option+M".to_string(),
        );
        #[cfg(not(target_os = "macos"))]
        let (default_snip, default_record, default_menu) = (
            "Ctrl+Shift+S".to_string(),
            "Ctrl+Shift+R".to_string(),
            "Ctrl+Shift+M".to_string(),
        );

        Self {
            schema_version: 1,
            snip_hotkey: default_snip,
            record_hotkey: default_record,
            quick_menu_hotkey: default_menu,
            default_save_dir: None,
            filename_prefix: "Snip".to_string(),
            auto_copy_after_snip: false,
            export_scale: ExportScale::Native2x,
            export_format: ImageExportFormat::Png,
            export_quality: 85,
            countdown_seconds: 3,
            show_cursor: true,
            highlight_clicks: false,
            hide_main_window_on_record: true,
            selected_display_id: None,
            selected_mic_device_id: None,
            save_separate_audio: false,
            separate_audio_format: SeparateAudioFormat::M4a,
            encoder_preference: EncoderPreference::Auto,
            theme: ThemePreference::Dark,
            accent: AccentColor::Rose,
        }
    }
}

pub fn default_settings_path() -> Result<PathBuf, SettingsError> {
    let base = dirs::config_dir().ok_or(SettingsError::NoConfigDir)?;
    Ok(base.join("LazyScreenRecorder").join("settings.json"))
}

pub fn load_settings_from(path: &Path) -> Result<AppSettings, SettingsError> {
    if !path.exists() {
        return Ok(AppSettings::default());
    }
    let raw = fs::read_to_string(path)?;
    let parsed: AppSettings = serde_json::from_str(&raw)?;
    Ok(parsed)
}

pub fn save_settings_to(path: &Path, settings: &AppSettings) -> Result<(), SettingsError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let raw = serde_json::to_string_pretty(settings)?;
    fs::write(path, raw)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_roundtrip() {
        let dir = std::env::temp_dir().join("lsr_settings_test");
        let path = dir.join("settings.json");
        let _ = fs::remove_file(&path);

        let mut s = AppSettings::default();
        s.save_separate_audio = true;
        s.selected_mic_device_id = Some("BuiltInMicrophoneDevice".into());
        s.theme = ThemePreference::Light;
        s.accent = AccentColor::Violet;
        save_settings_to(&path, &s).unwrap();

        let loaded = load_settings_from(&path).unwrap();
        assert_eq!(loaded, s);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn older_settings_without_new_hotkeys_use_defaults() {
        let dir = std::env::temp_dir().join("lsr_settings_compat_test");
        let path = dir.join("settings.json");
        let _ = fs::remove_file(&path);
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            &path,
            r#"{"schema_version":1,"snip_hotkey":"Cmd+Option+S"}"#,
        )
        .unwrap();

        let loaded = load_settings_from(&path).unwrap();
        let defaults = AppSettings::default();
        assert_eq!(loaded.snip_hotkey, "Cmd+Option+S");
        assert_eq!(loaded.record_hotkey, defaults.record_hotkey);
        assert_eq!(loaded.quick_menu_hotkey, defaults.quick_menu_hotkey);
        assert_eq!(loaded.theme, ThemePreference::Dark);
        assert_eq!(loaded.accent, AccentColor::Rose);
        let _ = fs::remove_dir_all(&dir);
    }
}
