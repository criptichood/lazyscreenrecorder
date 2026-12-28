import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AlertTriangle, Bot, Check, ShieldAlert, X } from "lucide-react";
import { subscribeTauriEvent } from "../platform";
import type { McpPendingApproval } from "../types";

interface McpApprovalDialogProps {
  onToast: (msg: string) => void;
}

function formatError(err: unknown, fallback: string): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  return fallback;
}

export function McpApprovalDialog({ onToast }: McpApprovalDialogProps) {
  const [pending, setPending] = useState<McpPendingApproval[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  const refresh = useCallback(async () => {
    try {
      const list = await invoke<McpPendingApproval[]>("get_mcp_pending_approvals");
      setPending(list);
    } catch {
      setPending([]);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const interval = window.setInterval(() => void refresh(), 1000);
    const unsubscribe = subscribeTauriEvent("mcp-state-changed", () => void refresh());
    return () => {
      window.clearInterval(interval);
      unsubscribe();
    };
  }, [refresh]);

  const current = pending[0] ?? null;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (current && !dialog.open) {
      dialog.showModal();
      void invoke("show_main_window").catch(() => {});
    } else if (!current && dialog.open) {
      dialog.close();
    }
  }, [current]);

  useEffect(() => {
    setError(null);
  }, [current?.id]);

  const handleResolve = async (approve: boolean) => {
    if (!current || busy) return;
    setBusy(true);
    setError(null);
    try {
      const resolved = await invoke<boolean>("resolve_mcp_approval", {
        id: current.id,
        approve,
      });
      if (!resolved) {
        setError("That approval request is no longer active.");
      } else {
        onToast(
          approve
            ? `Approved MCP client for ${current.token_label}`
            : `Denied MCP connection for ${current.token_label}`,
        );
      }
      await refresh();
    } catch (err) {
      setError(formatError(err, "Could not resolve the approval request"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="mcp-approval-dialog"
      aria-labelledby="mcp-approval-title"
      onCancel={(event) => event.preventDefault()}
    >
      {current && (
        <div className="lsr-mcp-approval-shell">
          <div className="lsr-mcp-approval-head">
            <div className="flex items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-amber-400/25 bg-amber-400/10 text-amber-300">
                <ShieldAlert className="h-5 w-5" />
              </div>
              <div>
                <h2 id="mcp-approval-title">Approve MCP connection?</h2>
                <p>
                  {pending.length > 1
                    ? `1 of ${pending.length} pending requests`
                    : "A local MCP client is requesting access"}
                </p>
              </div>
            </div>
            <span className="lsr-status-pill is-pending">Action required</span>
          </div>

          <div className="lsr-mcp-approval-body">
            <div className="lsr-approval-block">
              <div className="lsr-approval-block-label">Token</div>
              <div className="lsr-approval-block-value flex items-center gap-2">
                <Bot className="h-3.5 w-3.5 text-rose-300" />
                {current.token_label}
              </div>
            </div>

            <div className="lsr-approval-block">
              <div className="lsr-approval-block-label">Connecting bridge</div>
              <div className="mono-line">{current.peer.bridge_path}</div>
              <div className="mt-1 text-[12.5px] text-[var(--muted)]">
                Identifier:{" "}
                <span className="font-mono text-[#e7e9ef]">
                  {current.peer.bridge_identifier ?? "Unknown"}
                </span>
              </div>
              {current.peer.bridge_requirement && (
                <div className="mono-line">{current.peer.bridge_requirement}</div>
              )}
            </div>

            <div className="lsr-approval-block">
              <div className="lsr-approval-block-label">Parent MCP client</div>
              <div className="lsr-approval-block-value">
                {current.peer.parent_name ?? "Unknown process"}
              </div>
              <div className="mt-1 text-[12.5px] text-[var(--muted)]">
                Identifier:{" "}
                <span className="font-mono text-[#e7e9ef]">
                  {current.peer.parent_identifier ?? "Unknown"}
                </span>
              </div>
              <div className="mono-line">
                PID {current.peer.pid} · UID {current.peer.uid}
              </div>
            </div>

            <div className="lsr-alert">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                Only approve if you started this MCP client and trust this token. Approval binds
                this token to this bridge and parent client. Future connections that differ are
                rejected.
              </span>
            </div>

            {error && <div className="lsr-alert is-rose">{error}</div>}
          </div>

          <div className="lsr-mcp-approval-foot">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleResolve(false)}
              className="button button-glass button-small"
            >
              <X className="h-3.5 w-3.5" />
              Deny
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleResolve(true)}
              className="button button-primary button-small"
            >
              <Check className="h-3.5 w-3.5" />
              {busy ? "Resolving…" : "Approve connection"}
            </button>
          </div>
        </div>
      )}
    </dialog>
  );
}
