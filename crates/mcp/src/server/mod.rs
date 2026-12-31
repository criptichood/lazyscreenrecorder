use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::audit::AuditEntry;
pub use crate::audit::MAX_AUDIT_ENTRIES;
use crate::peer::PeerIdentity;
use crate::protocol::{IpcErrorCode, TokenScopes, ToolArguments, ToolName};

mod approval;
#[cfg(any(unix, windows))]
mod connection;
mod dispatch;
mod rate_limit;
#[cfg(test)]
mod tests;

pub const DEFAULT_MAX_CONNECTIONS: usize = 16;
pub const DEFAULT_MAX_CONNECTIONS_PER_TOKEN: usize = 4;
pub const DEFAULT_MAX_PENDING_APPROVALS: usize = 16;
pub const DEFAULT_RATE_LIMIT_REQUESTS: u32 = 20;
pub const DEFAULT_RATE_LIMIT_WINDOW_SECS: u64 = 1;
pub const DEFAULT_APPROVAL_TIMEOUT_SECS: u64 = 60;
pub const DEFAULT_REQUEST_TIMEOUT_SECS: u64 = 30;
pub const DEFAULT_HELLO_TIMEOUT_SECS: u64 = 5;

#[derive(Debug, Error)]
pub enum ServerError {
    #[error("local MCP server is already running")]
    AlreadyRunning,
    #[error("unsafe MCP socket path: {0}")]
    UnsafeSocketPath(String),
    #[error("local MCP server is not supported on this platform")]
    UnsupportedPlatform,
    #[error("local MCP server state is unavailable")]
    StateUnavailable,
    #[error("i/o error: {0}")]
    Io(#[from] std::io::Error),
}

#[derive(Debug, Clone)]
pub struct ServerConfig {
    pub socket_path: PathBuf,
    pub max_connections: usize,
    pub max_connections_per_token: usize,
    pub max_pending_approvals: usize,
    pub rate_limit_requests: u32,
    pub rate_limit_window: Duration,
    pub approval_timeout: Duration,
    pub request_timeout: Duration,
    pub hello_timeout: Duration,
}

impl ServerConfig {
    pub fn new(socket_path: impl Into<PathBuf>) -> Self {
        Self {
            socket_path: socket_path.into(),
            max_connections: DEFAULT_MAX_CONNECTIONS,
            max_connections_per_token: DEFAULT_MAX_CONNECTIONS_PER_TOKEN,
            max_pending_approvals: DEFAULT_MAX_PENDING_APPROVALS,
            rate_limit_requests: DEFAULT_RATE_LIMIT_REQUESTS,
            rate_limit_window: Duration::from_secs(DEFAULT_RATE_LIMIT_WINDOW_SECS),
            approval_timeout: Duration::from_secs(DEFAULT_APPROVAL_TIMEOUT_SECS),
            request_timeout: Duration::from_secs(DEFAULT_REQUEST_TIMEOUT_SECS),
            hello_timeout: Duration::from_secs(DEFAULT_HELLO_TIMEOUT_SECS),
        }
    }
}

#[derive(Debug, Clone)]
pub struct Cancellation {
    flag: Arc<AtomicBool>,
}

impl Default for Cancellation {
    fn default() -> Self {
        Self::new()
    }
}

impl Cancellation {
    pub fn new() -> Self {
        Self {
            flag: Arc::new(AtomicBool::new(false)),
        }
    }

    pub fn cancel(&self) {
        self.flag.store(true, Ordering::SeqCst);
    }

    pub fn is_cancelled(&self) -> bool {
        self.flag.load(Ordering::SeqCst)
    }
}

#[derive(Debug, Clone)]
pub struct ToolCallContext {
    pub session_id: String,
    pub token_id: String,
    pub token_label: String,
    pub scopes: TokenScopes,
    pub cancellation: Cancellation,
}

#[derive(Debug, Error)]
pub enum ToolExecutionError {
    #[error("{0}")]
    InvalidRequest(String),
    #[error("{0}")]
    Forbidden(String),
    #[error("{0}")]
    Conflict(String),
    #[error("{0}")]
    NotFound(String),
    #[error("{0}")]
    PermissionDenied(String),
    #[error("{0}")]
    Internal(String),
}

impl ToolExecutionError {
    pub fn code(&self) -> IpcErrorCode {
        match self {
            ToolExecutionError::InvalidRequest(_) => IpcErrorCode::InvalidRequest,
            ToolExecutionError::Forbidden(_) => IpcErrorCode::Forbidden,
            ToolExecutionError::Conflict(_) => IpcErrorCode::Conflict,
            ToolExecutionError::NotFound(_) => IpcErrorCode::NotFound,
            ToolExecutionError::PermissionDenied(_) => IpcErrorCode::PermissionDenied,
            ToolExecutionError::Internal(_) => IpcErrorCode::Internal,
        }
    }

    pub fn message(&self) -> &str {
        match self {
            ToolExecutionError::InvalidRequest(message)
            | ToolExecutionError::Forbidden(message)
            | ToolExecutionError::Conflict(message)
            | ToolExecutionError::NotFound(message)
            | ToolExecutionError::PermissionDenied(message)
            | ToolExecutionError::Internal(message) => message,
        }
    }
}

pub trait ToolExecutor: Send + Sync {
    fn execute(
        &self,
        context: &ToolCallContext,
        tool: ToolName,
        arguments: ToolArguments,
    ) -> Result<serde_json::Value, ToolExecutionError>;

    fn cancel_token(&self, token_id: &str);

    fn cancel_all(&self);
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PendingApprovalInfo {
    pub id: u64,
    pub token_id: String,
    pub token_label: String,
    pub peer: PeerIdentity,
    pub requested_at: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ServerStatus {
    pub running: bool,
    pub socket_path: Option<String>,
    pub active_sessions: usize,
    pub pending_approvals: usize,
    pub connected_labels: Vec<String>,
}

pub struct ControlServer;

pub struct ServerHandle {
    socket_path: PathBuf,
    #[cfg(any(unix, windows))]
    shared: Arc<connection::Shared>,
    #[cfg(any(unix, windows))]
    listener: std::sync::Mutex<Option<std::thread::JoinHandle<()>>>,
}

impl ServerHandle {
    pub fn socket_path(&self) -> &std::path::Path {
        &self.socket_path
    }

    pub fn is_running(&self) -> bool {
        #[cfg(any(unix, windows))]
        {
            self.shared.running.load(Ordering::SeqCst)
        }
        #[cfg(not(any(unix, windows)))]
        {
            false
        }
    }

    pub fn stop(&self) {
        #[cfg(any(unix, windows))]
        {
            connection::stop(self);
        }
    }

    pub fn kick_token(&self, token_id: &str) {
        #[cfg(any(unix, windows))]
        {
            connection::kick_token(&self.shared, token_id);
        }
        #[cfg(not(any(unix, windows)))]
        {
            let _ = token_id;
        }
    }

    pub fn kick_all(&self) {
        #[cfg(any(unix, windows))]
        {
            connection::kick_all(&self.shared);
        }
    }

    pub fn pending_approvals(&self) -> Vec<PendingApprovalInfo> {
        #[cfg(any(unix, windows))]
        {
            self.shared.approvals.pending_infos()
        }
        #[cfg(not(any(unix, windows)))]
        {
            Vec::new()
        }
    }

    pub fn resolve_approval(&self, id: u64, approve: bool) -> bool {
        #[cfg(any(unix, windows))]
        {
            let resolved = self.shared.approvals.resolve(id, approve);
            if resolved {
                self.shared.notify_change();
            }
            resolved
        }
        #[cfg(not(any(unix, windows)))]
        {
            let _ = (id, approve);
            false
        }
    }

    pub fn audit_entries(&self) -> Vec<AuditEntry> {
        #[cfg(any(unix, windows))]
        {
            self.shared
                .audit
                .lock()
                .map(|audit| audit.entries())
                .unwrap_or_default()
        }
        #[cfg(not(any(unix, windows)))]
        {
            Vec::new()
        }
    }

    pub fn clear_audit(&self) {
        #[cfg(any(unix, windows))]
        {
            if let Ok(mut audit) = self.shared.audit.lock() {
                audit.clear();
            }
            self.shared.notify_change();
        }
    }

    pub fn active_session_count(&self) -> usize {
        #[cfg(any(unix, windows))]
        {
            connection::active_session_count(&self.shared)
        }
        #[cfg(not(any(unix, windows)))]
        {
            0
        }
    }

    pub fn status(&self) -> ServerStatus {
        #[cfg(any(unix, windows))]
        let connected_labels = connection::connected_labels(&self.shared);
        #[cfg(not(any(unix, windows)))]
        let connected_labels = Vec::new();
        ServerStatus {
            running: self.is_running(),
            socket_path: Some(crate::endpoint_display(&self.socket_path)),
            active_sessions: self.active_session_count(),
            pending_approvals: self.pending_approvals().len(),
            connected_labels,
        }
    }
}

impl Drop for ServerHandle {
    fn drop(&mut self) {
        self.stop();
    }
}

impl ControlServer {
    #[cfg(any(unix, windows))]
    pub fn start(
        config: ServerConfig,
        runtime: Arc<std::sync::Mutex<crate::runtime::McpRuntime>>,
        executor: Arc<dyn ToolExecutor>,
        verifier: Arc<dyn crate::peer::PeerVerifier>,
        on_change: Option<Arc<dyn Fn() + Send + Sync>>,
    ) -> Result<ServerHandle, ServerError> {
        connection::start(config, runtime, executor, verifier, on_change)
    }
}

pub fn cleanup_stale_socket(socket_path: &std::path::Path) -> Result<bool, ServerError> {
    #[cfg(any(unix, windows))]
    {
        connection::cleanup_stale_socket(socket_path)
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = socket_path;
        Ok(false)
    }
}
