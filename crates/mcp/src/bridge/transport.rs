use std::ffi::OsString;
use std::fmt;
use std::io::{self, Write};
use std::path::Path;

use serde_json::Value;

use crate::protocol::{
    IpcError, IpcErrorCode, IpcHelloResponse, IpcRequest, IpcResponse, TokenScopes, ToolName,
    IPC_PROTOCOL_VERSION,
};
use crate::token::{is_valid_token_format, zeroize_bytes, zeroize_string};

use super::{BridgeCallError, BridgeError};

const MAX_TOKEN_FILE_BYTES: u64 = 4096;

pub(crate) trait ToolTransport {
    fn scopes(&self) -> TokenScopes;
    fn call(&mut self, tool: ToolName, arguments: Value) -> Result<Value, BridgeCallError>;
}

pub(crate) enum SecretToken {
    Value(String),
}

impl SecretToken {
    pub(super) fn new(value: String) -> Self {
        Self::Value(value)
    }

    pub(super) fn expose(&self) -> &str {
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

pub(super) fn read_token_file(path: &Path) -> Result<SecretToken, BridgeError> {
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

pub(super) fn resolve_token_values(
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

pub(super) fn resolve_token_from_env() -> Result<SecretToken, BridgeError> {
    resolve_token_values(
        std::env::var_os("LSR_MCP_TOKEN_FILE"),
        std::env::var_os("LSR_MCP_TOKEN"),
    )
}

pub(super) struct LocalTransport {
    stream: crate::transport::LocalStream,
    next_request_id: u64,
    scopes: TokenScopes,
}

impl LocalTransport {
    pub(super) fn connect(socket_path: &Path, token: &SecretToken) -> Result<Self, BridgeError> {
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
