use crate::protocol::{CaptureTarget, RecordingFraming, ToolArguments, ToolName};

#[cfg(any(unix, windows))]
use super::{connection::Shared, Cancellation, ToolCallContext, ToolExecutionError, ToolExecutor};
#[cfg(any(unix, windows))]
use crate::protocol::{
    validate_request_id, write_frame, IpcErrorCode, IpcRequest, IpcResponse, ProtocolError,
    TokenScopes,
};
#[cfg(any(unix, windows))]
use crate::transport::LocalStream;
#[cfg(any(unix, windows))]
use std::sync::atomic::Ordering;
#[cfg(any(unix, windows))]
use std::sync::{mpsc, Arc};
#[cfg(any(unix, windows))]
use std::time::Duration;

fn describe_capture_target(target: &CaptureTarget) -> String {
    match target {
        CaptureTarget::Display { display_id } => {
            format!("display {display_id}")
        }
        CaptureTarget::Window { window_id } => {
            format!("window {window_id}")
        }
        CaptureTarget::Region { display_id, rect } => format!(
            "region display {} ({},{} {}x{})",
            display_id, rect.x, rect.y, rect.width, rect.height
        ),
    }
}

fn describe_framing(framing: RecordingFraming) -> &'static str {
    match framing {
        RecordingFraming::Desktop16x9 => "desktop16x9",
        RecordingFraming::Portrait9x16 => "portrait9x16",
        RecordingFraming::CustomRegion => "custom_region",
        RecordingFraming::DualMode => "dual_mode",
    }
}

pub(super) fn describe_call(tool: ToolName, arguments: &ToolArguments) -> String {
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

#[cfg(any(unix, windows))]
fn protocol_error_message(err: &ProtocolError) -> String {
    match err {
        ProtocolError::UnsupportedVersion { .. } => "Unsupported MCP protocol version.".into(),
        ProtocolError::InvalidRequest(message) => message.clone(),
        ProtocolError::MessageTooLarge { .. } => "Request is too large.".into(),
        ProtocolError::Json(_) => "Invalid request.".into(),
        ProtocolError::Io(_) => "Request could not be read.".into(),
    }
}

#[cfg(any(unix, windows))]
fn execute_with_timeout(
    executor: Arc<dyn ToolExecutor>,
    context: ToolCallContext,
    tool: ToolName,
    arguments: ToolArguments,
    timeout: Duration,
) -> Result<Result<serde_json::Value, ToolExecutionError>, ()> {
    let (tx, rx) = mpsc::sync_channel(1);
    let cancel = context.cancellation.clone();
    let spawn = std::thread::Builder::new()
        .name("lsr-mcp-tool".into())
        .spawn(move || {
            let result = executor.execute(&context, tool, arguments);
            let _ = tx.send(result);
        });
    if spawn.is_err() {
        return Ok(Err(ToolExecutionError::Internal(
            "Tool execution is unavailable.".into(),
        )));
    }
    match rx.recv_timeout(timeout) {
        Ok(result) => Ok(result),
        Err(mpsc::RecvTimeoutError::Timeout) => {
            cancel.cancel();
            Err(())
        }
        Err(mpsc::RecvTimeoutError::Disconnected) => Ok(Err(ToolExecutionError::Internal(
            "Tool execution failed.".into(),
        ))),
    }
}

#[cfg(any(unix, windows))]
pub(super) struct SessionDispatch<'a> {
    pub shared: &'a Shared,
    pub stream: &'a mut LocalStream,
    pub cancellation: &'a Cancellation,
    pub session_id: &'a str,
    pub token_id: &'a str,
    pub token_label: &'a str,
    pub scopes: TokenScopes,
    pub revision: u64,
}

#[cfg(any(unix, windows))]
pub(super) fn run_session_loop(session: SessionDispatch<'_>) {
    let SessionDispatch {
        shared,
        stream,
        cancellation,
        session_id,
        token_id,
        token_label,
        scopes,
        revision,
    } = session;

    loop {
        if !shared.running.load(Ordering::SeqCst) || cancellation.is_cancelled() {
            break;
        }
        let frame = match super::connection::read_idle_frame(stream, shared, cancellation) {
            Ok(Some(value)) => value,
            Ok(None) => break,
            Err(err) => {
                shared.audit_record(
                    Some(token_label),
                    "request_rejected",
                    None,
                    &format!("malformed frame: {err}"),
                );
                let _ = write_frame(
                    stream,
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
                    stream,
                    &IpcResponse::error(
                        request_id_hint,
                        IpcErrorCode::InvalidRequest,
                        "Invalid request.",
                    ),
                );
                shared.audit_record(
                    Some(token_label),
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
                    stream,
                    &IpcResponse::error(
                        request_id,
                        IpcErrorCode::InvalidRequest,
                        protocol_error_message(&err),
                    ),
                );
                shared.audit_record(
                    Some(token_label),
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
                            .is_token_active_with_revision(token_id, revision)
                            .unwrap_or(false),
                    )
                }
            }
            Err(_) => Some(false),
        };
        if active_state != Some(true) {
            let _ = write_frame(
                stream,
                &IpcResponse::error(
                    request_id,
                    IpcErrorCode::Unauthorized,
                    "MCP token is no longer valid.",
                ),
            );
            shared.audit_record(
                Some(token_label),
                "session_closed",
                None,
                "token no longer active",
            );
            break;
        }
        if !scopes.allows(call.required_scope()) {
            let _ = write_frame(
                stream,
                &IpcResponse::error(
                    request_id,
                    IpcErrorCode::Forbidden,
                    "This token does not allow that tool.",
                ),
            );
            shared.audit_record(
                Some(token_label),
                call.tool.as_str(),
                Some(&describe_call(call.tool, &call.arguments)),
                "forbidden by token scope",
            );
            continue;
        }
        if let ToolArguments::StartRecording(args) = &call.arguments {
            if (args.capture_mic || args.capture_system_audio) && !scopes.record_audio {
                let _ = write_frame(
                    stream,
                    &IpcResponse::error(
                        request_id,
                        IpcErrorCode::Forbidden,
                        "This token does not allow audio capture.",
                    ),
                );
                shared.audit_record(
                    Some(token_label),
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
            .map(|mut limiter| limiter.allow(token_id, shared.now_ms()))
            .unwrap_or(false);
        if !allowed_by_rate {
            let _ = write_frame(
                stream,
                &IpcResponse::error(
                    request_id,
                    IpcErrorCode::RateLimited,
                    "Too many requests. Try again shortly.",
                ),
            );
            shared.audit_record(
                Some(token_label),
                call.tool.as_str(),
                Some(&describe_call(call.tool, &call.arguments)),
                "rate limited",
            );
            continue;
        }
        let target_summary = describe_call(call.tool, &call.arguments);
        let context = ToolCallContext {
            session_id: session_id.to_string(),
            token_id: token_id.to_string(),
            token_label: token_label.to_string(),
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
            Ok(Ok(value)) => (IpcResponse::ok(request_id, value), "ok".to_string()),
            Ok(Err(err)) => (
                IpcResponse::error(request_id, err.code(), err.message()),
                format!("error: {}", err.message()),
            ),
            Err(()) => (
                IpcResponse::error(request_id, IpcErrorCode::Timeout, "Tool call timed out."),
                "timed out".to_string(),
            ),
        };
        shared.audit_record(
            Some(token_label),
            call.tool.as_str(),
            Some(&target_summary),
            &outcome,
        );
        if write_frame(stream, &response).is_err() {
            break;
        }
        if timed_out {
            shared.audit_record(Some(token_label), "session_closed", None, "tool timed out");
            break;
        }
    }
}
