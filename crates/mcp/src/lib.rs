pub mod peer;
pub mod protocol;
pub mod runtime;
pub mod store;
pub mod token;

pub use peer::{evaluate_peer, ApprovedClient, PeerAuthDecision, PeerError, PeerIdentity};
pub use protocol::{
    encode_frame, read_frame, validate_request_id, write_frame, CaptureTarget, EmptyArgs,
    IpcError, IpcErrorCode, IpcRect, IpcRequest, IpcResponse, McpScope, ProtocolError,
    RecordingFraming, StartRecordingArgs, TakeScreenshotArgs, TokenScopes, ToolArguments,
    ToolName, ValidatedToolCall, DEFAULT_MAX_RECORDING_DURATION_SECONDS, IPC_PROTOCOL_VERSION,
    MAX_COUNTDOWN_SECONDS, MAX_IPC_MESSAGE_BYTES, MAX_MIC_DEVICE_ID_CHARS, MAX_RECORDING_DURATION_SECONDS,
    MAX_REGION_DIMENSION, MAX_REQUEST_ID_CHARS,
};
pub use runtime::{McpRuntime, McpStateSnapshot};
pub use store::{default_runtime_dir, default_tokens_path, TokenStore};
pub use token::{
    generate_token, is_valid_token_format, unix_now_secs, AuthenticatedToken, CreateTokenParams,
    CreatedToken, StoredToken, TokenError, TokenMetadata, MAX_LABEL_CHARS, MAX_TTL_SECONDS,
    MIN_TTL_SECONDS, SALT_BYTES, TOKEN_BYTES, TOKEN_HEX_CHARS, TOKEN_PREFIX,
    TOKEN_STORE_SCHEMA_VERSION,
};
