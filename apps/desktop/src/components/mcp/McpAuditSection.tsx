import { invoke } from "@tauri-apps/api/core";
import { BookOpen, Check, Copy, ShieldCheck } from "lucide-react";

import type { McpAuditEntry } from "../../types";
import { SKILL_INSTALL_COMMAND, SKILL_REPO_URL, formatDateTime } from "./constants";

export interface McpAuditSectionProps {
  audit: McpAuditEntry[];
  busy: string | null;
  copiedKey: string | null;
  onCopyText: (text: string, key: string) => void;
  onClearAudit: () => void;
}

export function McpAuditSection({
  audit,
  busy,
  copiedKey,
  onCopyText,
  onClearAudit,
}: McpAuditSectionProps) {
  return (
    <>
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
              onClick={() => onCopyText(SKILL_INSTALL_COMMAND, "skill-install")}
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
            onClick={onClearAudit}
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
    </>
  );
}
