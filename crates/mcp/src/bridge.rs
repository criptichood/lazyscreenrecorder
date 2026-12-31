use std::ffi::OsString;
use std::fmt;
use std::io::{self, BufRead, Write};
use std::path::Path;

use serde_json::{json, Value};

use crate::protocol::{
    IpcError, IpcErrorCode, IpcHelloResponse, IpcRequest, IpcResponse, TokenScopes, ToolName,
    IPC_PROTOCOL_VERSION, MAX_MIC_DEVICE_ID_CHARS, MAX_RECORDING_DURATION_SECONDS,
    MAX_REGION_DIMENSION, MAX_SCREENSHOT_ZOOM,
};
use crate::store::default_socket_path;
use crate::token::{is_valid_token_format, zeroize_bytes, zeroize_string};

pub const LATEST_MCP_PROTOCOL_VERSION: &str = "2025-06-18";
pub const SUPPORTED_MCP_PROTOCOL_VERSIONS: [&str; 3] = ["2025-06-18", "2025-03-26", "2024-11-05"];
pub const MAX_MCP_STDIO_LINE_BYTES: usize = 512 * 1024;
pub const MAX_MCP_OUTPUT_BYTES: usize = 48 * 1024 * 1024;
pub const MAX_INLINE_SCREENSHOT_BYTES: u64 = 32 * 1024 * 1024;

const MAX_TOKEN_FILE_BYTES: u64 = 4096;

#[derive(Debug, thiserror::Error)]
pub enum BridgeError {
    #[error("No MCP token configured. Set LSR_MCP_TOKEN_FILE or LSR_MCP_TOKEN.")]
    MissingToken,
    #[error("Could not read the MCP token file: {0}")]
    TokenFile(String),
    #[error("The configured MCP token is malformed.")]
    InvalidToken,
    #[error("LazyScreenRecorder is not running or local MCP is disabled.")]
    Unavailable,
    #[error("MCP is disabled in LazyScreenRecorder.")]
    Disabled,
    #[error("LazyScreenRecorder rejected the MCP token or the client approval was denied.")]
    Unauthorized,
    #[error("LazyScreenRecorder did not approve the MCP connection in time.")]
    ApprovalTimeout,
    #[error("Local MCP protocol error: {0}")]
    Protocol(String),
    #[error("LazyScreenRecorder closed the local MCP connection.")]
    ConnectionClosed,
    #[error("i/o error: {0}")]
    Io(#[from] io::Error),
    #[error("The local MCP bridge is not supported on this platform yet.")]
    UnsupportedPlatform,
}

#[derive(Debug)]
pub enum BridgeCallError {
    Server(IpcError),
    Request(String),
    Disconnected(String),
}

pub(crate) trait ToolTransport {
    fn scopes(&self) -> TokenScopes;
    fn call(&mut self, tool: ToolName, arguments: Value) -> Result<Value, BridgeCallError>;
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum ServeOutcome {
    ClientClosed,
    Disconnected(String),
}

pub(crate) enum SecretToken {
    Value(String),
}

impl SecretToken {
    fn new(value: String) -> Self {
        Self::Value(value)
    }

    fn expose(&self) -> &str {
        match self {
            SecretToken::Value(value) => value,
        }
    }
}

impl fmt::Debug for SecretToken {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("SecretToken(<redacted>)")
    }
}

impl Drop for SecretToken {
    fn drop(&mut self) {
        let SecretToken::Value(value) = self;
        zeroize_string(value);
    }
}

fn connection_lost_message() -> String {
    "Connection to LazyScreenRecorder was closed. Local MCP may be disabled or the token revoked."
        .to_string()
}

fn read_token_file(path: &Path) -> Result<SecretToken, BridgeError> {
    let meta = std::fs::symlink_metadata(path)
        .map_err(|_| BridgeError::TokenFile("token file is not readable".into()))?;
    if meta.file_type().is_symlink() || !meta.file_type().is_file() {
        return Err(BridgeError::TokenFile(
            "token file must be a regular file".into(),
        ));
    }
    if meta.len() > MAX_TOKEN_FILE_BYTES {
        return Err(BridgeError::TokenFile(
            "token file is unexpectedly large".into(),
        ));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        use std::os::unix::fs::PermissionsExt;
        if meta.permissions().mode() & 0o077 != 0 {
            return Err(BridgeError::TokenFile(
                "token file permissions are too open; set them to 0600".into(),
            ));
        }
        let current_uid = unsafe { libc::geteuid() };
        if meta.uid() != current_uid {
            return Err(BridgeError::TokenFile(
                "token file is not owned by the current user".into(),
            ));
        }
    }
    if crate::transport::verify_private_path_owner(path).is_err() {
        return Err(BridgeError::TokenFile(
            "token file is not owned by the current user".into(),
        ));
    }
    let mut content = std::fs::read_to_string(path)
        .map_err(|_| BridgeError::TokenFile("token file could not be read".into()))?;
    let result = {
        let trimmed = content.trim();
        if !is_valid_token_format(trimmed) {
            Err(BridgeError::InvalidToken)
        } else {
            Ok(SecretToken::new(trimmed.to_string()))
        }
    };
    zeroize_string(&mut content);
    result
}

fn resolve_token_values(
    token_file: Option<OsString>,
    token_env: Option<OsString>,
) -> Result<SecretToken, BridgeError> {
    if let Some(path) = token_file {
        if !path.is_empty() {
            return read_token_file(Path::new(&path));
        }
    }
    if let Some(value) = token_env {
        let text = value.to_string_lossy();
        let trimmed = text.trim();
        if !trimmed.is_empty() {
            if !is_valid_token_format(trimmed) {
                return Err(BridgeError::InvalidToken);
            }
            return Ok(SecretToken::new(trimmed.to_string()));
        }
    }
    Err(BridgeError::MissingToken)
}

fn resolve_token_from_env() -> Result<SecretToken, BridgeError> {
    resolve_token_values(
        std::env::var_os("LSR_MCP_TOKEN_FILE"),
        std::env::var_os("LSR_MCP_TOKEN"),
    )
}

struct LocalTransport {
    stream: crate::transport::LocalStream,
    next_request_id: u64,
    scopes: TokenScopes,
}

impl LocalTransport {
    fn connect(socket_path: &Path, token: &SecretToken) -> Result<Self, BridgeError> {
        use std::time::Duration;

        let mut stream =
            crate::transport::connect_stream(socket_path).map_err(|_| BridgeError::Unavailable)?;
        stream.set_write_timeout(Some(Duration::from_secs(10)))?;
        stream.set_read_timeout(Some(Duration::from_secs(75)))?;

        let hello = crate::protocol::ClientHello {
            protocol_version: IPC_PROTOCOL_VERSION,
            token: token.expose().to_string(),
        };
        let mut frame = crate::protocol::encode_frame(&hello)
            .map_err(|err| BridgeError::Protocol(err.to_string()))?;
        if stream.write_all(&frame).is_err() || stream.flush().is_err() {
            zeroize_bytes(&mut frame);
            return Err(BridgeError::Unavailable);
        }
        zeroize_bytes(&mut frame);
        drop(hello);

        let value = match crate::protocol::read_frame(&mut stream) {
            Ok(Some(value)) => value,
            Ok(None) => return Err(BridgeError::ConnectionClosed),
            Err(crate::protocol::ProtocolError::Io(err))
                if matches!(
                    err.kind(),
                    io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock
                ) =>
            {
                return Err(BridgeError::Protocol(
                    "LazyScreenRecorder did not respond to the MCP bridge.".into(),
                ));
            }
            Err(_) => return Err(BridgeError::Unavailable),
        };
        let response: IpcHelloResponse = serde_json::from_value(value)
            .map_err(|err| BridgeError::Protocol(format!("invalid hello response: {err}")))?;
        if !response.ok {
            let error = response.error.unwrap_or(IpcError {
                code: IpcErrorCode::Internal,
                message: "LazyScreenRecorder rejected the connection.".into(),
            });
            return Err(match error.code {
                IpcErrorCode::Disabled => BridgeError::Disabled,
                IpcErrorCode::Unauthorized => BridgeError::Unauthorized,
                IpcErrorCode::Timeout => BridgeError::ApprovalTimeout,
                _ => BridgeError::Protocol(error.message),
            });
        }
        let grant = response
            .session
            .ok_or_else(|| BridgeError::Protocol("missing session grant".into()))?;
        stream.set_read_timeout(Some(Duration::from_secs(35)))?;
        stream.set_write_timeout(Some(Duration::from_secs(10)))?;
        let scopes = grant.scopes;
        drop(grant);
        Ok(Self {
            stream,
            next_request_id: 1,
            scopes,
        })
    }
}

impl ToolTransport for LocalTransport {
    fn scopes(&self) -> TokenScopes {
        self.scopes
    }

    fn call(&mut self, tool: ToolName, arguments: Value) -> Result<Value, BridgeCallError> {
        let request_id = format!("mcp-{}", self.next_request_id);
        self.next_request_id = self.next_request_id.saturating_add(1);
        let request = IpcRequest {
            protocol_version: IPC_PROTOCOL_VERSION,
            request_id: request_id.clone(),
            tool,
            arguments,
        };
        match crate::protocol::write_frame(&mut self.stream, &request) {
            Ok(()) => {}
            Err(crate::protocol::ProtocolError::MessageTooLarge { limit, .. }) => {
                return Err(BridgeCallError::Request(format!(
                    "Tool arguments exceed the local limit of {limit} bytes."
                )));
            }
            Err(crate::protocol::ProtocolError::Io(_)) => {
                return Err(BridgeCallError::Disconnected(connection_lost_message()));
            }
            Err(err) => return Err(BridgeCallError::Request(err.to_string())),
        }
        let value = match crate::protocol::read_frame(&mut self.stream) {
            Ok(Some(value)) => value,
            Ok(None) => return Err(BridgeCallError::Disconnected(connection_lost_message())),
            Err(crate::protocol::ProtocolError::Io(_)) => {
                return Err(BridgeCallError::Disconnected(connection_lost_message()));
            }
            Err(err) => return Err(BridgeCallError::Request(err.to_string())),
        };
        let response: IpcResponse = serde_json::from_value(value)
            .map_err(|err| BridgeCallError::Request(format!("invalid response: {err}")))?;
        if response.request_id != request_id {
            return Err(BridgeCallError::Request(
                "Response did not match the request.".into(),
            ));
        }
        if response.ok {
            response
                .result
                .ok_or_else(|| BridgeCallError::Request("Response had no result.".into()))
        } else if let Some(error) = response.error {
            Err(BridgeCallError::Server(error))
        } else {
            Err(BridgeCallError::Request(
                "Response did not include an error.".into(),
            ))
        }
    }
}

fn empty_object_schema() -> Value {
    json!({
        "type": "object",
        "properties": {},
        "additionalProperties": false
    })
}

fn target_schema() -> Value {
    json!({
        "description": "Capture target: display, window, or region.",
        "oneOf": [
            {
                "type": "object",
                "properties": {
                    "kind": {"type": "string", "enum": ["display"]},
                    "display_id": {"type": "integer", "minimum": 0}
                },
                "required": ["kind", "display_id"],
                "additionalProperties": false
            },
            {
                "type": "object",
                "properties": {
                    "kind": {"type": "string", "enum": ["window"]},
                    "window_id": {"type": "integer", "minimum": 0}
                },
                "required": ["kind", "window_id"],
                "additionalProperties": false
            },
            {
                "type": "object",
                "properties": {
                    "kind": {"type": "string", "enum": ["region"]},
                    "display_id": {"type": "integer", "minimum": 0},
                    "rect": {
                        "type": "object",
                        "properties": {
                            "x": {"type": "integer"},
                            "y": {"type": "integer"},
                            "width": {"type": "integer", "minimum": 1, "maximum": MAX_REGION_DIMENSION},
                            "height": {"type": "integer", "minimum": 1, "maximum": MAX_REGION_DIMENSION}
                        },
                        "required": ["x", "y", "width", "height"],
                        "additionalProperties": false
                    }
                },
                "required": ["kind", "display_id", "rect"],
                "additionalProperties": false
            }
        ]
    })
}

fn screenshot_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "target": target_schema(),
            "hide_self": {
                "type": "boolean",
                "default": false,
                "description": "Hide LazyScreenRecorder windows while capturing."
            },
            "crop": {
                "type": "object",
                "description": "Optional region relative to the captured target in logical pixels. Use it to capture only a sidebar, header, footer, or error area.",
                "properties": {
                    "x": {"type": "integer", "minimum": 0},
                    "y": {"type": "integer", "minimum": 0},
                    "width": {"type": "integer", "minimum": 1, "maximum": MAX_REGION_DIMENSION},
                    "height": {"type": "integer", "minimum": 1, "maximum": MAX_REGION_DIMENSION}
                },
                "required": ["x", "y", "width", "height"],
                "additionalProperties": false
            },
            "zoom": {
                "type": "number",
                "minimum": 1.0,
                "maximum": MAX_SCREENSHOT_ZOOM,
                "default": 1.0,
                "description": "Optional upscale factor applied after capture and optional crop for closer inspection."
            }
        },
        "required": ["target"],
        "additionalProperties": false
    })
}

fn start_recording_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "target": target_schema(),
            "framing": {
                "type": "string",
                "enum": ["desktop16x9", "portrait9x16", "custom_region", "dual_mode"],
                "default": "desktop16x9"
            },
            "capture_mic": {"type": "boolean", "default": false},
            "capture_system_audio": {"type": "boolean", "default": false},
            "show_cursor": {"type": "boolean", "default": true},
            "countdown_seconds": {"type": "integer", "minimum": 0, "maximum": 10, "default": 0},
            "max_duration_seconds": {
                "type": "integer",
                "minimum": 1,
                "maximum": MAX_RECORDING_DURATION_SECONDS,
                "default": 300
            },
            "mic_device_id": {
                "type": ["string", "null"],
                "maxLength": MAX_MIC_DEVICE_ID_CHARS
            }
        },
        "required": ["target"],
        "additionalProperties": false
    })
}

struct ToolSpec {
    tool: ToolName,
    description: &'static str,
    input_schema: Value,
}

fn all_tool_specs() -> Vec<ToolSpec> {
    vec![
        ToolSpec {
            tool: ToolName::GetStatus,
            description: "Get LazyScreenRecorder status, permissions, and current recording owner/state. Requires metadata scope.",
            input_schema: empty_object_schema(),
        },
        ToolSpec {
            tool: ToolName::ListDisplays,
            description: "List displays with IDs, logical bounds, physical resolution, and scale. Requires metadata scope.",
            input_schema: empty_object_schema(),
        },
        ToolSpec {
            tool: ToolName::ListWindows,
            description: "List on-screen windows with ID, title, owner name, bounds, and display ID. Requires metadata scope.",
            input_schema: empty_object_schema(),
        },
        ToolSpec {
            tool: ToolName::ListAudioInputs,
            description: "List available microphone input devices. Requires metadata scope.",
            input_schema: empty_object_schema(),
        },
        ToolSpec {
            tool: ToolName::TakeScreenshot,
            description: "Capture a display, window, or region as a staged PNG. Window capture uses native ScreenCaptureKit and rejects protected content. Optional crop captures a section relative to the target, and optional zoom upscales it for close inspection. Requires screenshot scope.",
            input_schema: screenshot_schema(),
        },
        ToolSpec {
            tool: ToolName::StartRecording,
            description: "Start a screen recording of a display, window, or region with framing options and a bounded duration. Audio capture additionally requires record_audio scope. Fails if another recording is active. Requires record_screen scope.",
            input_schema: start_recording_schema(),
        },
        ToolSpec {
            tool: ToolName::GetRecordingState,
            description: "Get active recording owner (user or agent), phase, and telemetry summary. Requires metadata scope.",
            input_schema: empty_object_schema(),
        },
        ToolSpec {
            tool: ToolName::StopRecording,
            description: "Stop the agent-owned recording started by this session and return its staged video path. Requires manage_recordings scope.",
            input_schema: empty_object_schema(),
        },
        ToolSpec {
            tool: ToolName::CancelRecording,
            description: "Stop and delete the agent-owned recording started by this session. Requires manage_recordings scope.",
            input_schema: empty_object_schema(),
        },
        ToolSpec {
            tool: ToolName::ListStagedRecordings,
            description: "List recoverable staged recordings in LazyScreenRecorder staging. Requires manage_recordings scope.",
            input_schema: empty_object_schema(),
        },
    ]
}

fn visible_tools(scopes: TokenScopes) -> Vec<Value> {
    all_tool_specs()
        .into_iter()
        .filter(|spec| scopes.allows(spec.tool.required_scope()))
        .map(|spec| {
            json!({
                "name": spec.tool.as_str(),
                "description": spec.description,
                "inputSchema": spec.input_schema,
            })
        })
        .collect()
}

fn parse_tool_name(name: &str) -> Option<ToolName> {
    ToolName::ALL.into_iter().find(|tool| tool.as_str() == name)
}

fn base64_encode(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0];
        let b1 = chunk.get(1).copied().unwrap_or(0);
        let b2 = chunk.get(2).copied().unwrap_or(0);
        out.push(TABLE[(b0 >> 2) as usize] as char);
        out.push(TABLE[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[(((b1 & 0x0f) << 2) | (b2 >> 6)) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(b2 & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

fn tool_error(message: &str) -> Value {
    json!({
        "content": [{"type": "text", "text": message}],
        "isError": true
    })
}

enum ScreenshotLoad {
    Inline(Vec<u8>),
    TooLarge,
    Missing(String),
}

fn load_screenshot(path: &str) -> ScreenshotLoad {
    let metadata = match std::fs::metadata(path) {
        Ok(metadata) => metadata,
        Err(_) => {
            return ScreenshotLoad::Missing("The staged screenshot file could not be read.".into())
        }
    };
    if !metadata.is_file() {
        return ScreenshotLoad::Missing("The staged screenshot path is not a file.".into());
    }
    if metadata.len() > MAX_INLINE_SCREENSHOT_BYTES {
        return ScreenshotLoad::TooLarge;
    }
    match std::fs::read(path) {
        Ok(bytes) if bytes.len() as u64 <= MAX_INLINE_SCREENSHOT_BYTES => {
            ScreenshotLoad::Inline(bytes)
        }
        Ok(_) => ScreenshotLoad::TooLarge,
        Err(_) => ScreenshotLoad::Missing("The staged screenshot file could not be read.".into()),
    }
}

fn render_tool_result(tool: ToolName, result: Value) -> Value {
    if tool == ToolName::TakeScreenshot {
        if let Some(path) = result.get("path").and_then(Value::as_str) {
            let metadata_text =
                serde_json::to_string_pretty(&result).unwrap_or_else(|_| "{}".into());
            match load_screenshot(path) {
                ScreenshotLoad::Inline(bytes) => {
                    let mime = result
                        .get("mime_type")
                        .and_then(Value::as_str)
                        .unwrap_or("image/png")
                        .to_string();
                    return json!({
                        "content": [
                            {
                                "type": "image",
                                "data": base64_encode(&bytes),
                                "mimeType": mime
                            },
                            {
                                "type": "text",
                                "text": metadata_text
                            }
                        ],
                        "isError": false
                    });
                }
                ScreenshotLoad::TooLarge => {
                    return json!({
                        "content": [{
                            "type": "text",
                            "text": format!(
                                "{metadata_text}\n\nThe screenshot is too large to return inline; it is saved at {path}."
                            )
                        }],
                        "isError": false
                    });
                }
                ScreenshotLoad::Missing(message) => {
                    return tool_error(&format!("{message} The screenshot is saved at {path}."));
                }
            }
        }
    }
    let text = match result {
        Value::String(text) => text,
        other => serde_json::to_string_pretty(&other).unwrap_or_else(|_| "{}".into()),
    };
    json!({
        "content": [{"type": "text", "text": text}],
        "isError": false
    })
}

enum CallOutcome {
    Result(Value),
    ProtocolError { code: i64, message: String },
    Disconnected(String),
}

fn handle_tool_call<T: ToolTransport>(transport: &mut T, params: &Value) -> CallOutcome {
    let Some(object) = params.as_object() else {
        return CallOutcome::ProtocolError {
            code: -32602,
            message: "Invalid params: expected an object.".into(),
        };
    };
    let Some(name) = object.get("name").and_then(Value::as_str) else {
        return CallOutcome::ProtocolError {
            code: -32602,
            message: "Invalid params: tool name is required.".into(),
        };
    };
    let Some(tool) = parse_tool_name(name) else {
        return CallOutcome::ProtocolError {
            code: -32602,
            message: format!("Unknown tool: {name}"),
        };
    };
    let arguments = match object.get("arguments") {
        None | Some(Value::Null) => json!({}),
        Some(value) if value.is_object() => value.clone(),
        Some(_) => {
            return CallOutcome::ProtocolError {
                code: -32602,
                message: "Invalid params: arguments must be an object.".into(),
            }
        }
    };
    if !transport.scopes().allows(tool.required_scope()) {
        return CallOutcome::Result(tool_error(&format!(
            "This MCP token does not allow the '{}' tool.",
            tool.as_str()
        )));
    }
    match transport.call(tool, arguments) {
        Ok(result) => CallOutcome::Result(render_tool_result(tool, result)),
        Err(BridgeCallError::Server(error)) => CallOutcome::Result(tool_error(&error.message)),
        Err(BridgeCallError::Request(message)) => CallOutcome::Result(tool_error(&message)),
        Err(BridgeCallError::Disconnected(message)) => CallOutcome::Disconnected(message),
    }
}

fn negotiate_version(params: &Value) -> String {
    let requested = params.get("protocolVersion").and_then(Value::as_str);
    match requested {
        Some(version) if SUPPORTED_MCP_PROTOCOL_VERSIONS.contains(&version) => version.to_string(),
        _ => LATEST_MCP_PROTOCOL_VERSION.to_string(),
    }
}

fn initialize_result(params: &Value, version: &str) -> Value {
    json!({
        "protocolVersion": negotiate_version(params),
        "capabilities": {
            "tools": {
                "listChanged": false
            }
        },
        "serverInfo": {
            "name": "lazyscreenrecorder",
            "version": version
        },
        "instructions": "Local-only control of LazyScreenRecorder. It captures the operating system and cannot select browser tabs; use browser automation to select a tab, then capture its window. Tool access is limited by the token scopes approved in LazyScreenRecorder."
    })
}

fn write_result<W: Write>(output: &mut W, id: Value, result: Value) -> io::Result<()> {
    let mut bytes = serde_json::to_vec(&json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": result
    }))
    .unwrap_or_else(|_| b"{}".to_vec());
    if bytes.len() > MAX_MCP_OUTPUT_BYTES {
        bytes = serde_json::to_vec(&json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": {
                "code": -32603,
                "message": "Response exceeds the maximum size."
            }
        }))
        .unwrap_or_else(|_| b"{}".to_vec());
    }
    bytes.push(b'\n');
    output.write_all(&bytes)?;
    output.flush()
}

fn write_error<W: Write>(output: &mut W, id: Value, code: i64, message: &str) -> io::Result<()> {
    let bytes = serde_json::to_vec(&json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": {
            "code": code,
            "message": message
        }
    }))
    .unwrap_or_else(|_| b"{}".to_vec());
    output.write_all(&bytes)?;
    output.write_all(b"\n")?;
    output.flush()
}

enum LineOutcome {
    Line(Vec<u8>),
    TooLong,
    Eof,
}

fn read_limited_line<R: BufRead>(reader: &mut R, max: usize) -> io::Result<LineOutcome> {
    let mut buffer = Vec::new();
    let mut too_long = false;
    loop {
        let available = reader.fill_buf()?;
        if available.is_empty() {
            if buffer.is_empty() && !too_long {
                return Ok(LineOutcome::Eof);
            }
            break;
        }
        if let Some(pos) = available.iter().position(|byte| *byte == b'\n') {
            if !too_long {
                if buffer.len() + pos > max {
                    too_long = true;
                } else {
                    buffer.extend_from_slice(&available[..pos]);
                }
            }
            reader.consume(pos + 1);
            break;
        }
        let len = available.len();
        if !too_long {
            if buffer.len() + len > max {
                too_long = true;
            } else {
                buffer.extend_from_slice(available);
            }
        }
        reader.consume(len);
    }
    if too_long {
        Ok(LineOutcome::TooLong)
    } else {
        if buffer.last() == Some(&b'\r') {
            buffer.pop();
        }
        Ok(LineOutcome::Line(buffer))
    }
}

pub(crate) fn serve_mcp_stdio<R: BufRead, W: Write, T: ToolTransport>(
    mut input: R,
    output: &mut W,
    transport: &mut T,
    version: &str,
) -> io::Result<ServeOutcome> {
    let mut initialized = false;
    loop {
        let line = match read_limited_line(&mut input, MAX_MCP_STDIO_LINE_BYTES)? {
            LineOutcome::Eof => return Ok(ServeOutcome::ClientClosed),
            LineOutcome::TooLong => {
                write_error(&mut *output, Value::Null, -32600, "Message too large.")?;
                continue;
            }
            LineOutcome::Line(bytes) => bytes,
        };
        if line.iter().all(|byte| byte.is_ascii_whitespace()) {
            continue;
        }
        let value: Value = match serde_json::from_slice(&line) {
            Ok(value) => value,
            Err(_) => {
                write_error(&mut *output, Value::Null, -32700, "Parse error")?;
                continue;
            }
        };
        let Some(object) = value.as_object() else {
            write_error(&mut *output, Value::Null, -32600, "Invalid Request")?;
            continue;
        };
        let id_present = object.contains_key("id");
        let id = object.get("id").cloned();
        if let Some(id_value) = &id {
            if !(id_value.is_string() || id_value.is_number() || id_value.is_null()) {
                write_error(&mut *output, Value::Null, -32600, "Invalid Request")?;
                continue;
            }
        }
        if object.get("jsonrpc").and_then(Value::as_str) != Some("2.0") {
            if id_present {
                write_error(
                    &mut *output,
                    id.unwrap_or(Value::Null),
                    -32600,
                    "Invalid Request",
                )?;
            }
            continue;
        }
        let Some(method) = object.get("method").and_then(Value::as_str) else {
            if id_present {
                write_error(
                    &mut *output,
                    id.unwrap_or(Value::Null),
                    -32600,
                    "Invalid Request",
                )?;
            }
            continue;
        };
        if !id_present {
            continue;
        }
        let id = id.unwrap_or(Value::Null);
        let params = object.get("params").cloned().unwrap_or(Value::Null);
        match method {
            "initialize" => {
                let result = initialize_result(&params, version);
                initialized = true;
                write_result(&mut *output, id, result)?;
            }
            "ping" => {
                write_result(&mut *output, id, json!({}))?;
            }
            "tools/list" => {
                if !initialized {
                    write_error(&mut *output, id, -32002, "Server not initialized")?;
                    continue;
                }
                write_result(
                    &mut *output,
                    id,
                    json!({"tools": visible_tools(transport.scopes())}),
                )?;
            }
            "tools/call" => {
                if !initialized {
                    write_error(&mut *output, id, -32002, "Server not initialized")?;
                    continue;
                }
                match handle_tool_call(transport, &params) {
                    CallOutcome::Result(result) => {
                        write_result(&mut *output, id, result)?;
                    }
                    CallOutcome::ProtocolError { code, message } => {
                        write_error(&mut *output, id, code, &message)?;
                    }
                    CallOutcome::Disconnected(message) => {
                        write_result(&mut *output, id, tool_error(&message))?;
                        return Ok(ServeOutcome::Disconnected(message));
                    }
                }
            }
            _ => {
                write_error(
                    &mut *output,
                    id,
                    -32601,
                    &format!("Method not found: {method}"),
                )?;
            }
        }
    }
}

fn run_bridge_inner() -> Result<ServeOutcome, BridgeError> {
    let token = resolve_token_from_env()?;
    let socket_path =
        default_socket_path().map_err(|err| BridgeError::Protocol(err.to_string()))?;
    let mut transport = LocalTransport::connect(&socket_path, &token)?;
    drop(token);
    let stdin = io::stdin();
    let stdout = io::stdout();
    let input = stdin.lock();
    let mut output = stdout.lock();
    Ok(serve_mcp_stdio(
        input,
        &mut output,
        &mut transport,
        env!("CARGO_PKG_VERSION"),
    )?)
}

pub fn run_bridge() -> i32 {
    match run_bridge_inner() {
        Ok(ServeOutcome::ClientClosed) => 0,
        Ok(ServeOutcome::Disconnected(message)) => {
            eprintln!("{message}");
            2
        }
        Err(err) => {
            eprintln!("{err}");
            1
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct MockTransport {
        scopes: TokenScopes,
        calls: Vec<(ToolName, Value)>,
        next_result: Option<Result<Value, BridgeCallError>>,
    }

    impl MockTransport {
        fn new(scopes: TokenScopes) -> Self {
            Self {
                scopes,
                calls: Vec::new(),
                next_result: None,
            }
        }
    }

    impl ToolTransport for MockTransport {
        fn scopes(&self) -> TokenScopes {
            self.scopes
        }

        fn call(&mut self, tool: ToolName, arguments: Value) -> Result<Value, BridgeCallError> {
            self.calls.push((tool, arguments));
            if let Some(result) = self.next_result.take() {
                return result;
            }
            Ok(json!({"tool": tool.as_str()}))
        }
    }

    fn parse_lines(output: &[u8]) -> Vec<Value> {
        String::from_utf8(output.to_vec())
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    }

    fn run_session(input: &str, transport: &mut MockTransport) -> (Vec<Value>, ServeOutcome) {
        let mut output = Vec::new();
        let outcome = serve_mcp_stdio(
            std::io::Cursor::new(input.as_bytes()),
            &mut output,
            transport,
            "0.3.3",
        )
        .unwrap();
        (parse_lines(&output), outcome)
    }

    #[test]
    fn base64_encoder_matches_known_vectors() {
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(base64_encode(b"hello"), "aGVsbG8=");
        assert_eq!(base64_encode(&[0, 255, 1, 2]), "AP8BAg==".to_string());
    }

    #[test]
    fn token_file_requires_private_regular_file_and_valid_format() {
        use std::sync::atomic::{AtomicU64, Ordering};
        static SEQ: AtomicU64 = AtomicU64::new(1);
        let dir = std::env::temp_dir().join(format!(
            "lsr_bridge_token_test_{}_{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let token = format!("lsrmcp_{}", "a".repeat(64));

        let good = dir.join("token");
        std::fs::write(&good, &token).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&good, std::fs::Permissions::from_mode(0o600)).unwrap();
        }
        let loaded = read_token_file(&good).unwrap();
        assert_eq!(loaded.expose(), token);

        let open = dir.join("open-token");
        std::fs::write(&open, &token).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&open, std::fs::Permissions::from_mode(0o644)).unwrap();
            assert!(matches!(
                read_token_file(&open),
                Err(BridgeError::TokenFile(_))
            ));
        }

        let bad = dir.join("bad");
        std::fs::write(&bad, "not-a-token").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&bad, std::fs::Permissions::from_mode(0o600)).unwrap();
        }
        assert!(matches!(
            read_token_file(&bad),
            Err(BridgeError::InvalidToken)
        ));

        #[cfg(unix)]
        {
            let link = dir.join("link");
            std::os::unix::fs::symlink(&good, &link).unwrap();
            assert!(matches!(
                read_token_file(&link),
                Err(BridgeError::TokenFile(_))
            ));
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn token_resolution_prefers_file_and_validates_env() {
        let token = format!("lsrmcp_{}", "b".repeat(64));
        let dir = std::env::temp_dir().join(format!("lsr_bridge_resolve_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("token");
        std::fs::write(&file, &token).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o600)).unwrap();
        }
        let loaded = resolve_token_values(
            Some(file.clone().into_os_string()),
            Some(OsString::from("ignored")),
        )
        .unwrap();
        assert_eq!(loaded.expose(), token);

        let env_token =
            resolve_token_values(None, Some(OsString::from(format!(" {token}\n")))).unwrap();
        assert_eq!(env_token.expose(), token);
        assert!(matches!(
            resolve_token_values(None, Some(OsString::from("bad"))),
            Err(BridgeError::InvalidToken)
        ));
        assert!(matches!(
            resolve_token_values(None, None),
            Err(BridgeError::MissingToken)
        ));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn session_initializes_lists_scoped_tools_and_calls_tools() {
        let mut transport = MockTransport::new(TokenScopes::standard());
        let input = concat!(
            "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\",\"params\":{\"protocolVersion\":\"2024-11-05\"}}\n",
            "{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\"}\n",
            "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/list\",\"params\":{}}\n",
            "{\"jsonrpc\":\"2.0\",\"id\":3,\"method\":\"tools/call\",\"params\":{\"name\":\"get_status\",\"arguments\":{}}}\n",
            "{\"jsonrpc\":\"2.0\",\"id\":4,\"method\":\"ping\"}\n",
            "{\"jsonrpc\":\"2.0\",\"id\":5,\"method\":\"unknown/method\"}\n"
        );
        let (messages, outcome) = run_session(input, &mut transport);
        assert!(matches!(outcome, ServeOutcome::ClientClosed));
        assert_eq!(messages.len(), 5);
        assert_eq!(messages[0]["result"]["protocolVersion"], "2024-11-05");
        let tools = messages[1]["result"]["tools"].as_array().unwrap();
        let names: Vec<&str> = tools
            .iter()
            .map(|tool| tool["name"].as_str().unwrap())
            .collect();
        assert!(names.contains(&"take_screenshot"));
        assert!(names.contains(&"start_recording"));
        assert!(names.contains(&"get_recording_state"));
        assert!(!names.contains(&"made_up"));
        assert_eq!(messages[2]["result"]["isError"], false);
        assert_eq!(messages[2]["result"]["content"][0]["type"], "text");
        assert_eq!(transport.calls.len(), 1);
        assert_eq!(transport.calls[0].0, ToolName::GetStatus);
        assert_eq!(messages[3]["result"], json!({}));
        assert_eq!(messages[4]["error"]["code"], -32601);
    }

    #[test]
    fn scoped_tool_list_and_scope_denial_work_without_forwarding() {
        let mut transport = MockTransport::new(TokenScopes::read_only());
        let input = concat!(
            "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\",\"params\":{\"protocolVersion\":\"2025-06-18\"}}\n",
            "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/list\"}\n",
            "{\"jsonrpc\":\"2.0\",\"id\":3,\"method\":\"tools/call\",\"params\":{\"name\":\"take_screenshot\",\"arguments\":{\"target\":{\"kind\":\"display\",\"display_id\":1}}}}\n",
            "{\"jsonrpc\":\"2.0\",\"id\":4,\"method\":\"tools/call\",\"params\":{\"name\":\"get_status\",\"arguments\":{}}}\n"
        );
        let (messages, _) = run_session(input, &mut transport);
        let tools = messages[1]["result"]["tools"].as_array().unwrap();
        let names: Vec<&str> = tools
            .iter()
            .map(|tool| tool["name"].as_str().unwrap())
            .collect();
        assert_eq!(
            names,
            vec![
                "get_status",
                "list_displays",
                "list_windows",
                "list_audio_inputs",
                "get_recording_state"
            ]
        );
        assert_eq!(messages[2]["result"]["isError"], true);
        let denial = messages[2]["result"]["content"][0]["text"]
            .as_str()
            .unwrap();
        assert!(denial.contains("does not allow"));
        assert_eq!(messages[3]["result"]["isError"], false);
        assert_eq!(transport.calls.len(), 1);
        assert_eq!(transport.calls[0].0, ToolName::GetStatus);
    }

    #[test]
    fn screenshot_result_returns_image_and_metadata_content() {
        let dir =
            std::env::temp_dir().join(format!("lsr_bridge_screenshot_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let png_path = dir.join("shot.png");
        let bytes = b"\x89PNG\r\n\x1a\nfake";
        std::fs::write(&png_path, bytes).unwrap();
        let mut transport = MockTransport::new(TokenScopes::standard());
        transport.next_result = Some(Ok(json!({
            "path": png_path.display().to_string(),
            "width": 4,
            "height": 3,
            "scale_factor": 2.0,
            "display_id": 1,
            "mime_type": "image/png"
        })));
        let input = concat!(
            "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\",\"params\":{\"protocolVersion\":\"2025-06-18\"}}\n",
            "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"take_screenshot\",\"arguments\":{\"target\":{\"kind\":\"display\",\"display_id\":1}}}}\n"
        );
        let (messages, _) = run_session(input, &mut transport);
        let content = messages[1]["result"]["content"].as_array().unwrap();
        assert_eq!(content[0]["type"], "image");
        assert_eq!(content[0]["mimeType"], "image/png");
        assert_eq!(content[0]["data"].as_str().unwrap(), base64_encode(bytes));
        assert_eq!(content[1]["type"], "text");
        assert!(content[1]["text"].as_str().unwrap().contains("shot.png"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn server_errors_become_tool_errors_and_disconnect_ends_session() {
        let mut transport = MockTransport::new(TokenScopes::standard());
        transport.next_result = Some(Err(BridgeCallError::Server(IpcError {
            code: IpcErrorCode::Forbidden,
            message: "This token does not allow that tool.".into(),
        })));
        let input = concat!(
            "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\",\"params\":{\"protocolVersion\":\"2025-06-18\"}}\n",
            "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"get_status\"}}\n"
        );
        let (messages, outcome) = run_session(input, &mut transport);
        assert!(matches!(outcome, ServeOutcome::ClientClosed));
        assert_eq!(messages[1]["result"]["isError"], true);
        assert_eq!(
            messages[1]["result"]["content"][0]["text"],
            "This token does not allow that tool."
        );

        let mut transport = MockTransport::new(TokenScopes::standard());
        transport.next_result = Some(Err(BridgeCallError::Disconnected(
            "Connection closed".into(),
        )));
        let input = concat!(
            "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\",\"params\":{\"protocolVersion\":\"2025-06-18\"}}\n",
            "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"get_status\"}}\n",
            "{\"jsonrpc\":\"2.0\",\"id\":3,\"method\":\"ping\"}\n"
        );
        let (messages, outcome) = run_session(input, &mut transport);
        assert!(matches!(outcome, ServeOutcome::Disconnected(_)));
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[1]["result"]["isError"], true);
    }

    #[test]
    fn malformed_oversized_and_uninitialized_requests_are_rejected() {
        let mut transport = MockTransport::new(TokenScopes::standard());
        let too_long = "x".repeat(MAX_MCP_STDIO_LINE_BYTES + 5);
        let input = format!(
            "{too_long}\nnot json\n{{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/list\"}}\n{{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"ping\"}}\n{{\"jsonrpc\":\"2.0\",\"id\":3,\"method\":\"tools/call\",\"params\":{{\"name\":\"nope\"}}}}\n"
        );
        let (messages, _) = run_session(&input, &mut transport);
        assert_eq!(messages[0]["error"]["code"], -32600);
        assert_eq!(messages[1]["error"]["code"], -32700);
        assert_eq!(messages[2]["error"]["code"], -32002);
        assert_eq!(messages[3]["result"], json!({}));
        assert_eq!(messages[4]["error"]["code"], -32002);
    }

    #[test]
    fn unknown_tools_and_bad_params_return_jsonrpc_errors() {
        let mut transport = MockTransport::new(TokenScopes::standard());
        let input = concat!(
            "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\",\"params\":{}}\n",
            "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"nope\"}}\n",
            "{\"jsonrpc\":\"2.0\",\"id\":3,\"method\":\"tools/call\",\"params\":{\"name\":\"get_status\",\"arguments\":[]}}\n",
            "{\"jsonrpc\":\"2.0\",\"id\":4,\"method\":\"tools/call\",\"params\":{}}\n"
        );
        let (messages, _) = run_session(input, &mut transport);
        assert_eq!(
            messages[0]["result"]["protocolVersion"],
            LATEST_MCP_PROTOCOL_VERSION
        );
        assert_eq!(messages[1]["error"]["code"], -32602);
        assert_eq!(messages[2]["error"]["code"], -32602);
        assert_eq!(messages[3]["error"]["code"], -32602);
    }

    #[cfg(unix)]
    #[test]
    fn unix_transport_connects_to_local_server_and_forwards_calls() {
        use crate::peer::{PeerError, PeerIdentity, PeerVerifier};
        use crate::runtime::McpRuntime;
        use crate::server::{
            ControlServer, ServerConfig, ToolCallContext, ToolExecutionError, ToolExecutor,
        };
        use crate::token::CreateTokenParams;
        use std::sync::atomic::{AtomicU64, Ordering};
        use std::sync::{Arc, Mutex};

        static SEQ: AtomicU64 = AtomicU64::new(1);
        struct TestVerifier {
            peer: PeerIdentity,
        }
        impl PeerVerifier for TestVerifier {
            fn verify(
                &self,
                _stream: &crate::transport::LocalStream,
            ) -> Result<PeerIdentity, PeerError> {
                Ok(self.peer.clone())
            }
        }
        struct TestExecutor {
            called: Mutex<Vec<ToolName>>,
        }
        impl ToolExecutor for TestExecutor {
            fn execute(
                &self,
                _context: &ToolCallContext,
                tool: ToolName,
                _arguments: crate::protocol::ToolArguments,
            ) -> Result<Value, ToolExecutionError> {
                self.called.lock().unwrap().push(tool);
                Ok(json!({"ok": true, "tool": tool.as_str()}))
            }
            fn cancel_token(&self, _token_id: &str) {}
            fn cancel_all(&self) {}
        }

        let dir = std::env::temp_dir().join(format!(
            "lsr_bridge_ipc_{}_{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        let socket = dir.join("mcp.sock");
        let peer = PeerIdentity {
            uid: unsafe { libc::geteuid() },
            pid: std::process::id(),
            bridge_path: "/tmp/lsr-mcp".into(),
            bridge_identifier: Some("lsr-mcp".into()),
            bridge_requirement: Some("identifier \"lsr-mcp\"".into()),
            parent_name: Some("Test".into()),
            parent_identifier: Some("test".into()),
        };
        let mut runtime = McpRuntime::in_memory();
        runtime.enable();
        let created = runtime
            .create_token(CreateTokenParams {
                label: "Bridge".into(),
                scopes: TokenScopes::standard(),
                persistent: false,
                ttl_seconds: None,
            })
            .unwrap();
        runtime
            .approve_client_for_token(&created.metadata.id, &peer)
            .unwrap();
        let runtime = Arc::new(Mutex::new(runtime));
        let executor = Arc::new(TestExecutor {
            called: Mutex::new(Vec::new()),
        });
        let handle = ControlServer::start(
            ServerConfig::new(socket.clone()),
            Arc::clone(&runtime),
            executor.clone(),
            Arc::new(TestVerifier { peer }),
            None,
        )
        .unwrap();
        let token = SecretToken::new(created.token);
        let mut transport = LocalTransport::connect(&socket, &token).unwrap();
        let input = concat!(
            "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\",\"params\":{\"protocolVersion\":\"2025-06-18\"}}\n",
            "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"get_status\",\"arguments\":{}}}\n"
        );
        let mut output = Vec::new();
        let outcome = serve_mcp_stdio(
            std::io::Cursor::new(input.as_bytes()),
            &mut output,
            &mut transport,
            "0.3.3",
        )
        .unwrap();
        assert!(matches!(outcome, ServeOutcome::ClientClosed));
        let messages = parse_lines(&output);
        assert_eq!(messages[1]["result"]["isError"], false);
        assert!(messages[1]["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("get_status"));
        assert_eq!(
            executor.called.lock().unwrap().as_slice(),
            &[ToolName::GetStatus]
        );
        drop(transport);
        handle.stop();
        let _ = std::fs::remove_dir_all(&dir);
    }
}
