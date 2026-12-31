import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AlertTriangle,
  BookOpen,
  Bot,
  Check,
  Clock,
  Copy,
  KeyRound,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { subscribeTauriEvent } from "../platform";
import type {
  McpAuditEntry,
  McpCreatedToken,
  McpCreateTokenParams,
  McpPendingApproval,
  McpServerStatus,
  McpSetupInfo,
  McpStateSnapshot,
  McpTokenMetadata,
  McpTokenScopes,
  ServiceStatus,
} from "../types";
import { ToggleSwitch } from "./ToggleSwitch";
import { CustomSelect, type CustomSelectOption } from "./CustomSelect";

const DEFAULT_SCOPES: McpTokenScopes = {
  metadata: true,
  screenshot: true,
  record_screen: true,
  record_audio: false,
  manage_recordings: true,
};

const SKILL_REPO_URL = "https://github.com/criptichood/lazyscreenrecorder-skills";
const SKILL_INSTALL_COMMAND = "npx skills add criptichood/lazyscreenrecorder-skills";

const SCOPE_OPTIONS: {
  key: keyof McpTokenScopes;
  label: string;
  description: string;
}[] = [
  {
    key: "metadata",
    label: "Metadata",
    description: "Status, displays, windows, audio inputs, recording state",
  },
  {
    key: "screenshot",
    label: "Screenshots",
    description: "Capture displays, windows, or regions",
  },
  {
    key: "record_screen",
    label: "Screen recording",
    description: "Start agent-owned screen recordings",
  },
  {
    key: "record_audio",
    label: "Audio recording",
    description: "Allow microphone/system audio on agent recordings",
  },
  {
    key: "manage_recordings",
    label: "Manage recordings",
    description: "Stop, cancel, and list staged recordings",
  },
];

type ExpiryChoice = "session" | "24h" | "7d" | "90d" | "never";

type AgentPreset =
  | "antigravity"
  | "opencode"
  | "codex"
  | "cursor"
  | "claude_code"
  | "windsurf"
  | "custom";

const AGENT_PRESET_OPTIONS: CustomSelectOption<AgentPreset>[] = [
  { value: "antigravity", label: "Antigravity" },
  { value: "opencode", label: "OpenCode" },
  { value: "codex", label: "Codex" },
  { value: "cursor", label: "Cursor" },
  { value: "claude_code", label: "Claude Code" },
  { value: "windsurf", label: "Windsurf" },
  { value: "custom", label: "Custom", description: "Type your own agent or client name" },
];

const EXPIRY_OPTIONS: CustomSelectOption<ExpiryChoice>[] = [
  { value: "never", label: "Never", description: "Revoke manually when done" },
  { value: "24h", label: "24 hours", description: "Expires after one day" },
  { value: "7d", label: "7 days", description: "Expires after one week" },
  { value: "90d", label: "90 days", description: "Expires after 90 days" },
  { value: "session", label: "Session", description: "Ends on app quit or MCP disable" },
];

type ConfirmAction =
  | { kind: "rotate"; token: McpTokenMetadata }
  | { kind: "revoke"; token: McpTokenMetadata }
  | { kind: "revokeAll" };

function formatError(err: unknown, fallback: string): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  return fallback;
}

function formatDateTime(epochSecs: number): string {
  return new Date(epochSecs * 1000).toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function expiryToParams(expiry: ExpiryChoice): { persistent: boolean; ttl_seconds: number | null } {
  if (expiry === "session") return { persistent: false, ttl_seconds: null };
  if (expiry === "24h") return { persistent: true, ttl_seconds: 24 * 3600 };
  if (expiry === "7d") return { persistent: true, ttl_seconds: 7 * 24 * 3600 };
  if (expiry === "90d") return { persistent: true, ttl_seconds: 90 * 24 * 3600 };
  return { persistent: true, ttl_seconds: null };
}

function scopeSummary(scopes: McpTokenScopes): string[] {
  return SCOPE_OPTIONS.filter((option) => scopes[option.key]).map((option) => option.label);
}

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
      window.setTimeout(() => {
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

  const setupSnippet =
    setup && revealed
      ? JSON.stringify(
          {
            mcpServers: {
              lazyscreenrecorder: {
                command: setup.bridge_path,
                env: {
                  LSR_MCP_TOKEN: revealed.token,
                },
              },
            },
          },
          null,
          2,
        )
      : "";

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

      <section>
        <div className="flex items-center justify-between gap-2">
          <div className="lsr-settings-section-title !mb-0">
            <KeyRound className="h-3 w-3" />
            Tokens
          </div>
          <div className="flex items-center gap-2">
            {tokens.length > 0 && (
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => setConfirm({ kind: "revokeAll" })}
                className="button button-glass button-small is-danger"
              >
                Revoke all
              </button>
            )}
            <button
              type="button"
              disabled={!enabled || busy !== null || createOpen || revealed !== null}
              onClick={openCreateForm}
              className="button button-primary button-small"
            >
              <Plus className="h-3.5 w-3.5" />
              Create token
            </button>
          </div>
        </div>

        {!enabled && tokens.length === 0 && (
          <div className="clip-empty mt-2 rounded-[14px] border border-dashed border-white/10">
            Enable local MCP, then create a token for your MCP client.
          </div>
        )}

        {tokens.length > 0 && (
          <div className="mt-2">
            {tokens.map((token) => (
              <div key={token.id} className="lsr-token-card">
                <div className="lsr-token-head">
                  <div className="lsr-token-name">
                    <strong>{token.label}</strong>
                    <span className="lsr-status-pill">
                      {token.session_only
                        ? "Session"
                        : token.expires_at
                          ? "Expires"
                          : "Persistent"}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={!enabled || busy !== null || revealed !== null}
                      onClick={() => setConfirm({ kind: "rotate", token })}
                      className="button button-glass button-small"
                    >
                      <RotateCcw className="h-3 w-3" />
                      Rotate
                    </button>
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => setConfirm({ kind: "revoke", token })}
                      className="button button-glass button-small is-danger"
                    >
                      <Trash2 className="h-3 w-3" />
                      Revoke
                    </button>
                  </div>
                </div>

                <div className="lsr-token-scopes">
                  {scopeSummary(token.scopes).map((scopeLabel) => (
                    <span key={scopeLabel}>{scopeLabel}</span>
                  ))}
                </div>

                <div className="lsr-token-meta">
                  <span className="inline-flex items-center gap-1">
                    <Clock className="h-3 w-3" />
                    Created {formatDateTime(token.created_at)}
                  </span>
                  <span>
                    Last used:{" "}
                    {token.last_used_at ? formatDateTime(token.last_used_at) : "Never"}
                  </span>
                  <span>
                    Expiry:{" "}
                    {token.session_only
                      ? "When app quits or MCP is disabled"
                      : token.expires_at
                        ? formatDateTime(token.expires_at)
                        : "Never"}
                  </span>
                  <span>
                    Client:{" "}
                    {token.approved_client
                      ? `${token.approved_client.parent_name ?? token.approved_client.bridge_identifier} (${token.approved_client.bridge_identifier})`
                      : "Not approved yet"}
                  </span>
                </div>

                {token.approved_client && (
                  <div
                    className="lsr-token-path"
                    title={token.approved_client.bridge_requirement}
                  >
                    {token.approved_client.bridge_path}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {confirm && (
          <div className="lsr-alert mt-2.5 flex-wrap items-center justify-between">
            <span className="min-w-0 flex-1">
              {confirm.kind === "rotate" &&
                `Rotate “${confirm.token.label}”? Existing sessions close immediately and the old token stops working.`}
              {confirm.kind === "revoke" &&
                `Revoke “${confirm.token.label}”? Matching agent sessions close immediately.`}
              {confirm.kind === "revokeAll" &&
                "Revoke all tokens? Every agent session closes immediately."}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => setConfirm(null)}
                className="button button-glass button-small"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void executeConfirm()}
                className="button button-primary button-small"
              >
                {busy === "confirm" ? "Working…" : "Confirm"}
              </button>
            </div>
          </div>
        )}
      </section>

      <section>
        <div className="lsr-settings-section-title">
          <BookOpen className="h-3 w-3" />
          Agent skill
        </div>
        <div className="lsr-settings-card">
          <p className="lsr-settings-note">
            Optional skill for your MCP agent. It explains target selection, window capture,
            crop and zoom, recording controls, error handling, and privacy rules. Install it
            with:
          </p>
          <div className="lsr-code-block !mt-2">{SKILL_INSTALL_COMMAND}</div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void copyText(SKILL_INSTALL_COMMAND, "skill-install")}
              className="button button-glass button-small"
            >
              {copiedKey === "skill-install" ? (
                <Check className="h-3.5 w-3.5" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              {copiedKey === "skill-install" ? "Copied" : "Copy install command"}
            </button>
            <button
              type="button"
              onClick={() => void invoke("open_external_url", { url: SKILL_REPO_URL })}
              className="button button-glass button-small"
            >
              Open skill repo
            </button>
          </div>
        </div>
      </section>

      <section>
        <div className="mb-2 flex items-center justify-between gap-2">
          <div className="lsr-settings-section-title !mb-0">
            <ShieldCheck className="h-3 w-3" />
            Recent agent activity
          </div>
          <button
            type="button"
            disabled={busy !== null || audit.length === 0}
            onClick={() => void handleClearAudit()}
            className="button button-glass button-small button-muted"
          >
            Clear
          </button>
        </div>
        <div className="lsr-audit-list">
          {audit.length === 0 ? (
            <div className="px-3 py-5 text-center text-[12.5px] text-[var(--muted)]">
              No MCP activity recorded yet.
            </div>
          ) : (
            [...audit].reverse().map((entry, index) => (
              <div key={`${entry.timestamp}-${index}`} className="lsr-audit-row">
                <span className="is-time">{formatDateTime(entry.timestamp)}</span>
                <span className="font-semibold text-[#e7e9ef]">
                  {entry.action}
                  {entry.token_label ? ` · ${entry.token_label}` : ""}
                </span>
                <span className="is-detail">
                  {entry.target ? `${entry.target} · ` : ""}
                  <span
                    className={
                      entry.outcome === "ok"
                        ? "text-[#e7e9ef]"
                        : entry.outcome.startsWith("error") ||
                            entry.outcome.includes("denied") ||
                            entry.outcome.includes("forbidden") ||
                            entry.outcome.includes("timeout")
                          ? "text-rose-300"
                          : ""
                    }
                  >
                    {entry.outcome}
                  </span>
                </span>
              </div>
            ))
          )}
        </div>
      </section>

      <section className="lsr-settings-card">
        <p className="lsr-settings-note">
          MCP is local-only; no network port is opened. LazyScreenRecorder cannot select browser
          tabs. Use browser automation to select a tab, then capture the window, display, or
          region.
        </p>
        <p className="lsr-settings-note mt-2">
          Only the bundled local <code className="font-mono">lsr-mcp</code> bridge can use a token,
          and a token is bound to the first bridge or client you approve. Turning MCP off,
          revoking a token, or quitting closes sessions, stops agent-controlled recordings and
          captures, and removes the local endpoint. MCP always starts disabled after relaunch.
        </p>
      </section>

      {createOpen && (
        <div
          className="lsr-mcp-modal-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) closeTokenModal();
          }}
        >
          <div
            className="lsr-mcp-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="mcp-create-token-title"
          >
            <header className="lsr-mcp-modal-head">
              <div className="min-w-0">
                <h3 id="mcp-create-token-title">Create MCP token</h3>
                <p>Choose which agent and scopes can connect to this local MCP server.</p>
              </div>
              <button
                type="button"
                disabled={busy !== null}
                onClick={closeTokenModal}
                aria-label="Close create token dialog"
                className="lsr-icon-close"
              >
                <X className="h-4 w-4" />
              </button>
            </header>

            <div className="lsr-mcp-modal-body">
              {error && (
                <div className="lsr-alert is-rose mb-3">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              <div className="lsr-settings-grid">
                <div className="lsr-field">
                  <span>Agent preset</span>
                  <CustomSelect<AgentPreset>
                    ariaLabel="Agent preset"
                    value={agentPreset}
                    options={AGENT_PRESET_OPTIONS}
                    onChange={handleAgentPresetChange}
                  />
                </div>
                <label className="lsr-field">
                  <span>Token label</span>
                  <input
                    type="text"
                    value={label}
                    maxLength={80}
                    onChange={(e) => handleLabelChange(e.target.value)}
                    placeholder="e.g. OpenCode on this device"
                    className="lsr-input"
                  />
                </label>
              </div>

              <div className="mt-4">
                <div className="lsr-field-label mb-1.5">Allowed scopes</div>
                {SCOPE_OPTIONS.map((option) => (
                  <div key={option.key} className="lsr-mcp-scope-row">
                    <div className="lsr-row-copy">
                      <strong>{option.label}</strong>
                      <small>{option.description}</small>
                    </div>
                    <ToggleSwitch
                      ariaLabel={option.label}
                      checked={scopes[option.key]}
                      onChange={(checked) => setScopes({ ...scopes, [option.key]: checked })}
                    />
                  </div>
                ))}
              </div>

              <div className="lsr-field mt-4">
                <span>Expiry</span>
                <CustomSelect<ExpiryChoice>
                  ariaLabel="Token expiry"
                  value={expiry}
                  options={EXPIRY_OPTIONS}
                  onChange={setExpiry}
                />
              </div>
            </div>

            <footer className="lsr-mcp-modal-foot">
              <span className="lsr-settings-note">
                Audio recording is off unless you explicitly enable its scope.
              </span>
              <div className="lsr-mcp-modal-actions">
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={closeTokenModal}
                  className="button button-glass button-small"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={createDisabled}
                  onClick={() => void handleCreateToken()}
                  className="button button-primary button-small"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  {busy === "create" ? "Creating…" : "Generate token"}
                </button>
              </div>
            </footer>
          </div>
        </div>
      )}

      {revealed && (
        <div
          className="lsr-mcp-modal-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) closeTokenModal();
          }}
        >
          <div
            className="lsr-mcp-modal is-reveal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="mcp-revealed-token-title"
          >
            <header className="lsr-mcp-modal-head">
              <div className="min-w-0">
                <h3 id="mcp-revealed-token-title">Copy this token now</h3>
                <p>It will not be shown again. The app stores only a hash after this dialog closes.</p>
              </div>
              <button
                type="button"
                disabled={busy !== null}
                onClick={closeTokenModal}
                aria-label="Close token dialog"
                className="lsr-icon-close"
              >
                <X className="h-4 w-4" />
              </button>
            </header>

            <div className="lsr-mcp-modal-body">
              {error && (
                <div className="lsr-alert is-rose mb-3">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{error}</span>
                </div>
              )}
              <p className="lsr-settings-note !text-[12.5px]">
                Token label:{" "}
                <strong className="text-[#f3d9a4]">{revealed.metadata.label}</strong>. Treat it
                like a password.
              </p>

              <div className="lsr-input-row mt-3">
                <code className="lsr-code-block !mt-0 min-w-0 flex-1 break-all">
                  {revealed.token}
                </code>
                <button
                  type="button"
                  onClick={() => void copyText(revealed.token, "token")}
                  className="button button-glass button-small shrink-0"
                >
                  {copiedKey === "token" ? (
                    <Check className="h-3.5 w-3.5" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  {copiedKey === "token" ? "Copied" : "Copy token"}
                </button>
              </div>

              {setup && (
                <>
                  <div className="lsr-field-label mt-4 mb-1.5">Client configuration</div>
                  <pre className="lsr-code-block is-pre">{setupSnippet}</pre>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void copyText(setupSnippet, "snippet")}
                      className="button button-glass button-small"
                    >
                      {copiedKey === "snippet" ? (
                        <Check className="h-3.5 w-3.5" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      {copiedKey === "snippet" ? "Copied config" : "Copy client config"}
                    </button>
                  </div>
                  <p className="lsr-settings-note mt-3">
                    Prefer file-based token storage? Save the token in a 0600 private file and set{" "}
                    <code className="font-mono">LSR_MCP_TOKEN_FILE</code> instead of{" "}
                    <code className="font-mono">LSR_MCP_TOKEN</code>.
                  </p>
                </>
              )}
            </div>

            <footer className="lsr-mcp-modal-foot">
              <span className="lsr-settings-note">
                Approve the first client connection in the app.
              </span>
              <div className="lsr-mcp-modal-actions">
                <button
                  type="button"
                  onClick={closeTokenModal}
                  className="button button-primary button-small"
                >
                  Done
                </button>
              </div>
            </footer>
          </div>
        </div>
      )}

      <div className={`lsr-toast ${toast ? "is-visible" : ""}`} role="status">
        {toast}
      </div>
    </>
  );
}
