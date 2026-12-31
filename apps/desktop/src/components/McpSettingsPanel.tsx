import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AlertTriangle, Bot, RefreshCw, ShieldCheck, Square } from "lucide-react";

import { subscribeTauriEvent } from "../platform";
import type {
  McpAuditEntry,
  McpCreatedToken,
  McpCreateTokenParams,
  McpPendingApproval,
  McpServerStatus,
  McpSetupInfo,
  McpStateSnapshot,
  McpTokenScopes,
  ServiceStatus,
} from "../types";
import { ToggleSwitch } from "./ToggleSwitch";
import { McpAuditSection } from "./mcp/McpAuditSection";
import { McpTokenList } from "./mcp/McpTokenList";
import { McpTokenModals } from "./mcp/McpTokenModals";
import {
  AGENT_PRESET_OPTIONS,
  DEFAULT_SCOPES,
  SCOPE_OPTIONS,
  type AgentPreset,
  type ConfirmAction,
  type ExpiryChoice,
  expiryToParams,
  formatError,
} from "./mcp/constants";

export function McpSettingsPanel() {
  const [snapshot, setSnapshot] = useState<McpStateSnapshot | null>(null);
  const [server, setServer] = useState<McpServerStatus | null>(null);
  const [service, setService] = useState<ServiceStatus | null>(null);
  const [pending, setPending] = useState<McpPendingApproval[]>([]);
  const [audit, setAudit] = useState<McpAuditEntry[]>([]);
  const [setup, setSetup] = useState<McpSetupInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const copiedTimerRef = useRef<number | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [agentPreset, setAgentPreset] = useState<AgentPreset>("custom");
  const [label, setLabel] = useState("Local agent");
  const [scopes, setScopes] = useState<McpTokenScopes>(DEFAULT_SCOPES);
  const [expiry, setExpiry] = useState<ExpiryChoice>("never");
  const [revealed, setRevealed] = useState<McpCreatedToken | null>(null);
  const [confirm, setConfirm] = useState<ConfirmAction | null>(null);

  const refresh = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [stateValue, serverValue, serviceValue, pendingValue, auditValue, setupValue] =
        await Promise.all([
          invoke<McpStateSnapshot>("get_mcp_state"),
          invoke<McpServerStatus>("get_mcp_server_status"),
          invoke<ServiceStatus>("get_service_status"),
          invoke<McpPendingApproval[]>("get_mcp_pending_approvals"),
          invoke<McpAuditEntry[]>("get_mcp_audit_log"),
          invoke<McpSetupInfo>("get_mcp_setup_info"),
        ]);
      setSnapshot(stateValue);
      setServer(serverValue);
      setService(serviceValue);
      setPending(pendingValue);
      setAudit(auditValue);
      setSetup(setupValue);
      setLoadError(null);
    } catch (err) {
      setLoadError(formatError(err, "Could not load MCP settings"));
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const interval = window.setInterval(() => void refresh(true), 1500);
    const unsubscribe = subscribeTauriEvent("mcp-state-changed", () => void refresh(true));
    return () => {
      window.clearInterval(interval);
      unsubscribe();
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      if (copiedTimerRef.current) window.clearTimeout(copiedTimerRef.current);
    };
  }, [refresh]);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2600);
  }, []);

  const enabled = snapshot?.enabled ?? false;
  const tokens = snapshot?.tokens ?? [];
  const agentOrigin =
    service?.recording_active && service.recording_origin?.kind === "agent"
      ? service.recording_origin
      : null;
  const agentTokenLabel = agentOrigin
    ? tokens.find((token) => token.id === agentOrigin.token_id)?.label ?? null
    : null;
  const connectedLabels = server?.connected_labels ?? [];
  const statusLabel = agentOrigin
    ? agentTokenLabel
      ? `Agent recording active (${agentTokenLabel})`
      : "Agent recording active"
    : !enabled
      ? "Disabled"
      : connectedLabels.length > 0
        ? `Connected: ${connectedLabels.join(", ")}`
        : (server?.pending_approvals ?? pending.length) > 0
          ? "Enabled, waiting for client approval"
          : "Enabled, waiting for client";

  const copyText = async (text: string, key: string) => {
    try {
      await invoke("copy_text_to_clipboard", { text });
      setCopiedKey(key);
      if (copiedTimerRef.current) window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = window.setTimeout(() => {
        setCopiedKey((current) => (current === key ? null : current));
      }, 1800);
      setError(null);
    } catch (err) {
      setError(formatError(err, "Could not copy to clipboard"));
    }
  };

  const handleSetEnabled = async (next: boolean) => {
    setBusy("toggle");
    setError(null);
    try {
      await invoke("set_mcp_enabled", { enabled: next });
      await refresh(true);
      showToast(
        next
          ? "Local MCP enabled. Create a token to connect a client."
          : "Local MCP disabled. Active agent sessions were stopped.",
      );
    } catch (err) {
      setError(formatError(err, "Could not update local MCP"));
    } finally {
      setBusy(null);
    }
  };

  const handleStopAgentRecording = async () => {
    setBusy("stop-agent");
    setError(null);
    try {
      await invoke("stop_recording");
      showToast("Agent recording stopped");
      await refresh(true);
    } catch (err) {
      setError(formatError(err, "Could not stop the agent recording"));
    } finally {
      setBusy(null);
    }
  };

  const openCreateForm = () => {
    setAgentPreset("custom");
    setLabel("Local agent");
    setScopes(DEFAULT_SCOPES);
    setExpiry("never");
    setRevealed(null);
    setError(null);
    setCreateOpen(true);
  };

  const closeTokenModal = () => {
    if (busy !== null) return;
    setCreateOpen(false);
    setRevealed(null);
    setError(null);
  };

  const modalOpen = createOpen || revealed !== null;

  useEffect(() => {
    if (!modalOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (document.querySelector(".lsr-select-menu")) return;
      if (busy !== null) return;
      setCreateOpen(false);
      setRevealed(null);
      setError(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [modalOpen, busy]);

  const handleAgentPresetChange = (next: AgentPreset) => {
    setAgentPreset(next);
    if (next !== "custom") {
      const preset = AGENT_PRESET_OPTIONS.find((option) => option.value === next);
      if (preset) setLabel(preset.label);
    }
  };

  const handleLabelChange = (value: string) => {
    setLabel(value);
    const matched = AGENT_PRESET_OPTIONS.find(
      (option) => option.value !== "custom" && option.label === value,
    );
    setAgentPreset(matched ? matched.value : "custom");
  };

  const selectedScopes = SCOPE_OPTIONS.filter((option) => scopes[option.key]);
  const createDisabled = busy !== null || label.trim().length === 0 || selectedScopes.length === 0;

  const handleCreateToken = async () => {
    if (createDisabled) return;
    setBusy("create");
    setError(null);
    const lifetime = expiryToParams(expiry);
    const params: McpCreateTokenParams = {
      label: label.trim(),
      scopes,
      persistent: lifetime.persistent,
      ttl_seconds: lifetime.ttl_seconds,
    };
    try {
      const created = await invoke<McpCreatedToken>("create_mcp_token", { params });
      setRevealed(created);
      setCreateOpen(false);
      setConfirm(null);
      await refresh(true);
      showToast("Token created. Copy it now; it will not be shown again.");
    } catch (err) {
      setError(formatError(err, "Could not create token"));
    } finally {
      setBusy(null);
    }
  };

  const executeConfirm = async () => {
    if (!confirm || busy !== null) return;
    setBusy("confirm");
    setError(null);
    try {
      if (confirm.kind === "rotate") {
        const created = await invoke<McpCreatedToken>("rotate_mcp_token", {
          tokenId: confirm.token.id,
        });
        setRevealed(created);
        showToast("Token rotated. Copy the new token now.");
      } else if (confirm.kind === "revoke") {
        await invoke("revoke_mcp_token", { tokenId: confirm.token.id });
        showToast("Token revoked and sessions closed");
      } else {
        const count = await invoke<number>("revoke_all_mcp_tokens");
        showToast(`Revoked ${count} token${count === 1 ? "" : "s"}`);
      }
      setConfirm(null);
      await refresh(true);
    } catch (err) {
      setError(formatError(err, "Token action failed"));
    } finally {
      setBusy(null);
    }
  };

  const handleClearAudit = async () => {
    setBusy("clear-audit");
    setError(null);
    try {
      await invoke("clear_mcp_audit_log");
      await refresh(true);
      showToast("Audit log cleared");
    } catch (err) {
      setError(formatError(err, "Could not clear audit log"));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      {error && (
        <div className="lsr-alert is-rose">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {loadError && (
        <div className="lsr-alert">
          <span className="min-w-0 flex-1">{loadError}</span>
          <button
            type="button"
            onClick={() => void refresh()}
            className="button button-glass button-small"
          >
            Retry
          </button>
        </div>
      )}

      <section>
        <div className="lsr-settings-section-title">
          <ShieldCheck className="h-3 w-3" />
          Local MCP control
          <span className="ml-auto normal-case tracking-normal">
            <span className="lsr-status-pill">Local only · no network port</span>
          </span>
        </div>

        <div className="lsr-settings-card">
          <div className="lsr-row is-stacked">
            <div className="lsr-row-with-icon">
              <span className="lsr-row-icon is-rose">
                <Bot className="h-3.5 w-3.5" />
              </span>
              <div className="lsr-row-copy">
                <strong>Enable local MCP</strong>
                <small>
                  Off by default and reset every launch. Agents can use only scopes approved by a
                  token and your first-connection approval.
                </small>
              </div>
            </div>
            <ToggleSwitch
              ariaLabel="Enable local MCP"
              checked={enabled}
              disabled={busy !== null || loading}
              onChange={(checked) => void handleSetEnabled(checked)}
            />
          </div>

          <div className="lsr-mcp-status-row">
            <div className="lsr-mcp-status-main">
              <span
                className={`lsr-status-dot ${
                  agentOrigin ? "is-agent" : enabled ? "is-on" : ""
                }`}
              />
              <span>{statusLabel}</span>
              {pending.length > 0 && (
                <span className="lsr-status-pill is-pending">
                  {pending.length} approval pending
                </span>
              )}
            </div>
            <span className="font-mono text-[11.5px] text-[var(--muted)]">
              {server?.active_sessions ?? 0} active session
              {(server?.active_sessions ?? 0) === 1 ? "" : "s"}
            </span>
          </div>

          <div className="lsr-mcp-actions">
            <button
              type="button"
              disabled={busy !== null || (!enabled && !agentOrigin)}
              onClick={() => void handleSetEnabled(false)}
              className="button button-glass button-small is-danger"
            >
              Disable MCP and stop sessions
            </button>
            {agentOrigin && (
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void handleStopAgentRecording()}
                className="button button-primary button-small"
              >
                <Square className="h-3 w-3 fill-current" />
                Stop agent recording
              </button>
            )}
            <button
              type="button"
              onClick={() => void refresh()}
              className="icon-button is-push-right"
              title="Refresh MCP status"
              aria-label="Refresh MCP status"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          </div>

          {setup && (
            <div className="lsr-mcp-paths">
              <div>Bridge: {setup.bridge_path}</div>
              <div>Endpoint: {server?.socket_path ?? setup.socket_path}</div>
            </div>
          )}
        </div>
      </section>

      <McpTokenList
        enabled={enabled}
        tokens={tokens}
        busy={busy}
        createOpen={createOpen}
        hasRevealed={revealed !== null}
        confirm={confirm}
        onOpenCreate={openCreateForm}
        onConfirmAction={setConfirm}
        onExecuteConfirm={() => void executeConfirm()}
      />

      <McpAuditSection
        audit={audit}
        busy={busy}
        copiedKey={copiedKey}
        onCopyText={(text, key) => void copyText(text, key)}
        onClearAudit={() => void handleClearAudit()}
      />

      <McpTokenModals
        createOpen={createOpen}
        revealed={revealed}
        setup={setup}
        busy={busy}
        error={error}
        copiedKey={copiedKey}
        agentPreset={agentPreset}
        label={label}
        scopes={scopes}
        expiry={expiry}
        createDisabled={createDisabled}
        onClose={closeTokenModal}
        onAgentPresetChange={handleAgentPresetChange}
        onLabelChange={handleLabelChange}
        onScopesChange={setScopes}
        onExpiryChange={setExpiry}
        onCreateToken={() => void handleCreateToken()}
        onCopyText={(text, key) => void copyText(text, key)}
      />

      <div className={`lsr-toast ${toast ? "is-visible" : ""}`} role="status">
        {toast}
      </div>
    </>
  );
}
