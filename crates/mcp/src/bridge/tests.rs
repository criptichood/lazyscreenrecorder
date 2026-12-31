use std::ffi::OsString;

use serde_json::{json, Value};

use crate::protocol::{IpcError, IpcErrorCode, TokenScopes, ToolName};

use super::transport::{
    read_token_file, resolve_token_values, LocalTransport, SecretToken, ToolTransport,
};
use super::{
    base64_encode, serve_mcp_stdio, BridgeCallError, BridgeError, ServeOutcome,
    LATEST_MCP_PROTOCOL_VERSION, MAX_MCP_STDIO_LINE_BYTES,
};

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
    let dir = std::env::temp_dir().join(format!("lsr_bridge_screenshot_{}", std::process::id()));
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
