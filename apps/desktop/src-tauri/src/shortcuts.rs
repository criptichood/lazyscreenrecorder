use lsr_core::settings::AppSettings;
use lsr_services::RecordingOrigin;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{App, AppHandle, Emitter, Manager, State};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

use crate::capture::{trigger_fullscreen_snip, trigger_region_snip};
use crate::mcp_commands::set_mcp_enabled_impl;
use crate::recording::stop_recording_impl;
use crate::state::AppState;
use crate::windows::{focus_main_window, show_quick_menu, trigger_quick_record};

pub(crate) fn register_global_shortcuts(app: &AppHandle, settings: &AppSettings) -> Option<String> {
    let gs = app.global_shortcut();
    let mut warnings = Vec::new();

    let snip = settings.snip_hotkey.trim().to_string();
    if let Err(err) = gs.on_shortcut(snip.as_str(), |app, _shortcut, event| {
        if event.state == ShortcutState::Pressed {
            if let Err(msg) = trigger_region_snip(app) {
                focus_main_window(app);
                let _ = app.emit("app-toast", msg);
            }
        }
    }) {
        warnings.push(format!(
            "Snip shortcut '{snip}' could not be registered ({err})."
        ));
    }

    let record = settings.record_hotkey.trim().to_string();
    if let Err(err) = gs.on_shortcut(record.as_str(), |app, _shortcut, event| {
        if event.state == ShortcutState::Pressed {
            let _ = trigger_quick_record(app);
        }
    }) {
        warnings.push(format!(
            "Quick Record shortcut '{record}' could not be registered ({err})."
        ));
    }

    let menu = settings.quick_menu_hotkey.trim().to_string();
    if let Err(err) = gs.on_shortcut(menu.as_str(), |app, _shortcut, event| {
        if event.state == ShortcutState::Pressed {
            if let Err(msg) = show_quick_menu(app) {
                let _ = app.emit("app-toast", msg);
            }
        }
    }) {
        warnings.push(format!(
            "Quick Actions shortcut '{menu}' could not be registered ({err})."
        ));
    }

    if warnings.is_empty() {
        None
    } else {
        Some(format!(
            "{} Remap shortcuts in Settings → Shortcuts.",
            warnings.join(" ")
        ))
    }
}


#[tauri::command]
pub(crate) fn get_hotkey_warning(state: State<'_, AppState>) -> Result<Option<String>, String> {
    state
        .hotkey_warning
        .lock()
        .map_err(|e| e.to_string())
        .map(|g| g.clone())
}


pub(crate) fn focus_main_if_pending_approval(app: &AppHandle) {
    let handle = app
        .state::<AppState>()
        .mcp_server
        .lock()
        .ok()
        .and_then(|guard| guard.clone());
    if let Some(handle) = handle {
        if !handle.pending_approvals().is_empty() {
            focus_main_window(app);
        }
    }
}

pub(crate) fn refresh_mcp_tray(app: &AppHandle) {
    let Some(tray) = app.tray_by_id("main-tray") else {
        return;
    };
    let state = app.state::<AppState>();
    let enabled = state
        .mcp
        .lock()
        .map(|runtime| runtime.snapshot().enabled)
        .unwrap_or(false);
    let server_handle = state
        .mcp_server
        .lock()
        .ok()
        .and_then(|guard| guard.clone());
    let (running, pending, labels) = server_handle
        .map(|handle| {
            let status = handle.status();
            (status.running, status.pending_approvals, status.connected_labels)
        })
        .unwrap_or((false, 0, Vec::new()));
    let recording = state.recording.snapshot();
    let agent_owner = match recording.origin {
        Some(RecordingOrigin::Agent { token_id, .. }) if recording.active => Some(token_id),
        _ => None,
    };
    let agent_recording = agent_owner.is_some();
    let agent_label = agent_owner.and_then(|token_id| {
        state.mcp.lock().ok().and_then(|runtime| {
            runtime
                .snapshot()
                .tokens
                .into_iter()
                .find(|token| token.id == token_id)
                .map(|token| token.label)
        })
    });
    let status_text = if agent_recording {
        match agent_label {
            Some(label) => format!("MCP: Agent recording ({label})"),
            None => "MCP: Agent recording active".into(),
        }
    } else if !enabled {
        "MCP: Off".into()
    } else if !labels.is_empty() {
        format!("MCP: Connected ({})", labels.join(", "))
    } else if pending > 0 {
        format!("MCP: Approval needed ({pending})")
    } else {
        "MCP: Waiting for client".into()
    };
    let disable_enabled = enabled || running || agent_recording;
    let stop_agent_enabled = agent_recording;
    let menu = (|| -> tauri::Result<_> {
        let snip_item =
            MenuItem::with_id(app, "snip_region", "New Region Snip", true, None::<&str>)?;
        let full_item =
            MenuItem::with_id(app, "snip_full", "Full Screen Snip", true, None::<&str>)?;
        let record_item =
            MenuItem::with_id(app, "quick_record", "Quick Record Region", true, None::<&str>)?;
        let quick_menu_item =
            MenuItem::with_id(app, "quick_menu", "Quick Actions Menu", true, None::<&str>)?;
        let show_item = MenuItem::with_id(
            app,
            "show_studio",
            "Open LazyScreenRecorder",
            true,
            None::<&str>,
        )?;
        let mcp_status_item = MenuItem::with_id(
            app,
            "mcp_status",
            &status_text,
            false,
            None::<&str>,
        )?;
        let mcp_disable_item = MenuItem::with_id(
            app,
            "mcp_disable",
            "Disable MCP / Stop Agent Sessions",
            disable_enabled,
            None::<&str>,
        )?;
        let mcp_stop_agent_item = MenuItem::with_id(
            app,
            "mcp_stop_agent",
            "Stop Agent Recording",
            stop_agent_enabled,
            None::<&str>,
        )?;
        let mcp_open_item = MenuItem::with_id(
            app,
            "mcp_open_settings",
            "MCP Settings...",
            true,
            None::<&str>,
        )?;
        let quit_item =
            MenuItem::with_id(app, "quit", "Quit LazyScreenRecorder", true, None::<&str>)?;
        Menu::with_items(
            app,
            &[
                &snip_item,
                &full_item,
                &record_item,
                &quick_menu_item,
                &show_item,
                &mcp_status_item,
                &mcp_disable_item,
                &mcp_stop_agent_item,
                &mcp_open_item,
                &quit_item,
            ],
        )
    })();
    if let Ok(menu) = menu {
        let _ = tray.set_menu(Some(menu));
    }
    let _ = tray.set_tooltip(Some(format!("LazyScreenRecorder - {status_text}")));
    let _ = tray.set_title(if agent_recording {
        Some("MCP REC")
    } else if !labels.is_empty() {
        Some("MCP")
    } else {
        None::<&str>
    });
}



pub(crate) fn setup_tray_and_shortcuts(
    app: &App,
    initial_settings: &AppSettings,
) -> Result<(), Box<dyn std::error::Error>> {
    let snip_item = MenuItem::with_id(app, "snip_region", "New Region Snip", true, None::<&str>)?;
    let full_item = MenuItem::with_id(app, "snip_full", "Full Screen Snip", true, None::<&str>)?;
    let record_item = MenuItem::with_id(app, "quick_record", "Quick Record Region", true, None::<&str>)?;
    let quick_menu_item = MenuItem::with_id(app, "quick_menu", "Quick Actions Menu", true, None::<&str>)?;
    let show_item = MenuItem::with_id(app, "show_studio", "Open LazyScreenRecorder", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit LazyScreenRecorder", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &snip_item,
            &full_item,
            &record_item,
            &quick_menu_item,
            &show_item,
            &quit_item,
        ],
    )?;

    let mut tray_builder = TrayIconBuilder::with_id("main-tray")
        .menu(&menu)
        .tooltip("LazyScreenRecorder");

    if let Some(icon) = app.default_window_icon().cloned() {
        tray_builder = tray_builder.icon(icon);
    }

    tray_builder
        .on_menu_event(|app, event| match event.id.as_ref() {
            "snip_region" => {
                if let Err(msg) = trigger_region_snip(app) {
                    focus_main_window(app);
                    let _ = app.emit("app-toast", &msg);
                }
            }
            "snip_full" => {
                if let Err(msg) = trigger_fullscreen_snip(app, None) {
                    focus_main_window(app);
                    let _ = app.emit("app-toast", &msg);
                }
            }
            "quick_record" => {
                let _ = trigger_quick_record(app);
            }
            "quick_menu" => {
                if let Err(msg) = show_quick_menu(app) {
                    let _ = app.emit("app-toast", msg);
                }
            }
            "show_studio" => focus_main_window(app),
            "mcp_open_settings" => {
                focus_main_window(app);
                let _ = app.emit("open-mcp-settings-request", ());
            }
            "mcp_disable" => {
                let app_handle = app.clone();
                std::thread::spawn(move || {
                    let state = app_handle.state::<AppState>();
                    match set_mcp_enabled_impl(&app_handle, &state, false) {
                        Ok(_) => {
                            let _ = app_handle.emit("mcp-state-changed", ());
                            let _ = app_handle.emit(
                                "app-toast",
                                "Local MCP disabled. Active agent sessions were stopped.",
                            );
                        }
                        Err(err) => {
                            let _ = app_handle.emit("app-toast", err);
                        }
                    }
                    refresh_mcp_tray(&app_handle);
                });
            }
            "mcp_stop_agent" => {
                let app_handle = app.clone();
                tauri::async_runtime::spawn(async move {
                    match stop_recording_impl(&app_handle).await {
                        Ok(_) => {
                            let _ = app_handle.emit("app-toast", "Agent recording stopped.");
                        }
                        Err(err) => {
                            let _ = app_handle.emit("app-toast", err);
                        }
                    }
                    refresh_mcp_tray(&app_handle);
                });
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                focus_main_window(tray.app_handle());
            }
        })
        .build(app)?;

    let warning = register_global_shortcuts(app.handle(), initial_settings);
    {
        let state = app.state::<AppState>();
        if let Ok(mut warn) = state.hotkey_warning.lock() {
            *warn = warning;
        };
    }

    refresh_mcp_tray(app.handle());
    focus_main_window(app.handle());
    Ok(())
}
