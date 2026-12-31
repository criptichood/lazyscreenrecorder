use std::time::Duration;

use super::approval::{ApprovalBroker, ApprovalDecision};
use super::dispatch::describe_call;
use super::rate_limit::RateLimiter;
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
    assert_eq!(
        broker.wait(id, Duration::from_millis(10)),
        ApprovalDecision::Approved
    );
    assert!(broker.pending_infos().is_empty());

    let id = broker.request("tok", "Agent", &peer, 2).unwrap();
    broker.cancel_token("tok");
    assert_eq!(
        broker.wait(id, Duration::from_millis(10)),
        ApprovalDecision::Cancelled
    );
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

#[cfg(unix)]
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
                return Err(ToolExecutionError::Forbidden("Operation cancelled".into()));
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
        assert_eq!(
            pending[0].peer.bridge_identifier.as_deref(),
            Some("lsr-mcp")
        );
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

        let audio_harness = Harness::new("audio-scope", TokenScopes::standard(), true, |_| {});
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
        assert!(
            pending_harness
                .executor
                .cancel_all_calls
                .load(Ordering::SeqCst)
                >= 1
        );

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
