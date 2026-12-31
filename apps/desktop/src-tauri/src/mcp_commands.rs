use std::path::PathBuf;
use std::sync::Arc;

use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use crate::mcp_control;
use crate::shortcuts::{focus_main_if_pending_approval, refresh_mcp_tray};
use crate::state::AppState;

#[tauri::command]
pub(crate) fn get_mcp_state(state: State<'_, AppState>) -> Result<lsr_mcp::McpStateSnapshot, String> {
    let runtime = state.mcp.lock().map_err(|e| e.to_string())?;
    Ok(runtime.snapshot())
}

pub(crate) fn set_mcp_enabled_impl(
    app: &AppHandle,
    state: &AppState,
    enabled: bool,
) -> Result<lsr_mcp::McpStateSnapshot, String> {
    if !enabled {
        let handle = {
            let mut guard = state.mcp_server.lock().map_err(|e| e.to_string())?;
            guard.take()
        };
        if let Some(handle) = handle {
            handle.stop();
            if let Ok(mut cache) = state.mcp_audit_cache.lock() {
                *cache = handle.audit_entries();
            }
        }
        let mut runtime = state.mcp.lock().map_err(|e| e.to_string())?;
        runtime.set_enabled(false).map_err(|e| e.to_string())?;
        return Ok(runtime.snapshot());
    }

    #[cfg(any(unix, windows))]
    {
        let already_running = {
            let guard = state.mcp_server.lock().map_err(|e| e.to_string())?;
            guard
                .as_ref()
                .map(|handle| handle.is_running())
                .unwrap_or(false)
        };
        if already_running {
            let runtime = state.mcp.lock().map_err(|e| e.to_string())?;
            return Ok(runtime.snapshot());
        }
        {
            let mut runtime = state.mcp.lock().map_err(|e| e.to_string())?;
            runtime.set_enabled(true).map_err(|e| e.to_string())?;
        }
        let socket_path = lsr_mcp::default_socket_path().map_err(|e| e.to_string())?;
        let expected_bridge = mcp_bridge_path()
            .ok_or_else(|| "Could not resolve the bundled MCP bridge path.".to_string())?;
        let executor = Arc::new(mcp_control::DesktopToolExecutor::new(
            Arc::clone(&state.capture),
            Arc::clone(&state.recording),
            app.clone(),
        ));
        let verifier = Arc::new(lsr_mcp::SystemPeerVerifier::new(
            expected_bridge,
            "lsr-mcp",
        ));
        let app_for_change = app.clone();
        let on_change = Arc::new(move || {
            let app_handle = app_for_change.clone();
            let _ = app_for_change.run_on_main_thread(move || {
                let _ = app_handle.emit("mcp-state-changed", ());
                refresh_mcp_tray(&app_handle);
                focus_main_if_pending_approval(&app_handle);
            });
        });
        let config = lsr_mcp::ServerConfig::new(socket_path);
        let started = lsr_mcp::ControlServer::start(
            config,
            Arc::clone(&state.mcp),
            executor,
            verifier,
            Some(on_change),
        );
        match started {
            Ok(handle) => {
                *state.mcp_server.lock().map_err(|e| e.to_string())? = Some(Arc::new(handle));
            }
            Err(err) => {
                let mut runtime = state.mcp.lock().map_err(|e| e.to_string())?;
                let _ = runtime.set_enabled(false);
                return Err(err.to_string());
            }
        }
        let snapshot = state
            .mcp
            .lock()
            .map_err(|e| e.to_string())?
            .snapshot();
        refresh_mcp_tray(app);
        Ok(snapshot)
    }

    #[cfg(not(any(unix, windows)))]
    {
        let _ = (app, state);
        Err("Local MCP control server is not supported on this platform yet.".into())
    }
}

#[tauri::command]
pub(crate) fn set_mcp_enabled(
    app: AppHandle,
    state: State<'_, AppState>,
    enabled: bool,
) -> Result<lsr_mcp::McpStateSnapshot, String> {
    let result = set_mcp_enabled_impl(&app, &state, enabled);
    refresh_mcp_tray(&app);
    result
}

pub(crate) fn mcp_bridge_path() -> Option<PathBuf> {
    let name = if cfg!(target_os = "windows") {
        "lsr-mcp.exe"
    } else {
        "lsr-mcp"
    };
    std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.join(name)))
}

#[derive(Serialize)]
pub(crate) struct McpSetupInfo {
    bridge_path: String,
    socket_path: String,
    app_version: String,
}

#[tauri::command]
pub(crate) fn get_mcp_setup_info(_app: AppHandle) -> Result<McpSetupInfo, String> {
    let bridge_path = mcp_bridge_path()
        .ok_or_else(|| "Could not resolve the bundled MCP bridge path.".to_string())?;
    let socket_path = lsr_mcp::default_socket_path().map_err(|e| e.to_string())?;
    Ok(McpSetupInfo {
        bridge_path: bridge_path.display().to_string(),
        socket_path: lsr_mcp::endpoint_display(&socket_path),
        app_version: lsr_core::APP_VERSION.to_string(),
    })
}


#[tauri::command]
pub(crate) fn get_mcp_server_status(state: State<'_, AppState>) -> Result<lsr_mcp::ServerStatus, String> {
    let handle = state
        .mcp_server
        .lock()
        .map_err(|e| e.to_string())?
        .clone();
    if let Some(handle) = handle {
        Ok(handle.status())
    } else {
        Ok(lsr_mcp::ServerStatus {
            running: false,
            socket_path: None,
            active_sessions: 0,
            pending_approvals: 0,
            connected_labels: Vec::new(),
        })
    }
}

#[tauri::command]
pub(crate) fn get_mcp_pending_approvals(
    state: State<'_, AppState>,
) -> Result<Vec<lsr_mcp::PendingApprovalInfo>, String> {
    let handle = state
        .mcp_server
        .lock()
        .map_err(|e| e.to_string())?
        .clone();
    Ok(handle
        .map(|handle| handle.pending_approvals())
        .unwrap_or_default())
}

#[tauri::command]
pub(crate) fn resolve_mcp_approval(
    state: State<'_, AppState>,
    id: u64,
    approve: bool,
) -> Result<bool, String> {
    let handle = state
        .mcp_server
        .lock()
        .map_err(|e| e.to_string())?
        .clone();
    Ok(handle
        .map(|handle| handle.resolve_approval(id, approve))
        .unwrap_or(false))
}

#[tauri::command]
pub(crate) fn get_mcp_audit_log(state: State<'_, AppState>) -> Result<Vec<lsr_mcp::AuditEntry>, String> {
    let handle = state
        .mcp_server
        .lock()
        .map_err(|e| e.to_string())?
        .clone();
    if let Some(handle) = handle {
        Ok(handle.audit_entries())
    } else {
        Ok(state
            .mcp_audit_cache
            .lock()
            .map(|cache| cache.clone())
            .unwrap_or_default())
    }
}

#[tauri::command]
pub(crate) fn clear_mcp_audit_log(state: State<'_, AppState>) -> Result<(), String> {
    let handle = state
        .mcp_server
        .lock()
        .map_err(|e| e.to_string())?
        .clone();
    if let Some(handle) = handle {
        handle.clear_audit();
    }
    if let Ok(mut cache) = state.mcp_audit_cache.lock() {
        cache.clear();
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn create_mcp_token(
    state: State<'_, AppState>,
    params: lsr_mcp::CreateTokenParams,
) -> Result<lsr_mcp::CreatedToken, String> {
    let mut runtime = state.mcp.lock().map_err(|e| e.to_string())?;
    runtime.create_token(params).map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) fn rotate_mcp_token(
    state: State<'_, AppState>,
    token_id: String,
) -> Result<lsr_mcp::CreatedToken, String> {
    let created = {
        let mut runtime = state.mcp.lock().map_err(|e| e.to_string())?;
        runtime.rotate_token(&token_id).map_err(|e| e.to_string())?
    };
    let handle = state
        .mcp_server
        .lock()
        .map_err(|e| e.to_string())?
        .clone();
    if let Some(handle) = handle {
        handle.kick_token(&token_id);
    }
    Ok(created)
}

#[tauri::command]
pub(crate) fn revoke_mcp_token(state: State<'_, AppState>, token_id: String) -> Result<bool, String> {
    let revoked = {
        let mut runtime = state.mcp.lock().map_err(|e| e.to_string())?;
        runtime.revoke_token(&token_id).map_err(|e| e.to_string())?
    };
    if revoked {
        let handle = state
            .mcp_server
            .lock()
            .map_err(|e| e.to_string())?
            .clone();
        if let Some(handle) = handle {
            handle.kick_token(&token_id);
        }
    }
    Ok(revoked)
}

#[tauri::command]
pub(crate) fn revoke_all_mcp_tokens(state: State<'_, AppState>) -> Result<usize, String> {
    let count = {
        let mut runtime = state.mcp.lock().map_err(|e| e.to_string())?;
        runtime.revoke_all().map_err(|e| e.to_string())?
    };
    if count > 0 {
        let handle = state
            .mcp_server
            .lock()
            .map_err(|e| e.to_string())?
            .clone();
        if let Some(handle) = handle {
            handle.kick_all();
        }
    }
    Ok(count)
}

