import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AlertTriangle,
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

const DEFAULT_SCOPES: McpTokenScopes = {
  metadata: true,
  screenshot: true,
  record_screen: true,
  record_audio: false,
  manage_recordings: true,
};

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
    setLabel("Local agent");
    setScopes(DEFAULT_SCOPES);
    setExpiry("never");
    setError(null);
    setCreateOpen(true);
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
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 py-5 text-xs">
      {error && (
        <div className="flex items-start gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2.5 text-[11px] text-rose-500">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {loadError && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-500">
          <span>{loadError}</span>
          <button
            type="button"
            onClick={() => void refresh()}
            className="rounded-md border border-amber-500/40 px-2 py-1 font-medium"
          >
            Retry
          </button>
        </div>
      )}

      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            <ShieldCheck className="h-3.5 w-3.5" />
            Local MCP Control
          </div>
          <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--surface-bg)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-muted)]">
            Local only · no network port
          </span>
        </div>

        <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] p-3.5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-rose-600/15 text-rose-500">
                <Bot className="h-4 w-4" />
              </div>
              <div>
                <div className="font-medium">Enable local MCP</div>
                <div className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                  Off by default and reset every launch. Agents can use only scripts approved by a
                  token and by your first-connection approval.
                </div>
              </div>
            </div>
            <ToggleSwitch
              ariaLabel="Enable local MCP"
              checked={enabled}
              disabled={busy !== null || loading}
              onChange={(checked) => void handleSetEnabled(checked)}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-bg)] px-3 py-2">
            <div className="flex items-center gap-2">
              <span
                className={`h-2 w-2 rounded-full ${
                  agentOrigin
                    ? "animate-pulse bg-rose-500"
                    : enabled
                      ? "bg-rose-500"
                      : "bg-slate-400"
                }`}
              />
              <span className="font-medium">{statusLabel}</span>
              {pending.length > 0 && (
                <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-500">
                  {pending.length} approval pending
                </span>
              )}
            </div>
            <span className="font-mono text-[10px] text-[var(--text-muted)]">
              {server?.active_sessions ?? 0} active session
              {(server?.active_sessions ?? 0) === 1 ? "" : "s"}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy !== null || (!enabled && !agentOrigin)}
              onClick={() => void handleSetEnabled(false)}
              className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-[11px] font-medium text-rose-500 hover:bg-rose-500/20 disabled:opacity-45"
            >
              Disable MCP / Stop Agent Sessions
            </button>
            {agentOrigin && (
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void handleStopAgentRecording()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-rose-500 disabled:opacity-45"
              >
                <Square className="h-3 w-3 fill-current" />
                Stop Agent Recording
              </button>
            )}
            <button
              type="button"
              onClick={() => void refresh()}
              className="ml-auto inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1.5 text-[11px] text-[var(--text-muted)] hover:bg-black/5 dark:hover:bg-white/5"
            >
              <RefreshCw className="h-3 w-3" />
              Refresh
            </button>
          </div>
          {setup && (
            <div className="space-y-1 text-[10px] leading-relaxed text-[var(--text-muted)]">
              <div className="font-mono break-all">Bridge: {setup.bridge_path}</div>
              <div className="font-mono break-all">Socket: {server?.socket_path ?? setup.socket_path}</div>
            </div>
          )}
        </div>
      </section>

      {revealed && setup && (
        <section className="space-y-3 rounded-xl border border-amber-500/50 bg-amber-500/10 p-3.5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-1.5 font-semibold text-amber-600 dark:text-amber-300">
                <KeyRound className="h-3.5 w-3.5" />
                Copy this token now. It will not be shown again
              </div>
              <div className="mt-1 text-[11px] leading-relaxed text-[var(--text-muted)]">
                Token label: <strong>{revealed.metadata.label}</strong>. Treat it like a password;
                it is stored by the app only as a hash. After closing this card, manage or revoke
                this token from the Tokens list below.
              </div>
            </div>
            <button
              type="button"
              onClick={() => setRevealed(null)}
              className="shrink-0 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] font-medium hover:bg-black/5 dark:hover:bg-white/10"
            >
              Close
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <code className="min-w-0 flex-1 break-all rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-bg)] px-3 py-2 font-mono text-[11px]">
              {revealed.token}
            </code>
            <button
              type="button"
              onClick={() => void copyText(revealed.token, "token")}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] px-3 py-2 text-[11px] font-medium hover:bg-black/5 dark:hover:bg-white/10"
            >
              {copiedKey === "token" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copiedKey === "token" ? "Copied" : "Copy token"}
            </button>
          </div>
          <pre className="max-h-44 overflow-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-bg)] p-3 font-mono text-[10px] leading-relaxed">
            {setupSnippet}
          </pre>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void copyText(setupSnippet, "snippet")}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-[11px] font-medium hover:bg-black/5 dark:hover:bg-white/10"
            >
              {copiedKey === "snippet" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copiedKey === "snippet" ? "Copied config" : "Copy client config"}
            </button>
            <span className="text-[10px] leading-relaxed text-[var(--text-muted)]">
              Prefer file-based token storage? Save the token in a 0600 private file and set{" "}
              <code className="font-mono">LSR_MCP_TOKEN_FILE</code> instead of{" "}
              <code className="font-mono">LSR_MCP_TOKEN</code>.
            </span>
          </div>
        </section>
      )}

      {createOpen && (
        <section className="space-y-3 rounded-xl border border-[var(--border-subtle)] p-3.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-medium">
              <Plus className="h-3.5 w-3.5 text-rose-500" />
              Create MCP token
            </div>
            <button
              type="button"
              onClick={() => setCreateOpen(false)}
              className="rounded-lg border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] text-[var(--text-muted)] hover:bg-black/5 dark:hover:bg-white/5"
            >
              Cancel
            </button>
          </div>

          <label className="flex flex-col gap-1.5">
            <span className="font-medium">Token label</span>
            <input
              type="text"
              value={label}
              maxLength={80}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="e.g. OpenCode on this Mac"
              className="rounded-lg border border-[var(--border-subtle)] bg-transparent px-3 py-2 text-xs"
            />
          </label>

          <div className="space-y-1.5">
            <div className="font-medium">Allowed scopes</div>
            <div className="space-y-1.5">
              {SCOPE_OPTIONS.map((option) => (
                <div
                  key={option.key}
                  className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border-subtle)] px-3 py-2"
                >
                  <span>
                    <span className="block font-medium">{option.label}</span>
                    <span className="block text-[10px] text-[var(--text-muted)]">
                      {option.description}
                    </span>
                  </span>
                  <ToggleSwitch
                    ariaLabel={option.label}
                    checked={scopes[option.key]}
                    onChange={(checked) => setScopes({ ...scopes, [option.key]: checked })}
                  />
                </div>
              ))}
            </div>
          </div>

          <label className="flex flex-col gap-1.5">
            <span className="font-medium">Expiry</span>
            <select
              value={expiry}
              onChange={(e) => setExpiry(e.target.value as ExpiryChoice)}
              className="rounded-lg border border-[var(--border-subtle)] bg-transparent px-3 py-2 text-xs"
            >
              <option value="never">Never (revoke manually)</option>
              <option value="24h">24 hours</option>
              <option value="7d">7 days</option>
              <option value="90d">90 days</option>
              <option value="session">Session (ends on app quit or MCP disable)</option>
            </select>
          </label>

          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] text-[var(--text-muted)]">
              Audio recording is off unless you explicitly enable its scope.
            </span>
            <button
              type="button"
              disabled={createDisabled}
              onClick={() => void handleCreateToken()}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-2 text-[11px] font-semibold text-white hover:bg-rose-500 disabled:opacity-45"
            >
              <KeyRound className="h-3.5 w-3.5" />
              {busy === "create" ? "Creating…" : "Generate token"}
            </button>
          </div>
        </section>
      )}

      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            <KeyRound className="h-3.5 w-3.5" />
            Tokens
          </div>
          <div className="flex items-center gap-2">
            {tokens.length > 0 && (
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => setConfirm({ kind: "revokeAll" })}
                className="rounded-lg border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] text-rose-500 hover:bg-rose-500/10 disabled:opacity-45"
              >
                Revoke all
              </button>
            )}
            <button
              type="button"
              disabled={!enabled || busy !== null || createOpen || revealed !== null}
              onClick={openCreateForm}
              className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-rose-500 disabled:opacity-45"
            >
              <Plus className="h-3.5 w-3.5" />
              Create token
            </button>
          </div>
        </div>

        {!enabled && tokens.length === 0 && (
          <div className="rounded-xl border border-dashed border-[var(--border-subtle)] px-3 py-5 text-center text-[11px] text-[var(--text-muted)]">
            Enable local MCP, then create a token for your MCP client.
          </div>
        )}

        {tokens.length > 0 && (
          <div className="space-y-2">
            {tokens.map((token) => (
              <div
                key={token.id}
                className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-bg)] p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate font-semibold">{token.label}</span>
                    <span className="rounded-full border border-[var(--border-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                      {token.session_only ? "Session" : token.expires_at ? "Expires" : "Persistent"}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={!enabled || busy !== null || revealed !== null}
                      onClick={() => setConfirm({ kind: "rotate", token })}
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2 py-1 text-[10px] font-medium hover:bg-black/5 disabled:opacity-45 dark:hover:bg-white/5"
                    >
                      <RotateCcw className="h-3 w-3" />
                      Rotate
                    </button>
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => setConfirm({ kind: "revoke", token })}
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2 py-1 text-[10px] font-medium text-rose-500 hover:bg-rose-500/10 disabled:opacity-45"
                    >
                      <Trash2 className="h-3 w-3" />
                      Revoke
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1">
                  {scopeSummary(token.scopes).map((label) => (
                    <span
                      key={label}
                      className="rounded-md bg-black/5 px-1.5 py-0.5 text-[10px] text-[var(--text-muted)] dark:bg-white/10"
                    >
                      {label}
                    </span>
                  ))}
                </div>
                <div className="grid gap-1 text-[10px] text-[var(--text-muted)] sm:grid-cols-2">
                  <span className="inline-flex items-center gap-1">
                    <Clock className="h-3 w-3" />
                    Created {formatDateTime(token.created_at)}
                  </span>
                  <span>
                    Last used: {token.last_used_at ? formatDateTime(token.last_used_at) : "Never"}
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
                  <div className="truncate font-mono text-[10px] text-[var(--text-muted)]" title={token.approved_client.bridge_requirement}>
                    {token.approved_client.bridge_path}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {confirm && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2.5">
            <div className="text-[11px] text-amber-700 dark:text-amber-300">
              {confirm.kind === "rotate" &&
                `Rotate “${confirm.token.label}”? Existing sessions close immediately and the old token stops working.`}
              {confirm.kind === "revoke" &&
                `Revoke “${confirm.token.label}”? Matching agent sessions close immediately.`}
              {confirm.kind === "revokeAll" &&
                "Revoke all tokens? Every agent session closes immediately."}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => setConfirm(null)}
                className="rounded-lg border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] font-medium hover:bg-black/5 dark:hover:bg-white/10"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void executeConfirm()}
                className="rounded-lg bg-amber-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-amber-500 disabled:opacity-45"
              >
                {busy === "confirm" ? "Working…" : "Confirm"}
              </button>
            </div>
          </div>
        )}
      </section>

      <section className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            <ShieldCheck className="h-3.5 w-3.5" />
            Recent Agent Activity
          </div>
          <button
            type="button"
            disabled={busy !== null || audit.length === 0}
            onClick={() => void handleClearAudit()}
            className="rounded-lg border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] text-[var(--text-muted)] hover:bg-black/5 disabled:opacity-45 dark:hover:bg-white/5"
          >
            Clear
          </button>
        </div>
        <div className="max-h-64 overflow-auto rounded-xl border border-[var(--border-subtle)]">
          {audit.length === 0 ? (
            <div className="px-3 py-5 text-center text-[11px] text-[var(--text-muted)]">
              No MCP activity recorded yet.
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-subtle)]">
              {[...audit].reverse().map((entry, index) => (
                <div
                  key={`${entry.timestamp}-${index}`}
                  className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 px-3 py-2 text-[10px]"
                >
                  <span className="font-mono text-[var(--text-muted)]">
                    {formatDateTime(entry.timestamp)}
                  </span>
                  <span className="font-medium">
                    {entry.action}
                    {entry.token_label ? ` · ${entry.token_label}` : ""}
                  </span>
                  <span className="col-start-2 text-[var(--text-muted)]">
                    {entry.target ? `${entry.target} · ` : ""}
                    <span
                      className={
                        entry.outcome === "ok"
                          ? "text-[var(--text-primary)]"
                          : entry.outcome.startsWith("error") ||
                              entry.outcome.includes("denied") ||
                              entry.outcome.includes("forbidden") ||
                              entry.outcome.includes("timeout")
                            ? "text-rose-500"
                            : ""
                      }
                    >
                      {entry.outcome}
                    </span>
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      <section className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-bg)] px-3.5 py-3 text-[11px] leading-relaxed text-[var(--text-muted)]">
        <div>
          MCP is local-only; no network port is opened. LazyScreenRecorder cannot select browser
          tabs. Use browser automation to select a tab, then capture the window, display, or
          region.
        </div>
        <div>
          Only the signed local <code className="font-mono">lsr-mcp</code> bridge can use a token,
          and a token is bound to the first bridge/client you approve. Turning MCP off, revoking a
          token, or quitting closes sessions, stops agent-controlled recordings/captures, and
          removes the local socket. MCP always starts disabled after relaunch.
        </div>
      </section>

      {toast && (
        <div
          role="status"
          className="pointer-events-none fixed bottom-4 left-1/2 z-[200] -translate-x-1/2 rounded-lg bg-slate-950 px-4 py-2 text-xs font-medium text-slate-100 shadow-xl ring-1 ring-white/15"
        >
          {toast}
        </div>
      )}
    </div>
  );
}
