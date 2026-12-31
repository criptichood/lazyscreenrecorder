use std::collections::HashMap;
use std::io::Read;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::audit::AuditLog;
use crate::peer::{evaluate_peer, PeerAuthDecision, PeerVerifier};
use crate::protocol::{
    read_frame, write_frame, ClientHello, IpcErrorCode, IpcHelloResponse, ProtocolError,
    SessionGrant, TokenScopes, MAX_IPC_MESSAGE_BYTES,
};
use crate::runtime::McpRuntime;
#[cfg(unix)]
use crate::transport::cleanup_stale_endpoint;
#[cfg(windows)]
use crate::transport::prepare_listener_path;
use crate::transport::{
    bind_listener, remove_listener_endpoint, shutdown_stream, LocalListener, LocalStream,
};

use super::approval::{ApprovalBroker, ApprovalDecision};
use super::dispatch::{run_session_loop, SessionDispatch};
use super::rate_limit::RateLimiter;
use super::{Cancellation, ServerConfig, ServerError, ServerHandle, ToolExecutor};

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
    pub(super) rate: Mutex<RateLimiter>,
    started: Instant,
}

impl Shared {
    pub(super) fn notify_change(&self) {
        if let Some(callback) = &self.on_change {
            callback();
        }
    }

    fn next_id(&self) -> u64 {
        self.next_conn_id.fetch_add(1, Ordering::SeqCst)
    }

    pub(super) fn audit_record(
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

    pub(super) fn now_ms(&self) -> u64 {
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
        std::fs::set_permissions(&config.socket_path, std::fs::Permissions::from_mode(0o600))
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
                    .spawn(move || handle_connection(worker_shared, conn_id, stream, cancellation));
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
        shared.audit_record(None, "auth_failed", None, "peer user mismatch");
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
                &IpcHelloResponse::error(
                    IpcErrorCode::InvalidRequest,
                    "Invalid connection message.",
                ),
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
            let decision = shared
                .approvals
                .wait(pending_id, shared.config.approval_timeout);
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
                &IpcHelloResponse::error(IpcErrorCode::Internal, "Could not create a session."),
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

    run_session_loop(SessionDispatch {
        shared: &shared,
        stream: &mut stream,
        cancellation: &cancellation,
        session_id: &session_id,
        token_id: &token_id,
        token_label: &token_label,
        scopes,
        revision,
    });

    shared.audit_record(Some(&token_label), "session_closed", None, "disconnected");
    cleanup_connection(&shared, conn_id, Some(&token_id));
}

pub(super) fn read_idle_frame(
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
