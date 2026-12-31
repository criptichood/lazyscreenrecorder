import type { McpTokenMetadata, McpTokenScopes } from "../../types";
import type { CustomSelectOption } from "../CustomSelect";

export const DEFAULT_SCOPES: McpTokenScopes = {
  metadata: true,
  screenshot: true,
  record_screen: true,
  record_audio: false,
  manage_recordings: true,
};

export const SKILL_REPO_URL = "https://github.com/criptichood/lazyscreenrecorder-skills";
export const SKILL_INSTALL_COMMAND = "npx skills add criptichood/lazyscreenrecorder-skills";

export const SCOPE_OPTIONS: {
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

export type ExpiryChoice = "session" | "24h" | "7d" | "90d" | "never";

export type AgentPreset =
  | "antigravity"
  | "opencode"
  | "codex"
  | "cursor"
  | "claude_code"
  | "windsurf"
  | "custom";

export const AGENT_PRESET_OPTIONS: CustomSelectOption<AgentPreset>[] = [
  { value: "antigravity", label: "Antigravity" },
  { value: "opencode", label: "OpenCode" },
  { value: "codex", label: "Codex" },
  { value: "cursor", label: "Cursor" },
  { value: "claude_code", label: "Claude Code" },
  { value: "windsurf", label: "Windsurf" },
  { value: "custom", label: "Custom", description: "Type your own agent or client name" },
];

export const EXPIRY_OPTIONS: CustomSelectOption<ExpiryChoice>[] = [
  { value: "never", label: "Never", description: "Revoke manually when done" },
  { value: "24h", label: "24 hours", description: "Expires after one day" },
  { value: "7d", label: "7 days", description: "Expires after one week" },
  { value: "90d", label: "90 days", description: "Expires after 90 days" },
  { value: "session", label: "Session", description: "Ends on app quit or MCP disable" },
];

export type ConfirmAction =
  | { kind: "rotate"; token: McpTokenMetadata }
  | { kind: "revoke"; token: McpTokenMetadata }
  | { kind: "revokeAll" };

export function formatError(err: unknown, fallback: string): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  return fallback;
}

export function formatDateTime(epochSecs: number): string {
  return new Date(epochSecs * 1000).toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function expiryToParams(expiry: ExpiryChoice): {
  persistent: boolean;
  ttl_seconds: number | null;
} {
  if (expiry === "session") return { persistent: false, ttl_seconds: null };
  if (expiry === "24h") return { persistent: true, ttl_seconds: 24 * 3600 };
  if (expiry === "7d") return { persistent: true, ttl_seconds: 7 * 24 * 3600 };
  if (expiry === "90d") return { persistent: true, ttl_seconds: 90 * 24 * 3600 };
  return { persistent: true, ttl_seconds: null };
}

export function scopeSummary(scopes: McpTokenScopes): string[] {
  return SCOPE_OPTIONS.filter((option) => scopes[option.key]).map((option) => option.label);
}
