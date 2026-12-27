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
        <div className="flex max-h-[86vh] flex-col overflow-hidden">
          <div className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-4">
            <div className="flex items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-500">
                <ShieldAlert className="h-5 w-5" />
              </div>
              <div>
                <h2 id="mcp-approval-title" className="text-sm font-semibold">
                  Approve MCP connection?
                </h2>
                <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                  {pending.length > 1
                    ? `1 of ${pending.length} pending requests`
                    : "A local MCP client is requesting access"}
                </p>
              </div>
            </div>
            <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-500">
              Action required
            </span>
          </div>

          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 py-4 text-xs">
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-bg)] px-3 py-2.5">
              <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                Token
              </div>
              <div className="mt-0.5 flex items-center gap-2 font-medium">
                <Bot className="h-3.5 w-3.5 text-rose-500" />
                {current.token_label}
              </div>
            </div>

            <div className="space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-bg)] px-3 py-2.5">
              <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                Connecting bridge
              </div>
              <div className="break-all font-mono text-[11px]">{current.peer.bridge_path}</div>
              <div className="text-[11px] text-[var(--text-muted)]">
                Identifier:{" "}
                <span className="font-mono text-[var(--text-primary)]">
                  {current.peer.bridge_identifier ?? "Unknown"}
                </span>
              </div>
              {current.peer.bridge_requirement && (
                <div className="break-all font-mono text-[10px] leading-relaxed text-[var(--text-muted)]">
                  {current.peer.bridge_requirement}
                </div>
              )}
            </div>

            <div className="space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-bg)] px-3 py-2.5">
              <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                Parent MCP client
              </div>
              <div className="font-medium">
                {current.peer.parent_name ?? "Unknown process"}
              </div>
              <div className="text-[11px] text-[var(--text-muted)]">
                Identifier:{" "}
                <span className="font-mono text-[var(--text-primary)]">
                  {current.peer.parent_identifier ?? "Unknown"}
                </span>
              </div>
              <div className="font-mono text-[10px] text-[var(--text-muted)]">
                PID {current.peer.pid} · UID {current.peer.uid}
              </div>
            </div>

            <div className="flex items-start gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[11px] leading-relaxed text-amber-700 dark:text-amber-300">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                Only approve if you started this MCP client and trust this token. Approval binds
                this token to this bridge and parent client; future connections that differ are
                rejected.
              </span>
            </div>

            {error && (
              <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-500">
                {error}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--surface-bg)] px-5 py-3">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleResolve(false)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-xs font-medium hover:bg-black/5 disabled:opacity-50 dark:hover:bg-white/5"
            >
              <X className="h-3.5 w-3.5" />
              Deny
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleResolve(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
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
