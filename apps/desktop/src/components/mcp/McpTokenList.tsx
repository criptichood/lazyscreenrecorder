import { Clock, KeyRound, Plus, RotateCcw, Trash2 } from "lucide-react";

import type { McpTokenMetadata } from "../../types";
import { type ConfirmAction, formatDateTime, scopeSummary } from "./constants";

export interface McpTokenListProps {
  enabled: boolean;
  tokens: McpTokenMetadata[];
  busy: string | null;
  createOpen: boolean;
  hasRevealed: boolean;
  confirm: ConfirmAction | null;
  onOpenCreate: () => void;
  onConfirmAction: (action: ConfirmAction | null) => void;
  onExecuteConfirm: () => void;
}

export function McpTokenList({
  enabled,
  tokens,
  busy,
  createOpen,
  hasRevealed,
  confirm,
  onOpenCreate,
  onConfirmAction,
  onExecuteConfirm,
}: McpTokenListProps) {
  return (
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
              onClick={() => onConfirmAction({ kind: "revokeAll" })}
              className="button button-glass button-small is-danger"
            >
              Revoke all
            </button>
          )}
          <button
            type="button"
            disabled={!enabled || busy !== null || createOpen || hasRevealed}
            onClick={onOpenCreate}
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
                    disabled={!enabled || busy !== null || hasRevealed}
                    onClick={() => onConfirmAction({ kind: "rotate", token })}
                    className="button button-glass button-small"
                  >
                    <RotateCcw className="h-3 w-3" />
                    Rotate
                  </button>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => onConfirmAction({ kind: "revoke", token })}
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
              onClick={() => onConfirmAction(null)}
              className="button button-glass button-small"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={onExecuteConfirm}
              className="button button-primary button-small"
            >
              {busy === "confirm" ? "Working…" : "Confirm"}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
