use std::io::{self, Read, Write};

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use thiserror::Error;

pub const IPC_PROTOCOL_VERSION: u32 = 1;
pub const MAX_IPC_MESSAGE_BYTES: usize = 256 * 1024;
pub const MAX_REQUEST_ID_CHARS: usize = 128;
pub const MAX_REGION_DIMENSION: u32 = 16_384;
pub const MAX_SCREENSHOT_ZOOM: f64 = 4.0;
pub const MAX_COUNTDOWN_SECONDS: u8 = 10;
pub const DEFAULT_MAX_RECORDING_DURATION_SECONDS: u32 = 300;
pub const MAX_RECORDING_DURATION_SECONDS: u32 = 1_800;
pub const MAX_MIC_DEVICE_ID_CHARS: usize = 128;

#[derive(Debug, Error)]
pub enum ProtocolError {
    #[error("unsupported protocol version {found}; expected {expected}")]
    UnsupportedVersion { found: u32, expected: u32 },
    #[error("invalid request: {0}")]
    InvalidRequest(String),
    #[error("message size {actual} exceeds limit {limit}")]
    MessageTooLarge { actual: usize, limit: usize },
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("i/o error: {0}")]
    Io(#[from] io::Error),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum McpScope {
    Metadata,
    Screenshot,
    RecordScreen,
    RecordAudio,
    ManageRecordings,
}

impl McpScope {
    pub const ALL: [McpScope; 5] = [
        McpScope::Metadata,
        McpScope::Screenshot,
        McpScope::RecordScreen,
        McpScope::RecordAudio,
        McpScope::ManageRecordings,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            McpScope::Metadata => "metadata",
            McpScope::Screenshot => "screenshot",
            McpScope::RecordScreen => "record_screen",
            McpScope::RecordAudio => "record_audio",
            McpScope::ManageRecordings => "manage_recordings",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct TokenScopes {
    pub metadata: bool,
    pub screenshot: bool,
    pub record_screen: bool,
    pub record_audio: bool,
    pub manage_recordings: bool,
}

impl Default for TokenScopes {
    fn default() -> Self {
        Self {
            metadata: true,
            screenshot: false,
            record_screen: false,
            record_audio: false,
            manage_recordings: false,
        }
    }
}

impl TokenScopes {
    pub fn read_only() -> Self {
        Self::default()
    }

    pub fn standard() -> Self {
        Self {
            metadata: true,
            screenshot: true,
            record_screen: true,
            record_audio: false,
            manage_recordings: true,
        }
    }

    pub fn all() -> Self {
        Self {
            metadata: true,
            screenshot: true,
            record_screen: true,
            record_audio: true,
            manage_recordings: true,
        }
    }

    pub fn allows(self, scope: McpScope) -> bool {
        match scope {
            McpScope::Metadata => self.metadata,
            McpScope::Screenshot => self.screenshot,
            McpScope::RecordScreen => self.record_screen,
            McpScope::RecordAudio => self.record_audio,
            McpScope::ManageRecordings => self.manage_recordings,
        }
    }

    pub fn any(self) -> bool {
        self.metadata
            || self.screenshot
            || self.record_screen
            || self.record_audio
            || self.manage_recordings
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolName {
    GetStatus,
    ListDisplays,
    ListWindows,
    ListAudioInputs,
    TakeScreenshot,
    StartRecording,
    GetRecordingState,
    StopRecording,
    CancelRecording,
    ListStagedRecordings,
}

impl ToolName {
    pub const ALL: [ToolName; 10] = [
        ToolName::GetStatus,
        ToolName::ListDisplays,
        ToolName::ListWindows,
        ToolName::ListAudioInputs,
        ToolName::TakeScreenshot,
        ToolName::StartRecording,
        ToolName::GetRecordingState,
        ToolName::StopRecording,
        ToolName::CancelRecording,
        ToolName::ListStagedRecordings,
    ];

    pub fn required_scope(self) -> McpScope {
        match self {
            ToolName::GetStatus
            | ToolName::ListDisplays
            | ToolName::ListWindows
            | ToolName::ListAudioInputs
            | ToolName::GetRecordingState => McpScope::Metadata,
            ToolName::TakeScreenshot => McpScope::Screenshot,
            ToolName::StartRecording => McpScope::RecordScreen,
            ToolName::StopRecording
            | ToolName::CancelRecording
            | ToolName::ListStagedRecordings => McpScope::ManageRecordings,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            ToolName::GetStatus => "get_status",
            ToolName::ListDisplays => "list_displays",
            ToolName::ListWindows => "list_windows",
            ToolName::ListAudioInputs => "list_audio_inputs",
            ToolName::TakeScreenshot => "take_screenshot",
            ToolName::StartRecording => "start_recording",
            ToolName::GetRecordingState => "get_recording_state",
            ToolName::StopRecording => "stop_recording",
            ToolName::CancelRecording => "cancel_recording",
            ToolName::ListStagedRecordings => "list_staged_recordings",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub struct EmptyArgs {}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct IpcRect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

impl IpcRect {
    pub fn validate(&self) -> Result<(), ProtocolError> {
        if self.width == 0 || self.height == 0 {
            return Err(ProtocolError::InvalidRequest(
                "region width and height must be positive".into(),
            ));
        }
        if self.width > MAX_REGION_DIMENSION || self.height > MAX_REGION_DIMENSION {
            return Err(ProtocolError::InvalidRequest(format!(
                "region dimensions must not exceed {MAX_REGION_DIMENSION}"
            )));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum CaptureTarget {
    Display { display_id: u32 },
    Window { window_id: u32 },
    Region { display_id: u32, rect: IpcRect },
}

impl CaptureTarget {
    pub fn validate(&self) -> Result<(), ProtocolError> {
        match self {
            CaptureTarget::Display { .. } | CaptureTarget::Window { .. } => Ok(()),
            CaptureTarget::Region { rect, .. } => rect.validate(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum RecordingFraming {
    #[serde(rename = "desktop16x9")]
    Desktop16x9,
    #[serde(rename = "portrait9x16")]
    Portrait9x16,
    #[serde(rename = "custom_region")]
    CustomRegion,
    #[serde(rename = "dual_mode")]
    DualMode,
}

fn default_framing() -> RecordingFraming {
    RecordingFraming::Desktop16x9
}

fn default_true() -> bool {
    true
}

fn default_max_recording_duration() -> u32 {
    DEFAULT_MAX_RECORDING_DURATION_SECONDS
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TakeScreenshotArgs {
    pub target: CaptureTarget,
    #[serde(default)]
    pub hide_self: bool,
    #[serde(default)]
    pub crop: Option<IpcRect>,
    #[serde(default)]
    pub zoom: Option<f64>,
}

impl TakeScreenshotArgs {
    pub fn validate(&self) -> Result<(), ProtocolError> {
        self.target.validate()?;
        if let Some(crop) = &self.crop {
            crop.validate()?;
            if crop.x < 0 || crop.y < 0 {
                return Err(ProtocolError::InvalidRequest(
                    "crop x and y must not be negative".into(),
                ));
            }
        }
        if let Some(zoom) = self.zoom {
            if !zoom.is_finite() || !(1.0..=MAX_SCREENSHOT_ZOOM).contains(&zoom) {
                return Err(ProtocolError::InvalidRequest(format!(
                    "zoom must be between 1.0 and {MAX_SCREENSHOT_ZOOM}"
                )));
            }
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StartRecordingArgs {
    pub target: CaptureTarget,
    #[serde(default = "default_framing")]
    pub framing: RecordingFraming,
    #[serde(default)]
    pub capture_mic: bool,
    #[serde(default)]
    pub capture_system_audio: bool,
    #[serde(default = "default_true")]
    pub show_cursor: bool,
    #[serde(default)]
    pub countdown_seconds: u8,
    #[serde(default = "default_max_recording_duration")]
    pub max_duration_seconds: u32,
    #[serde(default)]
    pub mic_device_id: Option<String>,
}

impl StartRecordingArgs {
    pub fn validate(&self) -> Result<(), ProtocolError> {
        self.target.validate()?;
        if self.countdown_seconds > MAX_COUNTDOWN_SECONDS {
            return Err(ProtocolError::InvalidRequest(format!(
                "countdown_seconds must not exceed {MAX_COUNTDOWN_SECONDS}"
            )));
        }
        if self.max_duration_seconds == 0
            || self.max_duration_seconds > MAX_RECORDING_DURATION_SECONDS
        {
            return Err(ProtocolError::InvalidRequest(format!(
                "max_duration_seconds must be between 1 and {MAX_RECORDING_DURATION_SECONDS}"
            )));
        }
        if let Some(device_id) = &self.mic_device_id {
            if device_id.is_empty()
                || device_id.chars().count() > MAX_MIC_DEVICE_ID_CHARS
                || device_id.chars().any(|c| c.is_control())
            {
                return Err(ProtocolError::InvalidRequest(
                    "mic_device_id is invalid".into(),
                ));
            }
        }
        Ok(())
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ClientHello {
    pub protocol_version: u32,
    pub token: String,
}

impl std::fmt::Debug for ClientHello {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ClientHello")
            .field("protocol_version", &self.protocol_version)
            .field("token", &"<redacted>")
            .finish()
    }
}

impl Drop for ClientHello {
    fn drop(&mut self) {
        crate::token::zeroize_string(&mut self.token);
    }
}

impl ClientHello {
    pub fn validate(&self) -> Result<(), ProtocolError> {
        if self.protocol_version != IPC_PROTOCOL_VERSION {
            return Err(ProtocolError::UnsupportedVersion {
                found: self.protocol_version,
                expected: IPC_PROTOCOL_VERSION,
            });
        }
        if self.token.is_empty() || self.token.len() > 128 {
            return Err(ProtocolError::InvalidRequest(
                "token is missing or malformed".into(),
            ));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SessionGrant {
    pub session_id: String,
    pub token_label: String,
    pub scopes: TokenScopes,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct IpcHelloResponse {
    pub protocol_version: u32,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session: Option<SessionGrant>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<IpcError>,
}

impl IpcHelloResponse {
    pub fn accepted(session: SessionGrant) -> Self {
        Self {
            protocol_version: IPC_PROTOCOL_VERSION,
            ok: true,
            session: Some(session),
            error: None,
        }
    }

    pub fn error(code: IpcErrorCode, message: impl Into<String>) -> Self {
        Self {
            protocol_version: IPC_PROTOCOL_VERSION,
            ok: false,
            session: None,
            error: Some(IpcError {
                code,
                message: message.into(),
            }),
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum ToolArguments {
    GetStatus(EmptyArgs),
    ListDisplays(EmptyArgs),
    ListWindows(EmptyArgs),
    ListAudioInputs(EmptyArgs),
    TakeScreenshot(TakeScreenshotArgs),
    StartRecording(StartRecordingArgs),
    GetRecordingState(EmptyArgs),
    StopRecording(EmptyArgs),
    CancelRecording(EmptyArgs),
    ListStagedRecordings(EmptyArgs),
}

impl ToolArguments {
    pub fn validate(&self) -> Result<(), ProtocolError> {
        match self {
            ToolArguments::TakeScreenshot(args) => args.validate(),
            ToolArguments::StartRecording(args) => args.validate(),
            _ => Ok(()),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct IpcRequest {
    pub protocol_version: u32,
    pub request_id: String,
    pub tool: ToolName,
    #[serde(default)]
    pub arguments: Value,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ValidatedToolCall {
    pub request_id: String,
    pub tool: ToolName,
    pub arguments: ToolArguments,
}

impl ValidatedToolCall {
    pub fn required_scope(&self) -> McpScope {
        self.tool.required_scope()
    }
}

impl IpcRequest {
    pub fn validate(self) -> Result<ValidatedToolCall, ProtocolError> {
        if self.protocol_version != IPC_PROTOCOL_VERSION {
            return Err(ProtocolError::UnsupportedVersion {
                found: self.protocol_version,
                expected: IPC_PROTOCOL_VERSION,
            });
        }
        validate_request_id(&self.request_id)?;
        let arguments = parse_arguments(self.tool, self.arguments)?;
        arguments.validate()?;
        Ok(ValidatedToolCall {
            request_id: self.request_id,
            tool: self.tool,
            arguments,
        })
    }
}

pub fn validate_request_id(request_id: &str) -> Result<(), ProtocolError> {
    if request_id.is_empty() || request_id.chars().count() > MAX_REQUEST_ID_CHARS {
        return Err(ProtocolError::InvalidRequest(format!(
            "request_id must be 1..={MAX_REQUEST_ID_CHARS} characters"
        )));
    }
    if !request_id
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':'))
    {
        return Err(ProtocolError::InvalidRequest(
            "request_id contains invalid characters".into(),
        ));
    }
    Ok(())
}

fn parse_empty_arguments(tool: ToolName, value: Value) -> Result<EmptyArgs, ProtocolError> {
    if value.is_null() {
        return Ok(EmptyArgs::default());
    }
    serde_json::from_value(value).map_err(|err| {
        ProtocolError::InvalidRequest(format!("invalid arguments for {}: {err}", tool.as_str()))
    })
}

fn parse_json_arguments<T: DeserializeOwned>(
    tool: ToolName,
    value: Value,
) -> Result<T, ProtocolError> {
    serde_json::from_value(value).map_err(|err| {
        ProtocolError::InvalidRequest(format!("invalid arguments for {}: {err}", tool.as_str()))
    })
}

fn parse_arguments(tool: ToolName, value: Value) -> Result<ToolArguments, ProtocolError> {
    match tool {
        ToolName::GetStatus => parse_empty_arguments(tool, value).map(ToolArguments::GetStatus),
        ToolName::ListDisplays => {
            parse_empty_arguments(tool, value).map(ToolArguments::ListDisplays)
        }
        ToolName::ListWindows => parse_empty_arguments(tool, value).map(ToolArguments::ListWindows),
        ToolName::ListAudioInputs => {
            parse_empty_arguments(tool, value).map(ToolArguments::ListAudioInputs)
        }
        ToolName::TakeScreenshot => parse_json_arguments::<TakeScreenshotArgs>(tool, value)
            .map(ToolArguments::TakeScreenshot),
        ToolName::StartRecording => parse_json_arguments::<StartRecordingArgs>(tool, value)
            .map(ToolArguments::StartRecording),
        ToolName::GetRecordingState => {
            parse_empty_arguments(tool, value).map(ToolArguments::GetRecordingState)
        }
        ToolName::StopRecording => {
            parse_empty_arguments(tool, value).map(ToolArguments::StopRecording)
        }
        ToolName::CancelRecording => {
            parse_empty_arguments(tool, value).map(ToolArguments::CancelRecording)
        }
        ToolName::ListStagedRecordings => {
            parse_empty_arguments(tool, value).map(ToolArguments::ListStagedRecordings)
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IpcErrorCode {
    Disabled,
    Unauthorized,
    Forbidden,
    InvalidRequest,
    Conflict,
    NotFound,
    PermissionDenied,
    RateLimited,
    Timeout,
    Internal,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct IpcError {
    pub code: IpcErrorCode,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct IpcResponse {
    pub protocol_version: u32,
    pub request_id: String,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<IpcError>,
}

impl IpcResponse {
    pub fn ok(request_id: impl Into<String>, result: Value) -> Self {
        Self {
            protocol_version: IPC_PROTOCOL_VERSION,
            request_id: request_id.into(),
            ok: true,
            result: Some(result),
            error: None,
        }
    }

    pub fn error(
        request_id: impl Into<String>,
        code: IpcErrorCode,
        message: impl Into<String>,
    ) -> Self {
        Self {
            protocol_version: IPC_PROTOCOL_VERSION,
            request_id: request_id.into(),
            ok: false,
            result: None,
            error: Some(IpcError {
                code,
                message: message.into(),
            }),
        }
    }
}

pub fn encode_frame<T: Serialize>(value: &T) -> Result<Vec<u8>, ProtocolError> {
    let payload = serde_json::to_vec(value)?;
    if payload.len() > MAX_IPC_MESSAGE_BYTES {
        return Err(ProtocolError::MessageTooLarge {
            actual: payload.len(),
            limit: MAX_IPC_MESSAGE_BYTES,
        });
    }
    let len = payload.len() as u32;
    let mut out = Vec::with_capacity(4 + payload.len());
    out.extend_from_slice(&len.to_be_bytes());
    out.extend_from_slice(&payload);
    Ok(out)
}

pub fn write_frame<W: Write, T: Serialize>(writer: &mut W, value: &T) -> Result<(), ProtocolError> {
    let frame = encode_frame(value)?;
    writer.write_all(&frame)?;
    writer.flush()?;
    Ok(())
}

pub fn read_frame<R: Read>(reader: &mut R) -> Result<Option<Value>, ProtocolError> {
    let mut first = [0u8; 1];
    loop {
        match reader.read(&mut first) {
            Ok(0) => return Ok(None),
            Ok(_) => break,
            Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
            Err(err) => return Err(err.into()),
        }
    }

    let mut len_buf = [0u8; 4];
    len_buf[0] = first[0];
    reader.read_exact(&mut len_buf[1..])?;
    let len = u32::from_be_bytes(len_buf) as usize;
    if len == 0 {
        return Err(ProtocolError::InvalidRequest("empty message frame".into()));
    }
    if len > MAX_IPC_MESSAGE_BYTES {
        return Err(ProtocolError::MessageTooLarge {
            actual: len,
            limit: MAX_IPC_MESSAGE_BYTES,
        });
    }

    let mut payload = vec![0u8; len];
    reader.read_exact(&mut payload)?;
    let value = serde_json::from_slice(&payload)?;
    Ok(Some(value))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(tool: ToolName, arguments: Value) -> IpcRequest {
        IpcRequest {
            protocol_version: IPC_PROTOCOL_VERSION,
            request_id: "req-1".into(),
            tool,
            arguments,
        }
    }

    #[test]
    fn client_hello_is_strict_and_redacts_token_in_debug() {
        let token = format!("lsrmcp_{}", "a".repeat(64));
        let hello = ClientHello {
            protocol_version: IPC_PROTOCOL_VERSION,
            token: token.clone(),
        };
        let debug = format!("{hello:?}");
        assert!(!debug.contains(&token));
        assert!(debug.contains("<redacted>"));
        assert!(hello.validate().is_ok());

        let bad_version = ClientHello {
            protocol_version: 2,
            token: token.clone(),
        };
        assert!(bad_version.validate().is_err());

        let empty = ClientHello {
            protocol_version: IPC_PROTOCOL_VERSION,
            token: String::new(),
        };
        assert!(empty.validate().is_err());

        let parsed = serde_json::from_value::<ClientHello>(serde_json::json!({
            "protocol_version": IPC_PROTOCOL_VERSION,
            "token": token,
            "extra": true
        }));
        assert!(parsed.is_err());
    }

    #[test]
    fn validates_all_tools_and_scope_mapping() {
        for tool in ToolName::ALL {
            let args = match tool {
                ToolName::TakeScreenshot => serde_json::json!({
                    "target": {"kind": "display", "display_id": 1}
                }),
                ToolName::StartRecording => serde_json::json!({
                    "target": {"kind": "window", "window_id": 42}
                }),
                _ => serde_json::json!({}),
            };
            let validated = request(tool, args).validate().unwrap();
            assert_eq!(validated.tool, tool);
            assert_eq!(validated.required_scope(), tool.required_scope());
        }
        assert_eq!(ToolName::GetStatus.required_scope(), McpScope::Metadata);
        assert_eq!(
            ToolName::TakeScreenshot.required_scope(),
            McpScope::Screenshot
        );
        assert_eq!(
            ToolName::StartRecording.required_scope(),
            McpScope::RecordScreen
        );
        assert_eq!(
            ToolName::StopRecording.required_scope(),
            McpScope::ManageRecordings
        );
    }

    #[test]
    fn rejects_bad_version_unknown_fields_and_bad_ids() {
        let mut req = request(ToolName::GetStatus, serde_json::json!({}));
        req.protocol_version = 2;
        assert!(matches!(
            req.validate(),
            Err(ProtocolError::UnsupportedVersion { .. })
        ));

        let req = request(ToolName::GetStatus, serde_json::json!({"extra": true}));
        assert!(matches!(
            req.validate(),
            Err(ProtocolError::InvalidRequest(_))
        ));

        let req = request(
            ToolName::TakeScreenshot,
            serde_json::json!({
                "target": {"kind": "display", "display_id": 1, "extra": true}
            }),
        );
        assert!(matches!(
            req.validate(),
            Err(ProtocolError::InvalidRequest(_))
        ));

        let mut req = request(ToolName::GetStatus, serde_json::json!({}));
        req.request_id = "bad id!".into();
        assert!(matches!(
            req.validate(),
            Err(ProtocolError::InvalidRequest(_))
        ));

        let req = IpcRequest {
            protocol_version: IPC_PROTOCOL_VERSION,
            request_id: "req-2".into(),
            tool: ToolName::GetStatus,
            arguments: serde_json::json!({}),
        };
        let mut value = serde_json::to_value(req).unwrap();
        value["unexpected"] = serde_json::json!(1);
        assert!(serde_json::from_value::<IpcRequest>(value).is_err());
    }

    #[test]
    fn screenshot_and_recording_args_are_strict_and_bounded() {
        let shot = TakeScreenshotArgs {
            target: CaptureTarget::Region {
                display_id: 1,
                rect: IpcRect {
                    x: 0,
                    y: 0,
                    width: 100,
                    height: 80,
                },
            },
            hide_self: false,
            crop: None,
            zoom: Some(2.0),
        };
        assert!(shot.validate().is_ok());

        let with_crop = TakeScreenshotArgs {
            target: CaptureTarget::Window { window_id: 7 },
            hide_self: false,
            crop: Some(IpcRect {
                x: 10,
                y: 20,
                width: 300,
                height: 200,
            }),
            zoom: None,
        };
        assert!(with_crop.validate().is_ok());

        let invalid_rect = TakeScreenshotArgs {
            target: CaptureTarget::Region {
                display_id: 1,
                rect: IpcRect {
                    x: 0,
                    y: 0,
                    width: 0,
                    height: 80,
                },
            },
            hide_self: false,
            crop: None,
            zoom: None,
        };
        assert!(invalid_rect.validate().is_err());

        let too_wide = TakeScreenshotArgs {
            target: CaptureTarget::Region {
                display_id: 1,
                rect: IpcRect {
                    x: 0,
                    y: 0,
                    width: MAX_REGION_DIMENSION + 1,
                    height: 80,
                },
            },
            hide_self: false,
            crop: None,
            zoom: None,
        };
        assert!(too_wide.validate().is_err());

        let mut negative_crop = with_crop.clone();
        negative_crop.crop = Some(IpcRect {
            x: -1,
            y: 0,
            width: 10,
            height: 10,
        });
        assert!(negative_crop.validate().is_err());

        let mut too_zoomed = with_crop.clone();
        too_zoomed.zoom = Some(MAX_SCREENSHOT_ZOOM + 0.1);
        assert!(too_zoomed.validate().is_err());

        let mut low_zoom = with_crop;
        low_zoom.zoom = Some(0.5);
        assert!(low_zoom.validate().is_err());

        let parsed_shot: TakeScreenshotArgs = serde_json::from_value(serde_json::json!({
            "target": {"kind": "window", "window_id": 7},
            "crop": {"x": 10, "y": 20, "width": 300, "height": 200},
            "zoom": 2.5
        }))
        .unwrap();
        assert_eq!(parsed_shot.zoom, Some(2.5));
        assert_eq!(
            parsed_shot.crop,
            Some(IpcRect {
                x: 10,
                y: 20,
                width: 300,
                height: 200
            })
        );
        assert!(parsed_shot.validate().is_ok());

        let recording: StartRecordingArgs = serde_json::from_value(serde_json::json!({
            "target": {"kind": "display", "display_id": 1}
        }))
        .unwrap();
        assert!(!recording.capture_mic);
        assert!(!recording.capture_system_audio);
        assert!(recording.show_cursor);
        assert_eq!(recording.countdown_seconds, 0);
        assert_eq!(
            recording.max_duration_seconds,
            DEFAULT_MAX_RECORDING_DURATION_SECONDS
        );
        assert_eq!(recording.framing, RecordingFraming::Desktop16x9);
        assert!(recording.validate().is_ok());

        let mut too_long = recording.clone();
        too_long.max_duration_seconds = MAX_RECORDING_DURATION_SECONDS + 1;
        assert!(too_long.validate().is_err());

        let mut too_long_countdown = recording.clone();
        too_long_countdown.countdown_seconds = MAX_COUNTDOWN_SECONDS + 1;
        assert!(too_long_countdown.validate().is_err());

        let mut bad_mic = recording;
        bad_mic.mic_device_id = Some("bad\nmic".into());
        assert!(bad_mic.validate().is_err());

        let bad_tool = request(
            ToolName::StartRecording,
            serde_json::json!({
                "target": {"kind": "display", "display_id": 1},
                "capture_mic": true
            }),
        );
        let validated = bad_tool.validate().unwrap();
        match validated.arguments {
            ToolArguments::StartRecording(args) => assert!(args.capture_mic),
            _ => panic!("wrong tool arguments"),
        }
    }

    #[test]
    fn frame_roundtrip_and_limits() {
        let req = request(ToolName::ListWindows, serde_json::json!({}));
        let frame = encode_frame(&req).unwrap();
        let mut cursor = io::Cursor::new(frame);
        let decoded: IpcRequest =
            serde_json::from_value(read_frame(&mut cursor).unwrap().unwrap()).unwrap();
        assert_eq!(decoded, req);
        assert!(read_frame(&mut cursor).unwrap().is_none());

        assert!(matches!(
            encode_frame(&serde_json::json!({"data": "x".repeat(MAX_IPC_MESSAGE_BYTES)})),
            Err(ProtocolError::MessageTooLarge { .. })
        ));

        let mut huge_len =
            io::Cursor::new(((MAX_IPC_MESSAGE_BYTES + 1) as u32).to_be_bytes().to_vec());
        assert!(matches!(
            read_frame(&mut huge_len),
            Err(ProtocolError::MessageTooLarge { .. })
        ));

        let mut empty = io::Cursor::new(Vec::<u8>::new());
        assert!(read_frame(&mut empty).unwrap().is_none());
    }

    #[test]
    fn token_scopes_default_and_json_are_strict() {
        let defaults = TokenScopes::default();
        assert!(defaults.metadata);
        assert!(!defaults.screenshot);
        assert!(!defaults.record_audio);
        assert!(TokenScopes::standard().any());
        assert!(!TokenScopes::standard().record_audio);
        assert!(TokenScopes::all().allows(McpScope::RecordAudio));

        let parsed: TokenScopes = serde_json::from_str("{}").unwrap();
        assert_eq!(parsed, defaults);
        assert!(serde_json::from_str::<TokenScopes>(r#"{"metadata":true,"extra":true}"#).is_err());
    }
}
