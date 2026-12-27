import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ChevronRight,
  Clock,
  FolderOpen,
  Monitor,
  Play,
  Scissors,
  ShieldCheck,
  Video,
} from "lucide-react";

import { lsrframeUrl, modShortcutLabel, subscribeTauriEvent } from "../platform";
import type {
  BootstrapState,
  CaptureMeta,
  McpPendingApproval,
  McpServerStatus,
  McpStateSnapshot,
  OrphanedRecording,
  ServiceStatus,
} from "../types";

interface HomeWorkspaceProps {
  active: boolean;
  bootstrap: BootstrapState;
  recentCaptures: CaptureMeta[];
  onNewSnip: () => void;
  onFullscreenSnip: () => void;
  onOpenImage: () => void;
  onOpenCapture: (meta: CaptureMeta) => void;
  onOpenLibraryItem: (path: string) => void;
  onNewRecording: () => void;
  onOpenMcpSettings: () => void;
  onOpenGeneralSettings: () => void;
}

function modeBadgeForFilename(name: string): { label: string; cls: string } {
  const lower = name.toLowerCase();
  if (lower.includes("portrait") || lower.includes("mobile")) {
    return { label: "Portrait", cls: "bg-rose-500/15 text-rose-500 dark:text-rose-300" };
  }
  if (lower.includes("region")) {
    return { label: "Region", cls: "bg-sky-500/15 text-sky-400" };
  }
  if (lower.includes("landscape") || lower.includes("desktop")) {
    return { label: "Landscape", cls: "bg-slate-500/15 text-[var(--text-muted)]" };
  }
  if (lower.includes("dual")) {
    return { label: "Dual", cls: "bg-violet-500/15 text-violet-400" };
  }
  return { label: "Video", cls: "bg-slate-500/15 text-[var(--text-muted)]" };
}

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDate(epochSecs: number): string {
  if (!epochSecs) return "";
  return new Date(epochSecs * 1000).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

function captureUrlForId(id: string): string {
  return lsrframeUrl(`/capture/${id}`, Date.now());
}

export function HomeWorkspace({
  active,
  bootstrap,
  recentCaptures,
  onNewSnip,
  onFullscreenSnip,
  onOpenImage,
  onOpenCapture,
  onOpenLibraryItem,
  onNewRecording,
  onOpenMcpSettings,
  onOpenGeneralSettings,
}: HomeWorkspaceProps) {
  const [staged, setStaged] = useState<OrphanedRecording[]>([]);
  const [saved, setSaved] = useState<OrphanedRecording[]>([]);
  const [mcpState, setMcpState] = useState<McpStateSnapshot | null>(null);
  const [mcpServer, setMcpServer] = useState<McpServerStatus | null>(null);
  const [mcpPending, setMcpPending] = useState<McpPendingApproval[]>([]);
  const [serviceStatus, setServiceStatus] = useState<ServiceStatus | null>(null);

  const refreshHome = useCallback(async () => {
    const [stagedList, savedList, state, server, pending, service] = await Promise.all([
      invoke<OrphanedRecording[]>("list_orphaned_recordings").catch(() => []),
      invoke<OrphanedRecording[]>("list_saved_recordings").catch(() => []),
      invoke<McpStateSnapshot>("get_mcp_state").catch(() => null),
      invoke<McpServerStatus>("get_mcp_server_status").catch(() => null),
      invoke<McpPendingApproval[]>("get_mcp_pending_approvals").catch(() => []),
      invoke<ServiceStatus>("get_service_status").catch(() => null),
    ]);
    setStaged(stagedList);
    setSaved(savedList);
    setMcpState(state);
    setMcpServer(server);
    setMcpPending(pending);
    setServiceStatus(service);
  }, []);

  useEffect(() => {
    if (!active) return;
    void refreshHome();
    const interval = window.setInterval(() => void refreshHome(), 2500);
    const unCompleted = subscribeTauriEvent("recording-completed", () => void refreshHome());
    const unFailed = subscribeTauriEvent("recording-failed", () => void refreshHome());
    const unMcp = subscribeTauriEvent("mcp-state-changed", () => void refreshHome());
    return () => {
      window.clearInterval(interval);
      unCompleted();
      unFailed();
      unMcp();
    };
  }, [active, refreshHome]);

  const agentRecording =
    serviceStatus?.recording_active && serviceStatus.recording_origin?.kind === "agent";
  const connectedLabels = mcpServer?.connected_labels ?? [];
  const mcpStatus = agentRecording
    ? "Agent recording active"
    : !mcpState?.enabled
      ? "Off"
      : mcpPending.length > 0 || (mcpServer?.pending_approvals ?? 0) > 0
        ? "Approval pending"
        : connectedLabels.length > 0
          ? `Connected: ${connectedLabels.join(", ")}`
          : "Enabled, waiting for client";

  const primaryDisplay = bootstrap.displays.find((d) => d.is_primary) ?? bootstrap.displays[0];

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-5">
        <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <button
            type="button"
            onClick={onNewSnip}
            className="flex items-center gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-4 py-3.5 text-left transition hover:border-rose-500/50"
          >
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-rose-600/15 text-rose-500">
              <Scissors className="h-4 w-4" />
            </span>
            <span className="min-w-0">
              <span className="block text-xs font-semibold">New Snip</span>
              <span className="block text-[10px] text-[var(--text-muted)]">
                {modShortcutLabel("Option+S")}
              </span>
            </span>
          </button>
          <button
            type="button"
            onClick={onFullscreenSnip}
            className="flex items-center gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-4 py-3.5 text-left transition hover:border-rose-500/50"
          >
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-rose-600/15 text-rose-500">
              <Monitor className="h-4 w-4" />
            </span>
            <span className="min-w-0">
              <span className="block text-xs font-semibold">Capture Full Screen</span>
              <span className="block truncate text-[10px] text-[var(--text-muted)]">
                {primaryDisplay?.name ?? "Primary display"}
              </span>
            </span>
          </button>
          <button
            type="button"
            onClick={onNewRecording}
            className="flex items-center gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-4 py-3.5 text-left transition hover:border-rose-500/50"
          >
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-rose-600/15 text-rose-500">
              <Video className="h-4 w-4" />
            </span>
            <span className="min-w-0">
              <span className="block text-xs font-semibold">Start Recording</span>
              <span className="block text-[10px] text-[var(--text-muted)]">
                Record screen or region
              </span>
            </span>
          </button>
          <button
            type="button"
            onClick={onOpenImage}
            className="flex items-center gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-4 py-3.5 text-left transition hover:border-rose-500/50"
          >
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-rose-600/15 text-rose-500">
              <FolderOpen className="h-4 w-4" />
            </span>
            <span className="min-w-0">
              <span className="block text-xs font-semibold">Open Image</span>
              <span className="block text-[10px] text-[var(--text-muted)]">Annotate a file</span>
            </span>
          </button>
        </section>

        <div className="grid gap-5 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
          <section className="flex flex-col rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-panel)]">
            <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-3">
              <div>
                <div className="text-xs font-semibold">Needs Review</div>
                <div className="text-[10px] text-[var(--text-muted)]">
                  Staged recordings waiting to be saved or exported
                </div>
              </div>
              <span className="rounded-md bg-black/5 px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)] dark:bg-white/10">
                {staged.length}
              </span>
            </div>
            {staged.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 py-8 text-center text-[11px] text-[var(--text-muted)]">
                <span>No staged recordings waiting for review.</span>
                <button
                  type="button"
                  onClick={onNewRecording}
                  className="rounded-lg border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] font-medium hover:bg-black/5 dark:hover:bg-white/5"
                >
                  Start a recording
                </button>
              </div>
            ) : (
              <div className="divide-y divide-[var(--border-subtle)]">
                {staged.slice(0, 5).map((item) => {
                  const badge = modeBadgeForFilename(item.filename);
                  return (
                    <button
                      key={item.path}
                      type="button"
                      onClick={() => onOpenLibraryItem(item.path)}
                      className="flex w-full items-center gap-3 px-4 py-2.5 text-left transition hover:bg-black/5 dark:hover:bg-white/5"
                    >
                      <span
                        className={`shrink-0 rounded px-1.5 py-0.5 text-[9px] font-semibold ${badge.cls}`}
                      >
                        {badge.label}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-mono text-[11px]">
                          {item.filename}
                        </span>
                        <span className="mt-0.5 flex items-center gap-1 text-[10px] text-[var(--text-muted)]">
                          <Clock className="h-2.5 w-2.5" />
                          {formatDate(item.modified_epoch_secs)} · {formatBytes(item.size_bytes)}
                        </span>
                      </span>
                      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          <div className="flex flex-col gap-5">
            <section className="flex flex-col gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold">
                  <ShieldCheck className="h-3.5 w-3.5 text-rose-500" />
                  Local MCP
                </div>
                <span
                  className={`h-2 w-2 rounded-full ${
                    agentRecording
                      ? "animate-pulse bg-rose-500"
                      : mcpState?.enabled
                        ? "bg-rose-500"
                        : "bg-slate-400"
                  }`}
                />
              </div>
              <div className="text-[11px] text-[var(--text-muted)]">{mcpStatus}</div>
              <button
                type="button"
                onClick={onOpenMcpSettings}
                className="mt-1 inline-flex w-fit items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] font-medium hover:bg-black/5 dark:hover:bg-white/5"
              >
                {mcpState?.enabled ? "Manage MCP" : "Set up MCP"}
                <ChevronRight className="h-3 w-3" />
              </button>
            </section>

            <section className="flex flex-col gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-4">
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-semibold">Recent Snips</div>
                <button
                  type="button"
                  onClick={onOpenGeneralSettings}
                  className="text-[10px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  Settings
                </button>
              </div>
              {recentCaptures.length === 0 ? (
                <div className="py-3 text-[11px] text-[var(--text-muted)]">
                  Captures you take this session appear here.
                </div>
              ) : (
                <div className="grid grid-cols-3 gap-2">
                  {recentCaptures.slice(0, 3).map((capture) => (
                    <button
                      key={capture.id}
                      type="button"
                      onClick={() => onOpenCapture(capture)}
                      className="group flex min-w-0 flex-col gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-bg)] p-1.5 text-left transition hover:border-rose-500/50"
                    >
                      <img
                        src={captureUrlForId(capture.id)}
                        alt=""
                        className="h-16 w-full rounded object-cover ring-1 ring-black/10"
                      />
                      <span className="truncate text-[10px] font-medium">{capture.label}</span>
                      <span className="font-mono text-[9px] text-[var(--text-muted)]">
                        {capture.width}×{capture.height}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </section>
          </div>
        </div>

        <section className="flex flex-col rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-panel)]">
          <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-3">
            <div>
              <div className="text-xs font-semibold">Saved Recordings</div>
              <div className="text-[10px] text-[var(--text-muted)]">
                Recent files from your save folder
              </div>
            </div>
            {bootstrap.settings.default_save_dir && (
              <button
                type="button"
                onClick={() =>
                  void invoke("reveal_in_finder", {
                    path: bootstrap.settings.default_save_dir ?? "",
                  }).catch(() => undefined)
                }
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1 text-[10px] font-medium hover:bg-black/5 dark:hover:bg-white/5"
              >
                <FolderOpen className="h-3 w-3" />
                Open Folder
              </button>
            )}
          </div>
          {saved.length === 0 ? (
            <div className="px-4 py-6 text-center text-[11px] text-[var(--text-muted)]">
              Saved recordings in your save folder will appear here.
            </div>
          ) : (
            <div className="grid gap-1 p-2 md:grid-cols-2">
              {saved.slice(0, 6).map((item) => {
                const badge = modeBadgeForFilename(item.filename);
                return (
                  <button
                    key={item.path}
                    type="button"
                    onClick={() => onOpenLibraryItem(item.path)}
                    className="flex items-center gap-3 rounded-lg px-2.5 py-2 text-left transition hover:bg-black/5 dark:hover:bg-white/5"
                  >
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-black/5 text-[var(--text-muted)] dark:bg-white/10">
                      <Play className="h-3.5 w-3.5" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-mono text-[11px]">{item.filename}</span>
                      <span className="mt-0.5 flex items-center gap-1 text-[10px] text-[var(--text-muted)]">
                        <span className={`rounded px-1 py-0.5 text-[9px] font-semibold ${badge.cls}`}>
                          {badge.label}
                        </span>
                        {formatDate(item.modified_epoch_secs)} · {formatBytes(item.size_bytes)}
                      </span>
                    </span>
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                  </button>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
