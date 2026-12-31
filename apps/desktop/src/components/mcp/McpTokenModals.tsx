import { AlertTriangle, Check, Copy, KeyRound, X } from "lucide-react";

import type { McpCreatedToken, McpSetupInfo, McpTokenScopes } from "../../types";
import { CustomSelect } from "../CustomSelect";
import { ToggleSwitch } from "../ToggleSwitch";
import {
  AGENT_PRESET_OPTIONS,
  EXPIRY_OPTIONS,
  SCOPE_OPTIONS,
  type AgentPreset,
  type ExpiryChoice,
} from "./constants";

export interface McpTokenModalsProps {
  createOpen: boolean;
  revealed: McpCreatedToken | null;
  setup: McpSetupInfo | null;
  busy: string | null;
  error: string | null;
  copiedKey: string | null;
  agentPreset: AgentPreset;
  label: string;
  scopes: McpTokenScopes;
  expiry: ExpiryChoice;
  createDisabled: boolean;
  onClose: () => void;
  onAgentPresetChange: (next: AgentPreset) => void;
  onLabelChange: (value: string) => void;
  onScopesChange: (next: McpTokenScopes) => void;
  onExpiryChange: (next: ExpiryChoice) => void;
  onCreateToken: () => void;
  onCopyText: (text: string, key: string) => void;
}

export function McpTokenModals({
  createOpen,
  revealed,
  setup,
  busy,
  error,
  copiedKey,
  agentPreset,
  label,
  scopes,
  expiry,
  createDisabled,
  onClose,
  onAgentPresetChange,
  onLabelChange,
  onScopesChange,
  onExpiryChange,
  onCreateToken,
  onCopyText,
}: McpTokenModalsProps) {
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
      {createOpen && (
        <div
          className="lsr-mcp-modal-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) onClose();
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
                onClick={onClose}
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
                    onChange={onAgentPresetChange}
                  />
                </div>
                <label className="lsr-field">
                  <span>Token label</span>
                  <input
                    type="text"
                    value={label}
                    maxLength={80}
                    onChange={(e) => onLabelChange(e.target.value)}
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
                      onChange={(checked) =>
                        onScopesChange({ ...scopes, [option.key]: checked })
                      }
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
                  onChange={onExpiryChange}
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
                  onClick={onClose}
                  className="button button-glass button-small"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={createDisabled}
                  onClick={onCreateToken}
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
            if (e.target === e.currentTarget) onClose();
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
                onClick={onClose}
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
                  onClick={() => onCopyText(revealed.token, "token")}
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
                      onClick={() => onCopyText(setupSnippet, "snippet")}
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
                  onClick={onClose}
                  className="button button-primary button-small"
                >
                  Done
                </button>
              </div>
            </footer>
          </div>
        </div>
      )}
    </>
  );
}
