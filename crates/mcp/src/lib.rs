pub mod audit;
pub mod bridge;
pub mod peer;
pub mod protocol;
pub mod runtime;
pub mod server;
pub mod store;
pub mod token;
mod transport;

pub use audit::{AuditEntry, AuditLog};
pub use bridge::run_bridge;
pub use peer::{evaluate_peer, ApprovedClient, PeerAuthDecision, PeerError, PeerIdentity};
pub use peer::{PeerVerifier, SystemPeerVerifier};
pub use protocol::{
    encode_frame, read_frame, validate_request_id, write_frame, CaptureTarget, ClientHello,
    EmptyArgs, IpcError, IpcErrorCode, IpcHelloResponse, IpcRect, IpcRequest, IpcResponse,
    McpScope, ProtocolError, RecordingFraming, SessionGrant, StartRecordingArgs,
    TakeScreenshotArgs, TokenScopes, ToolArguments, ToolName, ValidatedToolCall,
    DEFAULT_MAX_RECORDING_DURATION_SECONDS, IPC_PROTOCOL_VERSION, MAX_COUNTDOWN_SECONDS,
    MAX_IPC_MESSAGE_BYTES, MAX_MIC_DEVICE_ID_CHARS, MAX_RECORDING_DURATION_SECONDS,
    MAX_REGION_DIMENSION, MAX_REQUEST_ID_CHARS,
};
pub use runtime::{McpRuntime, McpStateSnapshot};
pub use server::{
    cleanup_stale_socket, Cancellation, ControlServer, PendingApprovalInfo, ServerConfig,
    ServerError, ServerHandle, ServerStatus, ToolCallContext, ToolExecutionError, ToolExecutor,
    DEFAULT_APPROVAL_TIMEOUT_SECS, DEFAULT_MAX_CONNECTIONS, DEFAULT_MAX_PENDING_APPROVALS,
    DEFAULT_RATE_LIMIT_REQUESTS, DEFAULT_RATE_LIMIT_WINDOW_SECS, DEFAULT_REQUEST_TIMEOUT_SECS,
    MAX_AUDIT_ENTRIES,
};
pub use store::{default_runtime_dir, default_socket_path, default_tokens_path, TokenStore};
pub use transport::LocalStream;
pub fn endpoint_display(socket_path: &std::path::Path) -> String {
    transport::endpoint_display(socket_path)
}
pub use token::{
    generate_token, is_valid_token_format, unix_now_secs, AuthenticatedToken, CreateTokenParams,
    CreatedToken, StoredToken, TokenError, TokenMetadata, MAX_LABEL_CHARS, MAX_TTL_SECONDS,
    MIN_TTL_SECONDS, SALT_BYTES, TOKEN_BYTES, TOKEN_HEX_CHARS, TOKEN_PREFIX,
    TOKEN_STORE_SCHEMA_VERSION,
};
