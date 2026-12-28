use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::peer::PeerIdentity;
use crate::protocol::{IpcErrorCode, TokenScopes, ToolArguments, ToolName};

pub use crate::audit::MAX_AUDIT_ENTRIES;
use crate::audit::AuditEntry;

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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ApprovalDecision {
    Approved,
    Denied,
    Cancelled,
    TimedOut,
}

struct PendingRecord {
    info: PendingApprovalInfo,
    decision: Option<ApprovalDecision>,
}

struct ApprovalState {
    next_id: u64,
    pending: std::collections::HashMap<u64, PendingRecord>,
}

struct ApprovalBroker {
    state: std::sync::Mutex<ApprovalState>,
    wake: std::sync::Condvar,
}

impl ApprovalBroker {
    fn new() -> Self {
        Self {
            state: std::sync::Mutex::new(ApprovalState {
                next_id: 1,
                pending: std::collections::HashMap::new(),
            }),
            wake: std::sync::Condvar::new(),
        }
    }

    fn request(
        &self,
        token_id: &str,
        token_label: &str,
        peer: &PeerIdentity,
        max_pending: usize,
    ) -> Option<u64> {
        let mut state = self.state.lock().ok()?;
        if state.pending.len() >= max_pending {
            return None;
        }
        let id = state.next_id;
        state.next_id = state.next_id.saturating_add(1);
        state.pending.insert(
            id,
            PendingRecord {
                info: PendingApprovalInfo {
                    id,
                    token_id: token_id.to_string(),
                    token_label: token_label.to_string(),
                    peer: peer.clone(),
                    requested_at: crate::token::unix_now_secs(),
                },
                decision: None,
            },
        );
        Some(id)
    }

    fn wait(&self, id: u64, timeout: Duration) -> ApprovalDecision {
        let deadline = std::time::Instant::now() + timeout;
        let Ok(mut state) = self.state.lock() else {
            return ApprovalDecision::Cancelled;
        };
        loop {
            let decision = state
                .pending
                .get(&id)
                .and_then(|record| record.decision);
            if let Some(decision) = decision {
                state.pending.remove(&id);
                return decision;
            }
            let now = std::time::Instant::now();
            if now >= deadline {
                state.pending.remove(&id);
                return ApprovalDecision::TimedOut;
            }
            let (guard, _) = match self.wake.wait_timeout(state, deadline - now) {
                Ok(result) => result,
                Err(poisoned) => {
                    let mut guard = poisoned.into_inner().0;
                    guard.pending.remove(&id);
                    return ApprovalDecision::Cancelled;
                }
            };
            state = guard;
        }
    }

    fn resolve(&self, id: u64, approve: bool) -> bool {
        let Ok(mut state) = self.state.lock() else {
            return false;
        };
        let Some(record) = state.pending.get_mut(&id) else {
            return false;
        };
        if record.decision.is_some() {
            return false;
        }
        record.decision = Some(if approve {
            ApprovalDecision::Approved
        } else {
            ApprovalDecision::Denied
        });
        self.wake.notify_all();
        true
    }

    fn cancel_token(&self, token_id: &str) {
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        let mut changed = false;
        for record in state.pending.values_mut() {
            if record.info.token_id == token_id
                && record.decision != Some(ApprovalDecision::Cancelled)
            {
                record.decision = Some(ApprovalDecision::Cancelled);
                changed = true;
            }
        }
        if changed {
            self.wake.notify_all();
        }
    }

    fn cancel_all(&self) {
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        let mut changed = false;
        for record in state.pending.values_mut() {
            if record.decision.is_none() {
                record.decision = Some(ApprovalDecision::Cancelled);
                changed = true;
            }
        }
        if changed {
            self.wake.notify_all();
        }
    }

    fn pending_infos(&self) -> Vec<PendingApprovalInfo> {
        let Ok(state) = self.state.lock() else {
            return Vec::new();
        };
        let mut items: Vec<PendingApprovalInfo> = state
            .pending
            .values()
            .filter(|record| record.decision.is_none())
            .map(|record| record.info.clone())
            .collect();
        items.sort_by_key(|info| info.id);
        items
    }

}

struct RateWindow {
    started_ms: u64,
    count: u32,
}

struct RateLimiter {
    limit: u32,
    window_ms: u64,
    windows: std::collections::HashMap<String, RateWindow>,
}

impl RateLimiter {
    fn new(limit: u32, window: Duration) -> Self {
        Self {
            limit: limit.max(1),
            window_ms: window.as_millis().max(1) as u64,
            windows: std::collections::HashMap::new(),
        }
    }

    fn allow(&mut self, token_id: &str, now_ms: u64) -> bool {
        if self.windows.len() > 512 {
            self.windows
                .retain(|_, window| now_ms.saturating_sub(window.started_ms) < self.window_ms);
        }
        let window = self
            .windows
            .entry(token_id.to_string())
            .or_insert(RateWindow {
                started_ms: now_ms,
                count: 0,
            });
        if now_ms.saturating_sub(window.started_ms) >= self.window_ms {
            window.started_ms = now_ms;
            window.count = 0;
        }
        if window.count >= self.limit {
            return false;
        }
        window.count = window.count.saturating_add(1);
        true
    }
}

pub struct ControlServer;

pub struct ServerHandle {
    socket_path: PathBuf,
    #[cfg(any(unix, windows))]
    shared: Arc<local_impl::Shared>,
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
            local_impl::stop(self);
        }
    }

    pub fn kick_token(&self, token_id: &str) {
        #[cfg(any(unix, windows))]
        {
            local_impl::kick_token(&self.shared, token_id);
        }
        #[cfg(not(any(unix, windows)))]
        {
            let _ = token_id;
        }
    }

    pub fn kick_all(&self) {
        #[cfg(any(unix, windows))]
        {
            local_impl::kick_all(&self.shared);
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
            local_impl::active_session_count(&self.shared)
        }
        #[cfg(not(any(unix, windows)))]
        {
            0
        }
    }

    pub fn status(&self) -> ServerStatus {
        #[cfg(any(unix, windows))]
        let connected_labels = local_impl::connected_labels(&self.shared);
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
        local_impl::start(config, runtime, executor, verifier, on_change)
    }
}

pub fn cleanup_stale_socket(socket_path: &std::path::Path) -> Result<bool, ServerError> {
    #[cfg(any(unix, windows))]
    {
        local_impl::cleanup_stale_socket(socket_path)
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = socket_path;
        Ok(false)
    }
}

#[cfg(any(unix, windows))]
mod local_impl {
    use super::{
        describe_call, ApprovalBroker, ApprovalDecision, Cancellation, RateLimiter, ServerConfig,
        ServerError, ServerHandle, ToolCallContext, ToolExecutor,
    };
    use crate::audit::AuditLog;
    use crate::peer::{evaluate_peer, PeerAuthDecision, PeerVerifier};
    use crate::protocol::{
        read_frame, validate_request_id, write_frame, ClientHello, IpcErrorCode, IpcHelloResponse,
        IpcRequest, IpcResponse, ProtocolError, SessionGrant, TokenScopes, ToolArguments, ToolName,
        MAX_IPC_MESSAGE_BYTES,
    };
    use crate::runtime::McpRuntime;
    use std::collections::HashMap;
    use std::io::Read;
    use std::path::Path;
    use crate::transport::{
        bind_listener, remove_listener_endpoint, shutdown_stream, LocalListener, LocalStream,
    };
    #[cfg(unix)]
    use crate::transport::cleanup_stale_endpoint;
    #[cfg(windows)]
    use crate::transport::prepare_listener_path;
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::sync::{mpsc, Arc, Mutex};
    use std::time::{Duration, Instant};

    pub(super) struct ConnectionEntry {
        pub stream: LocalStream,
        pub token_id: Option<String>,
        pub token_label: Option<String>,
        pub session_id: Option<String>,
        pub cancellation: Cancellation,
    }

    pub(super) struct Shared {
        pub config: ServerConfig,
        pub runtime: Arc<Mutex<McpRuntime>>,
        pub executor: Arc<dyn ToolExecutor>,
        pub verifier: Arc<dyn PeerVerifier>,
        pub on_change: Option<Arc<dyn Fn() + Send + Sync>>,
        pub running: AtomicBool,
        next_conn_id: AtomicU64,
        connections: Mutex<HashMap<u64, ConnectionEntry>>,
        pub approvals: ApprovalBroker,
        pub audit: Mutex<AuditLog>,
        rate: Mutex<RateLimiter>,
        started: Instant,
    }

    impl Shared {
        pub fn notify_change(&self) {
            if let Some(callback) = &self.on_change {
                callback();
            }
        }

        fn next_id(&self) -> u64 {
            self.next_conn_id.fetch_add(1, Ordering::SeqCst)
        }

        fn audit_record(
            &self,
            token_label: Option<&str>,
            action: &str,
            target: Option<&str>,
            outcome: &str,
        ) {
            if let Ok(mut audit) = self.audit.lock() {
                audit.record(token_label, action, target, outcome);
            }
            self.notify_change();
        }

        fn now_ms(&self) -> u64 {
            self.started.elapsed().as_millis() as u64
        }

        fn update_connection(
            &self,
            conn_id: u64,
            token_id: &str,
            token_label: &str,
            session_id: String,
        ) {
            if let Ok(mut connections) = self.connections.lock() {
                if let Some(entry) = connections.get_mut(&conn_id) {
                    entry.token_id = Some(token_id.to_string());
                    entry.token_label = Some(token_label.to_string());
                    entry.session_id = Some(session_id);
                }
            }
        }

        fn set_pending_token(&self, conn_id: u64, token_id: &str, token_label: &str) {
            if let Ok(mut connections) = self.connections.lock() {
                if let Some(entry) = connections.get_mut(&conn_id) {
                    entry.token_id = Some(token_id.to_string());
                    entry.token_label = Some(token_label.to_string());
                }
            }
        }
    }

    pub(super) fn start(
        config: ServerConfig,
        runtime: Arc<Mutex<McpRuntime>>,
        executor: Arc<dyn ToolExecutor>,
        verifier: Arc<dyn PeerVerifier>,
        on_change: Option<Arc<dyn Fn() + Send + Sync>>,
    ) -> Result<ServerHandle, ServerError> {
        prepare_socket_path(&config.socket_path)?;
        let listener = bind_listener(&config.socket_path)?;
        #[cfg(unix)]
        if let Err(err) = {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(
                &config.socket_path,
                std::fs::Permissions::from_mode(0o600),
            )
        } {
            let _ = remove_listener_endpoint(&config.socket_path);
            return Err(err.into());
        }
        listener.set_nonblocking(true)?;

        let rate = RateLimiter::new(config.rate_limit_requests, config.rate_limit_window);
        let shared = Arc::new(Shared {
            config: config.clone(),
            runtime,
            executor,
            verifier,
            on_change,
            running: AtomicBool::new(true),
            next_conn_id: AtomicU64::new(1),
            connections: Mutex::new(HashMap::new()),
            approvals: ApprovalBroker::new(),
            audit: Mutex::new(AuditLog::default()),
            rate: Mutex::new(rate),
            started: Instant::now(),
        });
        let listener_shared = Arc::clone(&shared);
        let handle = std::thread::Builder::new()
            .name("lsr-mcp-listener".into())
            .spawn(move || listener_loop(listener_shared, listener))
            .map_err(|err| {
                let _ = remove_listener_endpoint(&config.socket_path);
                ServerError::Io(err)
            })?;
        shared.audit_record(None, "server_started", None, "listening on local socket");
        Ok(ServerHandle {
            socket_path: config.socket_path,
            shared,
            listener: Mutex::new(Some(handle)),
        })
    }

    pub(super) fn cleanup_stale_socket(socket_path: &Path) -> Result<bool, ServerError> {
        #[cfg(unix)]
        {
            cleanup_stale_endpoint(socket_path).map_err(|err| {
                if err.kind() == std::io::ErrorKind::InvalidInput {
                    ServerError::UnsafeSocketPath(err.to_string())
                } else {
                    err.into()
                }
            })
        }
        #[cfg(windows)]
        {
            let _ = socket_path;
            Ok(false)
        }
    }

    fn prepare_socket_path(socket_path: &Path) -> Result<(), ServerError> {
        #[cfg(unix)]
        {
            use std::os::unix::fs::{FileTypeExt, PermissionsExt};
            use std::os::unix::net::UnixStream;
            let parent = socket_path.parent().ok_or_else(|| {
                ServerError::UnsafeSocketPath("socket path has no parent directory".into())
            })?;
            match std::fs::symlink_metadata(parent) {
                Ok(meta) => {
                    if meta.file_type().is_symlink() || !meta.is_dir() {
                        return Err(ServerError::UnsafeSocketPath(
                            "runtime directory is not a real directory".into(),
                        ));
                    }
                    std::fs::set_permissions(parent, std::fs::Permissions::from_mode(0o700))?;
                }
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                    std::fs::create_dir_all(parent)?;
                    std::fs::set_permissions(parent, std::fs::Permissions::from_mode(0o700))?;
                }
                Err(err) => return Err(err.into()),
            }
            match std::fs::symlink_metadata(socket_path) {
                Ok(meta) => {
                    if !meta.file_type().is_socket() {
                        return Err(ServerError::UnsafeSocketPath(
                            "existing path is not a local socket".into(),
                        ));
                    }
                    match UnixStream::connect(socket_path) {
                        Ok(_) => return Err(ServerError::AlreadyRunning),
                        Err(_) => {
                            std::fs::remove_file(socket_path)?;
                        }
                    }
                }
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
                Err(err) => return Err(err.into()),
            }
            Ok(())
        }
        #[cfg(windows)]
        {
            prepare_listener_path(socket_path)?;
            Ok(())
        }
    }

    fn listener_loop(shared: Arc<Shared>, listener: LocalListener) {
        while shared.running.load(Ordering::SeqCst) {
            match listener.accept() {
                Ok((stream, _)) => {
                    let _ = stream.set_nonblocking(false);
                    let conn_id = shared.next_id();
                    let control_stream = match stream.try_clone() {
                        Ok(stream) => stream,
                        Err(_) => continue,
                    };
                    let cancellation = Cancellation::new();
                    let too_many = shared
                        .connections
                        .lock()
                        .map(|connections| connections.len() >= shared.config.max_connections)
                        .unwrap_or(true);
                    if too_many {
                        reject_stream(
                            stream,
                            IpcErrorCode::RateLimited,
                            "Too many active MCP connections.",
                        );
                        shared.audit_record(
                            None,
                            "connection_rejected",
                            None,
                            "connection limit reached",
                        );
                        continue;
                    }
                    if let Ok(mut connections) = shared.connections.lock() {
                        connections.insert(
                            conn_id,
                            ConnectionEntry {
                                stream: control_stream,
                                token_id: None,
                                token_label: None,
                                session_id: None,
                                cancellation: cancellation.clone(),
                            },
                        );
                    } else {
                        continue;
                    }
                    let worker_shared = Arc::clone(&shared);
                    let spawned = std::thread::Builder::new()
                        .name("lsr-mcp-connection".into())
                        .spawn(move || {
                            handle_connection(worker_shared, conn_id, stream, cancellation)
                        });
                    if spawned.is_err() {
                        if let Ok(mut connections) = shared.connections.lock() {
                            if let Some(entry) = connections.remove(&conn_id) {
                                let _ = shutdown_stream(&entry.stream);
                            }
                        }
                    }
                }
                Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(20));
                }
                Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(_) => {
                    if !shared.running.load(Ordering::SeqCst) {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(20));
                }
            }
        }
    }

    fn reject_stream(mut stream: LocalStream, code: IpcErrorCode, message: &str) {
        let _ = stream.set_write_timeout(Some(Duration::from_secs(1)));
        let _ = write_frame(&mut stream, &IpcHelloResponse::error(code, message));
    }

    fn handle_connection(
        shared: Arc<Shared>,
        conn_id: u64,
        mut stream: LocalStream,
        cancellation: Cancellation,
    ) {
        let peer = match shared.verifier.verify(&stream) {
            Ok(peer) => peer,
            Err(err) => {
                shared.audit_record(
                    None,
                    "auth_failed",
                    None,
                    &format!("peer verification failed: {err}"),
                );
                reject_stream(
                    stream,
                    IpcErrorCode::Unauthorized,
                    "Connection rejected: the connecting program could not be verified.",
                );
                cleanup_connection(&shared, conn_id, None);
                return;
            }
        };
        let current_uid = crate::peer::current_user_id();
        if peer.uid != current_uid {
            shared.audit_record(
                None,
                "auth_failed",
                None,
                "peer user mismatch",
            );
            reject_stream(
                stream,
                IpcErrorCode::Unauthorized,
                "Connection rejected: the connecting program belongs to another user.",
            );
            cleanup_connection(&shared, conn_id, None);
            return;
        }

        let _ = stream.set_read_timeout(Some(shared.config.hello_timeout));
        let _ = stream.set_write_timeout(Some(shared.config.request_timeout));
        let hello_value = match read_frame(&mut stream) {
            Ok(Some(value)) => value,
            Ok(None) => {
                cleanup_connection(&shared, conn_id, None);
                return;
            }
            Err(err) => {
                shared.audit_record(
                    None,
                    "auth_failed",
                    None,
                    &format!("invalid hello frame: {err}"),
                );
                let _ = write_frame(
                    &mut stream,
                    &IpcHelloResponse::error(
                        IpcErrorCode::InvalidRequest,
                        "Invalid or oversized connection message.",
                    ),
                );
                cleanup_connection(&shared, conn_id, None);
                return;
            }
        };
        let hello: ClientHello = match serde_json::from_value(hello_value) {
            Ok(hello) => hello,
            Err(_) => {
                shared.audit_record(None, "auth_failed", None, "invalid hello schema");
                let _ = write_frame(
                    &mut stream,
                    &IpcHelloResponse::error(IpcErrorCode::InvalidRequest, "Invalid connection message."),
                );
                cleanup_connection(&shared, conn_id, None);
                return;
            }
        };
        if let Err(err) = hello.validate() {
            shared.audit_record(
                None,
                "auth_failed",
                None,
                &format!("invalid hello protocol: {err}"),
            );
            let _ = write_frame(
                &mut stream,
                &IpcHelloResponse::error(
                    IpcErrorCode::InvalidRequest,
                    "Unsupported or invalid MCP protocol version.",
                ),
            );
            cleanup_connection(&shared, conn_id, None);
            return;
        }

        let authenticated = {
            let mut runtime = match shared.runtime.lock() {
                Ok(runtime) => runtime,
                Err(_) => {
                    let _ = write_frame(
                        &mut stream,
                        &IpcHelloResponse::error(
                            IpcErrorCode::Internal,
                            "Local MCP state is unavailable.",
                        ),
                    );
                    cleanup_connection(&shared, conn_id, None);
                    return;
                }
            };
            if !runtime.enabled() {
                let _ = write_frame(
                    &mut stream,
                    &IpcHelloResponse::error(
                        IpcErrorCode::Disabled,
                        "MCP is disabled in LazyScreenRecorder.",
                    ),
                );
                shared.audit_record(None, "auth_failed", None, "MCP disabled");
                cleanup_connection(&shared, conn_id, None);
                return;
            }
            match runtime.verify_token(&hello.token) {
                Ok(Some(authenticated)) => Ok(authenticated),
                Ok(None) => Err(IpcErrorCode::Unauthorized),
                Err(_) => Err(IpcErrorCode::Internal),
            }
        };
        drop(hello);
        let authenticated = match authenticated {
            Ok(authenticated) => authenticated,
            Err(code) => {
                shared.audit_record(None, "auth_failed", None, "invalid token");
                let message = if code == IpcErrorCode::Unauthorized {
                    "Invalid or expired MCP token."
                } else {
                    "Local MCP state is unavailable."
                };
                let _ = write_frame(&mut stream, &IpcHelloResponse::error(code, message));
                cleanup_connection(&shared, conn_id, None);
                return;
            }
        };

        let token_id = authenticated.token_id.clone();
        let token_label = authenticated.label.clone();
        let scopes: TokenScopes = authenticated.scopes;
        let revision = authenticated.revision;
        shared.set_pending_token(conn_id, &token_id, &token_label);

        let connection_limit_exceeded = shared
            .connections
            .lock()
            .map(|connections| {
                connections
                    .values()
                    .filter(|entry| entry.token_id.as_deref() == Some(token_id.as_str()))
                    .count()
                    > shared.config.max_connections_per_token
            })
            .unwrap_or(true);
        if connection_limit_exceeded {
            shared.audit_record(
                Some(&token_label),
                "connection_rejected",
                None,
                "per-token connection limit reached",
            );
            let _ = write_frame(
                &mut stream,
                &IpcHelloResponse::error(
                    IpcErrorCode::RateLimited,
                    "Too many connections for this token.",
                ),
            );
            cleanup_connection(&shared, conn_id, Some(&token_id));
            return;
        }

        match evaluate_peer(authenticated.approved_client.as_ref(), &peer, current_uid) {
            PeerAuthDecision::Approved => {}
            PeerAuthDecision::Mismatch => {
                shared.audit_record(
                    Some(&token_label),
                    "auth_failed",
                    None,
                    "peer does not match approved client binding",
                );
                let _ = write_frame(
                    &mut stream,
                    &IpcHelloResponse::error(
                        IpcErrorCode::Unauthorized,
                        "This token is not approved for the connecting program.",
                    ),
                );
                cleanup_connection(&shared, conn_id, Some(&token_id));
                return;
            }
            PeerAuthDecision::FirstUseApprovalRequired => {
                let Some(pending_id) = shared.approvals.request(
                    &token_id,
                    &token_label,
                    &peer,
                    shared.config.max_pending_approvals,
                ) else {
                    shared.audit_record(
                        Some(&token_label),
                        "approval_requested",
                        None,
                        "pending approval queue is full",
                    );
                    let _ = write_frame(
                        &mut stream,
                        &IpcHelloResponse::error(
                            IpcErrorCode::RateLimited,
                            "Too many pending connection approvals.",
                        ),
                    );
                    cleanup_connection(&shared, conn_id, Some(&token_id));
                    return;
                };
                shared.audit_record(
                    Some(&token_label),
                    "approval_requested",
                    Some(&peer.bridge_path),
                    "waiting for user approval",
                );
                let decision = shared.approvals.wait(pending_id, shared.config.approval_timeout);
                match decision {
                    ApprovalDecision::Approved => {
                        let approved = {
                            let mut runtime = match shared.runtime.lock() {
                                Ok(runtime) => runtime,
                                Err(_) => {
                                    let _ = write_frame(
                                        &mut stream,
                                        &IpcHelloResponse::error(
                                            IpcErrorCode::Internal,
                                            "Local MCP state is unavailable.",
                                        ),
                                    );
                                    cleanup_connection(&shared, conn_id, Some(&token_id));
                                    return;
                                }
                            };
                            if !runtime.enabled() {
                                Err(IpcErrorCode::Disabled)
                            } else {
                                runtime
                                    .approve_client_for_token_with_revision(
                                        &token_id, revision, &peer,
                                    )
                                    .map_err(|_| IpcErrorCode::Unauthorized)
                            }
                        };
                        if let Err(code) = approved {
                            let _ = write_frame(
                                &mut stream,
                                &IpcHelloResponse::error(
                                    code,
                                    "The token is no longer available for approval.",
                                ),
                            );
                            cleanup_connection(&shared, conn_id, Some(&token_id));
                            return;
                        }
                        shared.audit_record(
                            Some(&token_label),
                            "approval_approved",
                            Some(&peer.bridge_path),
                            "client binding stored",
                        );
                    }
                    ApprovalDecision::Denied => {
                        shared.audit_record(
                            Some(&token_label),
                            "approval_denied",
                            Some(&peer.bridge_path),
                            "connection denied",
                        );
                        let _ = write_frame(
                            &mut stream,
                            &IpcHelloResponse::error(
                                IpcErrorCode::Unauthorized,
                                "Connection approval was denied.",
                            ),
                        );
                        cleanup_connection(&shared, conn_id, Some(&token_id));
                        return;
                    }
                    ApprovalDecision::Cancelled => {
                        shared.audit_record(
                            Some(&token_label),
                            "approval_cancelled",
                            Some(&peer.bridge_path),
                            "connection cancelled",
                        );
                        let _ = write_frame(
                            &mut stream,
                            &IpcHelloResponse::error(
                                IpcErrorCode::Unauthorized,
                                "Connection approval was cancelled.",
                            ),
                        );
                        cleanup_connection(&shared, conn_id, Some(&token_id));
                        return;
                    }
                    ApprovalDecision::TimedOut => {
                        shared.audit_record(
                            Some(&token_label),
                            "approval_timeout",
                            Some(&peer.bridge_path),
                            "approval timed out",
                        );
                        let _ = write_frame(
                            &mut stream,
                            &IpcHelloResponse::error(
                                IpcErrorCode::Timeout,
                                "Connection approval timed out.",
                            ),
                        );
                        cleanup_connection(&shared, conn_id, Some(&token_id));
                        return;
                    }
                }
            }
        }

        if cancellation.is_cancelled() || !shared.running.load(Ordering::SeqCst) {
            cleanup_connection(&shared, conn_id, Some(&token_id));
            return;
        }
        let session_id = match crate::token::random_hex(16) {
            Ok(value) => format!("sess-{value}"),
            Err(_) => {
                let _ = write_frame(
                    &mut stream,
                    &IpcHelloResponse::error(
                        IpcErrorCode::Internal,
                        "Could not create a session.",
                    ),
                );
                cleanup_connection(&shared, conn_id, Some(&token_id));
                return;
            }
        };
        shared.update_connection(conn_id, &token_id, &token_label, session_id.clone());
        let grant = SessionGrant {
            session_id: session_id.clone(),
            token_label: token_label.clone(),
            scopes,
        };
        if write_frame(&mut stream, &IpcHelloResponse::accepted(grant)).is_err() {
            cleanup_connection(&shared, conn_id, Some(&token_id));
            return;
        }
        shared.audit_record(
            Some(&token_label),
            "session_opened",
            Some(&peer.bridge_path),
            "ok",
        );

        loop {
            if !shared.running.load(Ordering::SeqCst) || cancellation.is_cancelled() {
                break;
            }
            let frame = match read_idle_frame(&mut stream, &shared, &cancellation) {
                Ok(Some(value)) => value,
                Ok(None) => break,
                Err(err) => {
                    shared.audit_record(
                        Some(&token_label),
                        "request_rejected",
                        None,
                        &format!("malformed frame: {err}"),
                    );
                    let _ = write_frame(
                        &mut stream,
                        &IpcResponse::error(
                            "invalid",
                            IpcErrorCode::InvalidRequest,
                            "Malformed or oversized request.",
                        ),
                    );
                    break;
                }
            };
            let request_id_hint = frame
                .get("request_id")
                .and_then(|value| value.as_str())
                .filter(|id| validate_request_id(id).is_ok())
                .unwrap_or("invalid")
                .to_string();
            let request: IpcRequest = match serde_json::from_value(frame) {
                Ok(request) => request,
                Err(_) => {
                    let _ = write_frame(
                        &mut stream,
                        &IpcResponse::error(
                            request_id_hint,
                            IpcErrorCode::InvalidRequest,
                            "Invalid request.",
                        ),
                    );
                    shared.audit_record(
                        Some(&token_label),
                        "request_rejected",
                        None,
                        "invalid request schema",
                    );
                    continue;
                }
            };
            let request_id = request.request_id.clone();
            let call = match request.validate() {
                Ok(call) => call,
                Err(err) => {
                    let _ = write_frame(
                        &mut stream,
                        &IpcResponse::error(
                            request_id,
                            IpcErrorCode::InvalidRequest,
                            protocol_error_message(&err),
                        ),
                    );
                    shared.audit_record(
                        Some(&token_label),
                        "request_rejected",
                        None,
                        "invalid request parameters",
                    );
                    continue;
                }
            };
            let active_state = match shared.runtime.lock() {
                Ok(mut runtime) => {
                    if !runtime.enabled() {
                        Some(false)
                    } else {
                        Some(
                            runtime
                                .is_token_active_with_revision(&token_id, revision)
                                .unwrap_or(false),
                        )
                    }
                }
                Err(_) => Some(false),
            };
            if active_state != Some(true) {
                let _ = write_frame(
                    &mut stream,
                    &IpcResponse::error(
                        request_id,
                        IpcErrorCode::Unauthorized,
                        "MCP token is no longer valid.",
                    ),
                );
                shared.audit_record(
                    Some(&token_label),
                    "session_closed",
                    None,
                    "token no longer active",
                );
                break;
            }
            if !scopes.allows(call.required_scope()) {
                let _ = write_frame(
                    &mut stream,
                    &IpcResponse::error(
                        request_id,
                        IpcErrorCode::Forbidden,
                        "This token does not allow that tool.",
                    ),
                );
                shared.audit_record(
                    Some(&token_label),
                    call.tool.as_str(),
                    Some(&describe_call(call.tool, &call.arguments)),
                    "forbidden by token scope",
                );
                continue;
            }
            if let ToolArguments::StartRecording(args) = &call.arguments {
                if (args.capture_mic || args.capture_system_audio) && !scopes.record_audio {
                    let _ = write_frame(
                        &mut stream,
                        &IpcResponse::error(
                            request_id,
                            IpcErrorCode::Forbidden,
                            "This token does not allow audio capture.",
                        ),
                    );
                    shared.audit_record(
                        Some(&token_label),
                        call.tool.as_str(),
                        Some(&describe_call(call.tool, &call.arguments)),
                        "forbidden by audio scope",
                    );
                    continue;
                }
            }
            let allowed_by_rate = shared
                .rate
                .lock()
                .map(|mut limiter| limiter.allow(&token_id, shared.now_ms()))
                .unwrap_or(false);
            if !allowed_by_rate {
                let _ = write_frame(
                    &mut stream,
                    &IpcResponse::error(
                        request_id,
                        IpcErrorCode::RateLimited,
                        "Too many requests. Try again shortly.",
                    ),
                );
                shared.audit_record(
                    Some(&token_label),
                    call.tool.as_str(),
                    Some(&describe_call(call.tool, &call.arguments)),
                    "rate limited",
                );
                continue;
            }
            let target_summary = describe_call(call.tool, &call.arguments);
            let context = ToolCallContext {
                session_id: session_id.clone(),
                token_id: token_id.clone(),
                token_label: token_label.clone(),
                scopes,
                cancellation: cancellation.clone(),
            };
            let result = execute_with_timeout(
                Arc::clone(&shared.executor),
                context,
                call.tool,
                call.arguments,
                shared.config.request_timeout,
            );
            let timed_out = matches!(result, Err(()));
            let (response, outcome) = match result {
                Ok(Ok(value)) => (
                    IpcResponse::ok(request_id, value),
                    "ok".to_string(),
                ),
                Ok(Err(err)) => (
                    IpcResponse::error(request_id, err.code(), err.message()),
                    format!("error: {}", err.message()),
                ),
                Err(()) => (
                    IpcResponse::error(
                        request_id,
                        IpcErrorCode::Timeout,
                        "Tool call timed out.",
                    ),
                    "timed out".to_string(),
                ),
            };
            shared.audit_record(
                Some(&token_label),
                call.tool.as_str(),
                Some(&target_summary),
                &outcome,
            );
            if write_frame(&mut stream, &response).is_err() {
                break;
            }
            if timed_out {
                shared.audit_record(
                    Some(&token_label),
                    "session_closed",
                    None,
                    "tool timed out",
                );
                break;
            }
        }
        shared.audit_record(Some(&token_label), "session_closed", None, "disconnected");
        cleanup_connection(&shared, conn_id, Some(&token_id));
    }

    fn protocol_error_message(err: &ProtocolError) -> String {
        match err {
            ProtocolError::UnsupportedVersion { .. } => {
                "Unsupported MCP protocol version.".into()
            }
            ProtocolError::InvalidRequest(message) => message.clone(),
            ProtocolError::MessageTooLarge { .. } => "Request is too large.".into(),
            ProtocolError::Json(_) => "Invalid request.".into(),
            ProtocolError::Io(_) => "Request could not be read.".into(),
        }
    }

    fn read_idle_frame(
        stream: &mut LocalStream,
        shared: &Shared,
        cancellation: &Cancellation,
    ) -> Result<Option<serde_json::Value>, ProtocolError> {
        stream.set_read_timeout(Some(Duration::from_millis(250)))?;
        let mut first = [0u8; 1];
        loop {
            match stream.read(&mut first) {
                Ok(0) => return Ok(None),
                Ok(_) => break,
                Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(err)
                    if err.kind() == std::io::ErrorKind::WouldBlock
                        || err.kind() == std::io::ErrorKind::TimedOut =>
                {
                    if !shared.running.load(Ordering::SeqCst) || cancellation.is_cancelled() {
                        return Ok(None);
                    }
                    continue;
                }
                Err(err) => return Err(err.into()),
            }
        }
        stream.set_read_timeout(Some(shared.config.request_timeout))?;
        let mut len_buf = [0u8; 4];
        len_buf[0] = first[0];
        stream.read_exact(&mut len_buf[1..])?;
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
        stream.read_exact(&mut payload)?;
        let value = serde_json::from_slice(&payload)?;
        Ok(Some(value))
    }

    fn execute_with_timeout(
        executor: Arc<dyn ToolExecutor>,
        context: ToolCallContext,
        tool: ToolName,
        arguments: ToolArguments,
        timeout: Duration,
    ) -> Result<Result<serde_json::Value, crate::server::ToolExecutionError>, ()> {
        let (tx, rx) = mpsc::sync_channel(1);
        let cancel = context.cancellation.clone();
        let spawn = std::thread::Builder::new()
            .name("lsr-mcp-tool".into())
            .spawn(move || {
                let result = executor.execute(&context, tool, arguments);
                let _ = tx.send(result);
            });
        if spawn.is_err() {
            return Ok(Err(crate::server::ToolExecutionError::Internal(
                "Tool execution is unavailable.".into(),
            )));
        }
        match rx.recv_timeout(timeout) {
            Ok(result) => Ok(result),
            Err(mpsc::RecvTimeoutError::Timeout) => {
                cancel.cancel();
                Err(())
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => Ok(Err(
                crate::server::ToolExecutionError::Internal("Tool execution failed.".into()),
            )),
        }
    }

    fn cleanup_connection(shared: &Shared, conn_id: u64, token_id: Option<&str>) {
        let (had_session, remaining_for_token) = {
            let Ok(mut connections) = shared.connections.lock() else {
                return;
            };
            let had_session = connections
                .get(&conn_id)
                .and_then(|entry| entry.session_id.as_ref())
                .is_some();
            connections.remove(&conn_id);
            let remaining_for_token = token_id
                .map(|token_id| {
                    connections
                        .values()
                        .filter(|entry| entry.token_id.as_deref() == Some(token_id))
                        .count()
                })
                .unwrap_or(0);
            (had_session, remaining_for_token)
        };
        if let Some(token_id) = token_id {
            if remaining_for_token == 0 {
                shared.executor.cancel_token(token_id);
            }
        }
        if had_session {
            shared.notify_change();
        }
    }

    pub(super) fn kick_token(shared: &Shared, token_id: &str) {
        let label = shared.runtime.lock().ok().and_then(|runtime| {
            runtime
                .snapshot()
                .tokens
                .into_iter()
                .find(|token| token.id == token_id)
                .map(|token| token.label)
        });
        if let Ok(connections) = shared.connections.lock() {
            for entry in connections.values() {
                if entry.token_id.as_deref() == Some(token_id) {
                    entry.cancellation.cancel();
                    let _ = shutdown_stream(&entry.stream);
                }
            }
        }
        shared.approvals.cancel_token(token_id);
        shared.executor.cancel_token(token_id);
        shared.audit_record(
            label.as_deref(),
            "token_revoked",
            None,
            "active sessions closed",
        );
    }

    pub(super) fn kick_all(shared: &Shared) {
        if let Ok(connections) = shared.connections.lock() {
            for entry in connections.values() {
                entry.cancellation.cancel();
                let _ = shutdown_stream(&entry.stream);
            }
        }
        shared.approvals.cancel_all();
        shared.executor.cancel_all();
        shared.audit_record(None, "all_sessions_closed", None, "kill switch activated");
    }

    pub(super) fn stop(handle: &ServerHandle) {
        let shared = &handle.shared;
        if !shared.running.swap(false, Ordering::SeqCst) {
            if let Ok(mut listener) = handle.listener.lock() {
                if let Some(join) = listener.take() {
                    let _ = join.join();
                }
            }
            let _ = remove_socket_if_present(&handle.socket_path);
            return;
        }
        shared.approvals.cancel_all();
        if let Ok(connections) = shared.connections.lock() {
            for entry in connections.values() {
                entry.cancellation.cancel();
                let _ = shutdown_stream(&entry.stream);
            }
        }
        shared.executor.cancel_all();
        let join = handle
            .listener
            .lock()
            .ok()
            .and_then(|mut listener| listener.take());
        if let Some(join) = join {
            let _ = join.join();
        }
        let _ = remove_socket_if_present(&handle.socket_path);
        shared.audit_record(None, "server_stopped", None, "listener removed");
    }

    fn remove_socket_if_present(path: &Path) -> std::io::Result<()> {
        remove_listener_endpoint(path)
    }

    pub(super) fn active_session_count(shared: &Shared) -> usize {
        shared
            .connections
            .lock()
            .map(|connections| {
                connections
                    .values()
                    .filter(|entry| entry.session_id.is_some())
                    .count()
            })
            .unwrap_or(0)
    }

    pub(super) fn connected_labels(shared: &Shared) -> Vec<String> {
        let mut labels: Vec<String> = shared
            .connections
            .lock()
            .map(|connections| {
                connections
                    .values()
                    .filter(|entry| entry.session_id.is_some())
                    .filter_map(|entry| entry.token_label.clone())
                    .collect()
            })
            .unwrap_or_default();
        labels.sort();
        labels.dedup();
        labels
    }
}

fn describe_capture_target(target: &crate::protocol::CaptureTarget) -> String {
    match target {
        crate::protocol::CaptureTarget::Display { display_id } => {
            format!("display {display_id}")
        }
        crate::protocol::CaptureTarget::Window { window_id } => {
            format!("window {window_id}")
        }
        crate::protocol::CaptureTarget::Region { display_id, rect } => format!(
            "region display {} ({},{} {}x{})",
            display_id, rect.x, rect.y, rect.width, rect.height
        ),
    }
}

fn describe_framing(framing: crate::protocol::RecordingFraming) -> &'static str {
    use crate::protocol::RecordingFraming;
    match framing {
        RecordingFraming::Desktop16x9 => "desktop16x9",
        RecordingFraming::Portrait9x16 => "portrait9x16",
        RecordingFraming::CustomRegion => "custom_region",
        RecordingFraming::DualMode => "dual_mode",
    }
}

fn describe_call(tool: ToolName, arguments: &ToolArguments) -> String {
    match arguments {
        ToolArguments::TakeScreenshot(args) => describe_capture_target(&args.target),
        ToolArguments::StartRecording(args) => format!(
            "{} {}",
            describe_capture_target(&args.target),
            describe_framing(args.framing)
        ),
        _ => tool.as_str().to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rate_limiter_window_resets_and_limits_per_token() {
        let mut limiter = RateLimiter::new(2, Duration::from_millis(1000));
        assert!(limiter.allow("a", 0));
        assert!(limiter.allow("a", 100));
        assert!(!limiter.allow("a", 200));
        assert!(limiter.allow("b", 200));
        assert!(limiter.allow("a", 1200));
    }

    #[test]
    fn approval_broker_handles_resolution_and_token_cancel() {
        let broker = ApprovalBroker::new();
        let peer = crate::peer::PeerIdentity {
            uid: 1,
            pid: 2,
            bridge_path: "/tmp/lsr-mcp".into(),
            bridge_identifier: Some("lsr-mcp".into()),
            bridge_requirement: Some("identifier \"lsr-mcp\"".into()),
            parent_name: None,
            parent_identifier: None,
        };
        let id = broker.request("tok", "Agent", &peer, 2).unwrap();
        assert_eq!(broker.pending_infos().len(), 1);
        assert!(broker.resolve(id, true));
        assert!(!broker.resolve(id, false));
        assert_eq!(broker.wait(id, Duration::from_millis(10)), ApprovalDecision::Approved);
        assert!(broker.pending_infos().is_empty());

        let id = broker.request("tok", "Agent", &peer, 2).unwrap();
        broker.cancel_token("tok");
        assert_eq!(broker.wait(id, Duration::from_millis(10)), ApprovalDecision::Cancelled);
    }

    #[test]
    fn describe_call_uses_non_sensitive_summaries() {
        let args = ToolArguments::TakeScreenshot(crate::protocol::TakeScreenshotArgs {
            target: crate::protocol::CaptureTarget::Window { window_id: 42 },
            hide_self: false,
            crop: None,
            zoom: Some(2.0),
        });
        assert_eq!(describe_call(ToolName::TakeScreenshot, &args), "window 42");
        let empty = ToolArguments::GetStatus(crate::protocol::EmptyArgs {});
        assert_eq!(describe_call(ToolName::GetStatus, &empty), "get_status");
    }
}

#[cfg(all(test, unix))]
mod unix_tests {
    use super::*;
    use crate::peer::{PeerError, PeerIdentity, PeerVerifier};
    use crate::protocol::{
        read_frame, write_frame, ClientHello, IpcHelloResponse, IpcRequest, IpcResponse,
        TokenScopes,
    };
    use crate::runtime::McpRuntime;
    use crate::token::CreateTokenParams;
    use std::io::{Read, Write};
    use std::os::unix::fs::{FileTypeExt, PermissionsExt};
    use std::os::unix::net::{UnixListener, UnixStream};
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    static TEST_SEQ: AtomicU64 = AtomicU64::new(1);

    struct MockVerifier {
        identity: PeerIdentity,
    }

    impl PeerVerifier for MockVerifier {
        fn verify(&self, _stream: &UnixStream) -> Result<PeerIdentity, PeerError> {
            Ok(self.identity.clone())
        }
    }

    struct MockExecutor {
        calls: Mutex<Vec<(String, ToolName)>>,
        cancelled_tokens: Mutex<Vec<String>>,
        cancel_all_calls: Arc<AtomicUsize>,
        delay_ms: AtomicU64,
    }

    impl MockExecutor {
        fn new() -> Self {
            Self {
                calls: Mutex::new(Vec::new()),
                cancelled_tokens: Mutex::new(Vec::new()),
                cancel_all_calls: Arc::new(AtomicUsize::new(0)),
                delay_ms: AtomicU64::new(0),
            }
        }
    }

    impl ToolExecutor for MockExecutor {
        fn execute(
            &self,
            context: &ToolCallContext,
            tool: ToolName,
            arguments: ToolArguments,
        ) -> Result<serde_json::Value, ToolExecutionError> {
            let delay = self.delay_ms.load(Ordering::SeqCst);
            if delay > 0 {
                std::thread::sleep(Duration::from_millis(delay));
            }
            if context.cancellation.is_cancelled() {
                return Err(ToolExecutionError::Forbidden(
                    "Operation cancelled".into(),
                ));
            }
            self.calls
                .lock()
                .unwrap()
                .push((context.token_id.clone(), tool));
            if matches!(arguments, ToolArguments::StartRecording(_)) {
                return Ok(serde_json::json!({"started": true}));
            }
            Ok(serde_json::json!({"tool": tool.as_str()}))
        }

        fn cancel_token(&self, token_id: &str) {
            self.cancelled_tokens
                .lock()
                .unwrap()
                .push(token_id.to_string());
        }

        fn cancel_all(&self) {
            self.cancel_all_calls.fetch_add(1, Ordering::SeqCst);
        }
    }

    fn test_peer() -> PeerIdentity {
        PeerIdentity {
            uid: unsafe { libc::geteuid() },
            pid: 4242,
            bridge_path: "/Applications/LazyScreenRecorder.app/Contents/MacOS/lsr-mcp".into(),
            bridge_identifier: Some("lsr-mcp".into()),
            bridge_requirement: Some(
                "identifier \"lsr-mcp\" and certificate leaf = H\"abc\"".into(),
            ),
            parent_name: Some("Agent".into()),
            parent_identifier: Some("dev.agent".into()),
        }
    }

    fn temp_paths(name: &str) -> (PathBuf, PathBuf) {
        let seq = TEST_SEQ.fetch_add(1, Ordering::SeqCst);
        let dir = std::env::temp_dir().join(format!(
            "lsr_mcp_server_{}_{}_{}",
            std::process::id(),
            name,
            seq
        ));
        let _ = std::fs::remove_dir_all(&dir);
        let socket = dir.join("mcp.sock");
        (dir, socket)
    }

    struct Harness {
        runtime: Arc<Mutex<McpRuntime>>,
        executor: Arc<MockExecutor>,
        handle: ServerHandle,
        token_id: String,
        token: String,
        dir: PathBuf,
        socket: PathBuf,
    }

    impl Harness {
        fn new(
            name: &str,
            scopes: TokenScopes,
            approve: bool,
            configure: impl FnOnce(&mut ServerConfig),
        ) -> Self {
            let (dir, socket) = temp_paths(name);
            let mut runtime = McpRuntime::in_memory();
            runtime.enable();
            let created = runtime
                .create_token(CreateTokenParams {
                    label: "Agent Test".into(),
                    scopes,
                    persistent: false,
                    ttl_seconds: None,
                })
                .unwrap();
            if approve {
                runtime
                    .approve_client_for_token(&created.metadata.id, &test_peer())
                    .unwrap();
            }
            let runtime = Arc::new(Mutex::new(runtime));
            let executor = Arc::new(MockExecutor::new());
            let verifier = Arc::new(MockVerifier {
                identity: test_peer(),
            });
            let mut config = ServerConfig::new(socket.clone());
            config.approval_timeout = Duration::from_secs(2);
            config.request_timeout = Duration::from_secs(2);
            config.hello_timeout = Duration::from_secs(2);
            configure(&mut config);
            let handle = ControlServer::start(
                config,
                Arc::clone(&runtime),
                executor.clone(),
                verifier,
                None,
            )
            .unwrap();
            Self {
                runtime,
                executor,
                handle,
                token_id: created.metadata.id,
                token: created.token,
                dir,
                socket,
            }
        }
    }

    impl Drop for Harness {
        fn drop(&mut self) {
            self.handle.stop();
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    fn wait_until(timeout: Duration, mut check: impl FnMut() -> bool) -> bool {
        let deadline = Instant::now() + timeout;
        while Instant::now() < deadline {
            if check() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        check()
    }

    fn connect(socket: &Path) -> UnixStream {
        let deadline = Instant::now() + Duration::from_secs(2);
        loop {
            match UnixStream::connect(socket) {
                Ok(stream) => {
                    stream
                        .set_read_timeout(Some(Duration::from_secs(3)))
                        .unwrap();
                    stream
                        .set_write_timeout(Some(Duration::from_secs(3)))
                        .unwrap();
                    return stream;
                }
                Err(err) if Instant::now() < deadline => {
                    let _ = err;
                    std::thread::sleep(Duration::from_millis(10));
                }
                Err(err) => panic!("connect failed: {err}"),
            }
        }
    }

    fn hello(stream: &mut UnixStream, token: &str) -> IpcHelloResponse {
        write_frame(
            stream,
            &ClientHello {
                protocol_version: crate::protocol::IPC_PROTOCOL_VERSION,
                token: token.to_string(),
            },
        )
        .unwrap();
        let value = read_frame(stream)
            .unwrap()
            .expect("expected hello response");
        serde_json::from_value(value).unwrap()
    }

    fn request(
        stream: &mut UnixStream,
        request_id: &str,
        tool: ToolName,
        arguments: serde_json::Value,
    ) -> IpcResponse {
        write_frame(
            stream,
            &IpcRequest {
                protocol_version: crate::protocol::IPC_PROTOCOL_VERSION,
                request_id: request_id.to_string(),
                tool,
                arguments,
            },
        )
        .unwrap();
        let value = read_frame(stream).unwrap().expect("expected response");
        serde_json::from_value(value).unwrap()
    }

    fn expect_eof(stream: &mut UnixStream) {
        let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
        let mut byte = [0u8; 1];
        match stream.read(&mut byte) {
            Ok(0) => {}
            Err(_) => {}
            Ok(_) => panic!("connection was not closed"),
        }
    }

    #[test]
    fn server_binds_private_socket_serves_requests_and_cleans_up() {
        let harness = Harness::new("basic", TokenScopes::standard(), true, |_| {});
        assert!(harness.handle.is_running());
        #[cfg(unix)]
        {
            let meta = std::fs::symlink_metadata(&harness.socket).unwrap();
            assert!(meta.file_type().is_socket());
            assert_eq!(meta.permissions().mode() & 0o777, 0o600);
            let dir_meta = std::fs::metadata(&harness.dir).unwrap();
            assert_eq!(dir_meta.permissions().mode() & 0o777, 0o700);
        }

        let mut client = connect(&harness.socket);
        let response = hello(&mut client, &harness.token);
        assert!(response.ok);
        let session = response.session.unwrap();
        assert_eq!(session.token_label, "Agent Test");
        assert!(session.scopes.screenshot);
        assert_eq!(session.session_id.starts_with("sess-"), true);
        assert_eq!(harness.handle.active_session_count(), 1);
        let status = harness.handle.status();
        assert_eq!(status.connected_labels, vec!["Agent Test".to_string()]);

        let reply = request(
            &mut client,
            "req-1",
            ToolName::GetStatus,
            serde_json::json!({}),
        );
        assert!(reply.ok);
        assert_eq!(reply.result.unwrap()["tool"], "get_status");
        let calls = harness.executor.calls.lock().unwrap();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].1, ToolName::GetStatus);
        drop(calls);

        let reply = request(
            &mut client,
            "req-2",
            ToolName::TakeScreenshot,
            serde_json::json!({
                "target": {"kind": "region", "display_id": 1, "rect": {"x": 0, "y": 0, "width": 10, "height": 10}}
            }),
        );
        assert!(reply.ok);

        drop(client);
        assert!(wait_until(Duration::from_secs(2), || {
            harness.handle.active_session_count() == 0
        }));
        assert!(harness.handle.status().connected_labels.is_empty());
        assert!(wait_until(Duration::from_secs(2), || {
            harness
                .executor
                .cancelled_tokens
                .lock()
                .unwrap()
                .contains(&harness.token_id)
        }));

        let audit = serde_json::to_string(&harness.handle.audit_entries()).unwrap();
        assert!(audit.contains("get_status"));
        assert!(!audit.contains(&harness.token));
        assert!(!audit.contains("lsrmcp_"));

        harness.handle.stop();
        assert!(!harness.handle.is_running());
        assert!(!harness.socket.exists());
        assert!(harness.executor.cancel_all_calls.load(Ordering::SeqCst) >= 1);
        let audit = serde_json::to_string(&harness.handle.audit_entries()).unwrap();
        assert!(audit.contains("server_stopped"));
        assert!(!audit.contains(&harness.token));
    }

    #[test]
    fn first_use_approval_binds_client_and_rejects_mismatch_and_denial() {
        let harness = Harness::new("approval", TokenScopes::standard(), false, |_| {});
        let client = connect(&harness.socket);
        let hello_writer = {
            let token = harness.token.clone();
            std::thread::spawn(move || {
                let mut client = client;
                write_frame(
                    &mut client,
                    &ClientHello {
                        protocol_version: crate::protocol::IPC_PROTOCOL_VERSION,
                        token,
                    },
                )
                .unwrap();
                let value = read_frame(&mut client).unwrap().unwrap();
                let response: IpcHelloResponse = serde_json::from_value(value).unwrap();
                (client, response)
            })
        };
        assert!(wait_until(Duration::from_secs(2), || {
            !harness.handle.pending_approvals().is_empty()
        }));
        let pending = harness.handle.pending_approvals();
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].token_id, harness.token_id);
        assert_eq!(pending[0].token_label, "Agent Test");
        assert_eq!(pending[0].peer.bridge_identifier.as_deref(), Some("lsr-mcp"));
        assert!(harness.handle.resolve_approval(pending[0].id, true));
        let (client, response) = hello_writer.join().unwrap();
        assert!(response.ok);
        assert!(harness.handle.pending_approvals().is_empty());
        {
            let runtime = harness.runtime.lock().unwrap();
            let snapshot = runtime.snapshot();
            let token = snapshot
                .tokens
                .iter()
                .find(|token| token.id == harness.token_id)
                .unwrap();
            assert!(token.approved_client.is_some());
        }
        drop(client);

        let mut client = connect(&harness.socket);
        let response = hello(&mut client, &harness.token);
        assert!(response.ok);
        drop(client);

        let mut runtime = harness.runtime.lock().unwrap();
        let second = runtime
            .create_token(CreateTokenParams {
                label: "Second".into(),
                scopes: TokenScopes::standard(),
                persistent: false,
                ttl_seconds: None,
            })
            .unwrap();
        let mut wrong_peer = test_peer();
        wrong_peer.bridge_path = "/tmp/other-lsr-mcp".into();
        runtime
            .approve_client_for_token(&second.metadata.id, &wrong_peer)
            .unwrap();
        drop(runtime);
        let mut client = connect(&harness.socket);
        let response = hello(&mut client, &second.token);
        assert!(!response.ok);
        assert_eq!(response.error.unwrap().code, IpcErrorCode::Unauthorized);
        drop(client);
        drop(second);

        let third_harness = Harness::new("denial", TokenScopes::standard(), false, |_| {});
        let client = connect(&third_harness.socket);
        let writer = {
            let token = third_harness.token.clone();
            std::thread::spawn(move || {
                let mut client = client;
                write_frame(
                    &mut client,
                    &ClientHello {
                        protocol_version: crate::protocol::IPC_PROTOCOL_VERSION,
                        token,
                    },
                )
                .unwrap();
                let value = read_frame(&mut client).unwrap().unwrap();
                serde_json::from_value::<IpcHelloResponse>(value).unwrap()
            })
        };
        assert!(wait_until(Duration::from_secs(2), || {
            !third_harness.handle.pending_approvals().is_empty()
        }));
        let pending = third_harness.handle.pending_approvals();
        assert!(third_harness.handle.resolve_approval(pending[0].id, false));
        let response = writer.join().unwrap();
        assert!(!response.ok);
        assert_eq!(response.error.unwrap().code, IpcErrorCode::Unauthorized);
        assert!(wait_until(Duration::from_secs(2), || {
            third_harness.handle.pending_approvals().is_empty()
        }));
    }

    #[test]
    fn scope_enforcement_audio_scope_and_rate_limit_apply_before_execution() {
        let harness = Harness::new("scopes", TokenScopes::read_only(), true, |config| {
            config.rate_limit_requests = 2;
            config.rate_limit_window = Duration::from_secs(60);
        });
        let mut client = connect(&harness.socket);
        assert!(hello(&mut client, &harness.token).ok);
        let reply = request(
            &mut client,
            "req-shot",
            ToolName::TakeScreenshot,
            serde_json::json!({
                "target": {"kind": "display", "display_id": 1}
            }),
        );
        assert!(!reply.ok);
        assert_eq!(reply.error.unwrap().code, IpcErrorCode::Forbidden);
        assert!(harness.executor.calls.lock().unwrap().is_empty());

        let reply = request(
            &mut client,
            "req-bad",
            ToolName::GetStatus,
            serde_json::json!({"unexpected": true}),
        );
        assert!(!reply.ok);
        assert_eq!(reply.error.unwrap().code, IpcErrorCode::InvalidRequest);

        let reply = request(
            &mut client,
            "req-status-1",
            ToolName::GetStatus,
            serde_json::json!({}),
        );
        assert!(reply.ok);
        let reply = request(
            &mut client,
            "req-status-2",
            ToolName::GetStatus,
            serde_json::json!({}),
        );
        assert!(reply.ok);
        let reply = request(
            &mut client,
            "req-status-3",
            ToolName::GetStatus,
            serde_json::json!({}),
        );
        assert!(!reply.ok);
        assert_eq!(reply.error.unwrap().code, IpcErrorCode::RateLimited);
        assert_eq!(harness.executor.calls.lock().unwrap().len(), 2);
        drop(client);

        let audio_harness =
            Harness::new("audio-scope", TokenScopes::standard(), true, |_| {});
        let mut client = connect(&audio_harness.socket);
        assert!(hello(&mut client, &audio_harness.token).ok);
        let reply = request(
            &mut client,
            "req-audio",
            ToolName::StartRecording,
            serde_json::json!({
                "target": {"kind": "display", "display_id": 1},
                "capture_mic": true
            }),
        );
        assert!(!reply.ok);
        assert_eq!(reply.error.unwrap().code, IpcErrorCode::Forbidden);
        assert!(audio_harness.executor.calls.lock().unwrap().is_empty());
        let reply = request(
            &mut client,
            "req-record",
            ToolName::StartRecording,
            serde_json::json!({
                "target": {"kind": "display", "display_id": 1}
            }),
        );
        assert!(reply.ok);
        assert_eq!(audio_harness.executor.calls.lock().unwrap().len(), 1);
    }

    #[test]
    fn request_errors_and_oversized_frames_are_rejected() {
        let harness = Harness::new("protocol", TokenScopes::standard(), true, |_| {});
        let mut client = connect(&harness.socket);
        assert!(hello(&mut client, &harness.token).ok);

        write_frame(
            &mut client,
            &serde_json::json!({
                "protocol_version": 2,
                "request_id": "req-version",
                "tool": "get_status",
                "arguments": {}
            }),
        )
        .unwrap();
        let value = read_frame(&mut client).unwrap().unwrap();
        let reply: IpcResponse = serde_json::from_value(value).unwrap();
        assert!(!reply.ok);
        assert_eq!(reply.error.unwrap().code, IpcErrorCode::InvalidRequest);

        client.write_all(&0u32.to_be_bytes()).unwrap();
        client.flush().unwrap();
        let value = read_frame(&mut client).unwrap().unwrap();
        let reply: IpcResponse = serde_json::from_value(value).unwrap();
        assert!(!reply.ok);
        assert_eq!(reply.error.unwrap().code, IpcErrorCode::InvalidRequest);
        expect_eof(&mut client);

        let mut client = connect(&harness.socket);
        assert!(hello(&mut client, &harness.token).ok);
        let oversized = (crate::protocol::MAX_IPC_MESSAGE_BYTES + 1) as u32;
        client.write_all(&oversized.to_be_bytes()).unwrap();
        client.flush().unwrap();
        let value = read_frame(&mut client).unwrap().unwrap();
        let reply: IpcResponse = serde_json::from_value(value).unwrap();
        assert!(!reply.ok);
        assert_eq!(reply.error.unwrap().code, IpcErrorCode::InvalidRequest);
        expect_eof(&mut client);

        let mut unauth = connect(&harness.socket);
        let value = {
            write_frame(
                &mut unauth,
                &ClientHello {
                    protocol_version: crate::protocol::IPC_PROTOCOL_VERSION,
                    token: "not-a-valid-token".into(),
                },
            )
            .unwrap();
            read_frame(&mut unauth).unwrap().unwrap()
        };
        let response: IpcHelloResponse = serde_json::from_value(value).unwrap();
        assert!(!response.ok);
        assert_eq!(response.error.unwrap().code, IpcErrorCode::Unauthorized);
    }

    #[test]
    fn kick_token_and_stop_close_sessions_cancel_work_and_remove_socket() {
        let harness = Harness::new("kill", TokenScopes::standard(), true, |_| {});
        let mut client = connect(&harness.socket);
        assert!(hello(&mut client, &harness.token).ok);
        assert_eq!(harness.handle.active_session_count(), 1);

        {
            let mut runtime = harness.runtime.lock().unwrap();
            assert!(runtime.revoke_token(&harness.token_id).unwrap());
        }
        harness.handle.kick_token(&harness.token_id);
        expect_eof(&mut client);
        assert!(wait_until(Duration::from_secs(2), || {
            harness
                .executor
                .cancelled_tokens
                .lock()
                .unwrap()
                .contains(&harness.token_id)
        }));
        assert!(wait_until(Duration::from_secs(2), || {
            harness.handle.active_session_count() == 0
        }));

        let pending_harness = Harness::new("kill-pending", TokenScopes::standard(), false, |_| {});
        let client = connect(&pending_harness.socket);
        let writer = {
            let token = pending_harness.token.clone();
            std::thread::spawn(move || {
                let mut client = client;
                let _ = write_frame(
                    &mut client,
                    &ClientHello {
                        protocol_version: crate::protocol::IPC_PROTOCOL_VERSION,
                        token,
                    },
                );
                let _ = read_frame(&mut client);
            })
        };
        assert!(wait_until(Duration::from_secs(2), || {
            !pending_harness.handle.pending_approvals().is_empty()
        }));
        pending_harness.handle.stop();
        assert!(wait_until(Duration::from_secs(2), || {
            pending_harness.handle.pending_approvals().is_empty()
        }));
        writer.join().unwrap();
        assert!(!pending_harness.socket.exists());
        assert!(pending_harness
            .executor
            .cancel_all_calls
            .load(Ordering::SeqCst)
            >= 1);

        let timeout_harness = Harness::new("timeout", TokenScopes::standard(), true, |config| {
            config.request_timeout = Duration::from_millis(100);
        });
        timeout_harness
            .executor
            .delay_ms
            .store(500, Ordering::SeqCst);
        let mut client = connect(&timeout_harness.socket);
        assert!(hello(&mut client, &timeout_harness.token).ok);
        let reply = request(
            &mut client,
            "req-slow",
            ToolName::GetStatus,
            serde_json::json!({}),
        );
        assert!(!reply.ok);
        assert_eq!(reply.error.unwrap().code, IpcErrorCode::Timeout);
    }

    #[test]
    fn socket_stale_cleanup_and_unsafe_paths_are_guarded() {
        let (dir, socket) = temp_paths("stale");
        std::fs::create_dir_all(&dir).unwrap();
        let stale_listener = UnixListener::bind(&socket).unwrap();
        drop(stale_listener);
        assert!(socket.exists());
        let runtime = Arc::new(Mutex::new({
            let mut runtime = McpRuntime::in_memory();
            runtime.enable();
            runtime
        }));
        let executor = Arc::new(MockExecutor::new());
        let verifier = Arc::new(MockVerifier {
            identity: test_peer(),
        });
        let handle = ControlServer::start(
            ServerConfig::new(socket.clone()),
            runtime,
            executor,
            verifier,
            None,
        )
        .unwrap();
        assert!(handle.is_running());
        assert!(socket.exists());
        handle.stop();
        assert!(!socket.exists());
        let _ = std::fs::remove_dir_all(&dir);

        let (dir, socket) = temp_paths("regular-file");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(&socket, b"not a socket").unwrap();
        let runtime = Arc::new(Mutex::new(McpRuntime::in_memory()));
        let executor = Arc::new(MockExecutor::new());
        let verifier = Arc::new(MockVerifier {
            identity: test_peer(),
        });
        let err = match ControlServer::start(
            ServerConfig::new(socket.clone()),
            runtime,
            executor.clone(),
            verifier.clone(),
            None,
        ) {
            Err(err) => err,
            Ok(handle) => {
                handle.stop();
                panic!("expected unsafe socket path rejection");
            }
        };
        assert!(matches!(err, ServerError::UnsafeSocketPath(_)));
        assert!(socket.exists());
        let _ = std::fs::remove_dir_all(&dir);

        let (dir, socket) = temp_paths("active");
        std::fs::create_dir_all(&dir).unwrap();
        let active_listener = UnixListener::bind(&socket).unwrap();
        let runtime = Arc::new(Mutex::new(McpRuntime::in_memory()));
        let err = match ControlServer::start(
            ServerConfig::new(socket.clone()),
            runtime,
            executor,
            verifier,
            None,
        ) {
            Err(err) => err,
            Ok(handle) => {
                handle.stop();
                panic!("expected already-running rejection");
            }
        };
        assert!(matches!(err, ServerError::AlreadyRunning));
        drop(active_listener);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
