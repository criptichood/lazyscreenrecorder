use std::io::{self, BufRead, Write};

use serde_json::{json, Value};

use crate::protocol::{IpcError, ToolName};
use crate::store::default_socket_path;

mod schemas;
#[cfg(test)]
mod tests;
mod transport;

use schemas::{parse_tool_name, visible_tools};
use transport::{resolve_token_from_env, LocalTransport, ToolTransport};

pub const LATEST_MCP_PROTOCOL_VERSION: &str = "2025-06-18";
pub const SUPPORTED_MCP_PROTOCOL_VERSIONS: [&str; 3] = ["2025-06-18", "2025-03-26", "2024-11-05"];
pub const MAX_MCP_STDIO_LINE_BYTES: usize = 512 * 1024;
pub const MAX_MCP_OUTPUT_BYTES: usize = 48 * 1024 * 1024;
pub const MAX_INLINE_SCREENSHOT_BYTES: u64 = 32 * 1024 * 1024;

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

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum ServeOutcome {
    ClientClosed,
    Disconnected(String),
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
