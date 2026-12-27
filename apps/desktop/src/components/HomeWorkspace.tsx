import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ChevronRight,
  FolderOpen,
  Image as ImageIcon,
  Monitor,
  Play,
  Plus,
  Scissors,
  Video,
} from "lucide-react";

import { formatHotkeyLabel } from "../hotkey";
import { lsrframeUrl, subscribeTauriEvent } from "../platform";
import type { BootstrapState, CaptureMeta, OrphanedRecording } from "../types";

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
  onOpenGeneralSettings: () => void;
}

const IS_MAC = navigator.userAgent.includes("Mac");

function modeBadgeForFilename(name: string): { label: string; kind: string } {
  const lower = name.toLowerCase();
  if (lower.includes("portrait") || lower.includes("mobile")) {
    return { label: "Portrait", kind: "portrait" };
  }
  if (lower.includes("region")) {
    return { label: "Region", kind: "region" };
  }
  if (lower.includes("landscape") || lower.includes("desktop")) {
    return { label: "Landscape", kind: "landscape" };
  }
  if (lower.includes("dual")) {
    return { label: "Dual", kind: "dual" };
  }
  return { label: "Video", kind: "video" };
}

function recordingTitle(name: string): string {
  const kind = modeBadgeForFilename(name).kind;
  if (kind === "dual") return "Dual Mode Recording";
  if (kind === "portrait") return "Portrait Recording";
  if (kind === "region") return "Region Recording";
  if (kind === "landscape") return "Desktop Recording";
  return "Screen Recording";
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
  return lsrframeUrl(`/capture/${id}`);
}

function thumbVariant(index: number): string {
  const variants = ["violet", "rose", "blue"];
  return variants[index % variants.length];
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
  onOpenGeneralSettings,
}: HomeWorkspaceProps) {
  const [staged, setStaged] = useState<OrphanedRecording[]>([]);
  const [saved, setSaved] = useState<OrphanedRecording[]>([]);

  const refreshHome = useCallback(async () => {
    const [stagedList, savedList] = await Promise.all([
      invoke<OrphanedRecording[]>("list_orphaned_recordings").catch(() => []),
      invoke<OrphanedRecording[]>("list_saved_recordings").catch(() => []),
    ]);
    setStaged(stagedList);
    setSaved(savedList);
  }, []);

  useEffect(() => {
    if (!active) return;
    void refreshHome();
    const interval = window.setInterval(() => void refreshHome(), 2500);
    const unCompleted = subscribeTauriEvent("recording-completed", () => void refreshHome());
    const unFailed = subscribeTauriEvent("recording-failed", () => void refreshHome());
    return () => {
      window.clearInterval(interval);
      unCompleted();
      unFailed();
    };
  }, [active, refreshHome]);

  const primaryDisplay = bootstrap.displays.find((d) => d.is_primary) ?? bootstrap.displays[0];
  const featured = staged[0] ?? null;
  const queue = staged.slice(1, 3);
  const featuredBadge = featured ? modeBadgeForFilename(featured.filename) : null;
  const snipHotkey = formatHotkeyLabel(bootstrap.settings.snip_hotkey, IS_MAC);
  const recordHotkey = formatHotkeyLabel(bootstrap.settings.record_hotkey, IS_MAC);

  return (
    <div className="home-view">
      <div className="home-grid">
        <section className="hero-card glass-panel">
          <span className="hero-lens" aria-hidden="true" />
          <span className="hero-sheen" aria-hidden="true" />
          <div className="hero-copy">
            <span className="eyebrow">
              <span className="pulse-dot" />
              Studio ready
            </span>
            <h2 className="hero-title">
              Capture it clean.
              <br />
              <span className="gradient-text">Then make it clear.</span>
            </h2>
            <p className="hero-description">
              Annotate a snip in seconds, or record once and frame it for desktop and mobile
              without leaving your Mac.
            </p>
          </div>

          <div className="hero-actions">
            <button className="action-tile is-primary" type="button" onClick={onNewSnip}>
              <span className="action-icon">
                <Scissors className="h-4 w-4" />
              </span>
              <span className="action-copy">
                <strong>New snip</strong>
                <small>Region capture</small>
              </span>
              {snipHotkey && <kbd>{snipHotkey}</kbd>}
            </button>

            <button className="action-tile" type="button" onClick={onNewRecording}>
              <span className="action-icon">
                <Video className="h-4 w-4" />
              </span>
              <span className="action-copy">
                <strong>Start recording</strong>
                <small>Desktop and mobile framing</small>
              </span>
              {recordHotkey && <kbd>{recordHotkey}</kbd>}
            </button>

            <button className="action-tile is-compact" type="button" onClick={onOpenImage}>
              <span className="action-icon">
                <ImageIcon className="h-4 w-4" />
              </span>
              <span className="action-copy">
                <strong>Open image</strong>
                <small>PNG, JPG or WebP</small>
              </span>
            </button>

            <button className="action-tile is-compact" type="button" onClick={onFullscreenSnip}>
              <span className="action-icon">
                <Monitor className="h-4 w-4" />
              </span>
              <span className="action-copy">
                <strong>Full screen</strong>
                <small>{primaryDisplay?.name ?? "Primary display"}</small>
              </span>
            </button>
          </div>
        </section>

        <aside className="queue-card glass-panel">
          <div className="card-head">
            <div>
              <span className="eyebrow">Needs review</span>
              <h2>
                {staged.length} staged recording{staged.length === 1 ? "" : "s"}
              </h2>
            </div>
            <button className="text-button" type="button" onClick={() => featured && onOpenLibraryItem(featured.path)} disabled={!featured}>
              View all
              <ChevronRight className="h-3 w-3" />
            </button>
          </div>

          {featured && featuredBadge ? (
            <>
              <article className="featured-clip">
                <button
                  className={`featured-poster ${featuredBadge.kind === "dual" ? "poster-dual" : ""}`}
                  type="button"
                  onClick={() => onOpenLibraryItem(featured.path)}
                  aria-label={`Open ${featured.filename}`}
                >
                  <span className="poster-glow" aria-hidden="true" />
                  <span className="poster-desktop">
                    <span className="poster-window-bar" />
                    <span className="poster-window-lines" />
                  </span>
                  <span className="poster-phone">
                    <span className="poster-window-lines" />
                  </span>
                  <span className="clip-badge">
                    {featuredBadge.kind === "dual" ? "Dual master" : featuredBadge.label}
                  </span>
                  <span className="poster-play">
                    <Play className="h-3.5 w-3.5 fill-current" />
                  </span>
                </button>

                <div className="clip-meta">
                  <div>
                    <strong>{recordingTitle(featured.filename)}</strong>
                    <span>
                      {formatDate(featured.modified_epoch_secs)} · {formatBytes(featured.size_bytes)}
                    </span>
                  </div>
                  <span className="quality-dot" title="Ready to export" />
                </div>

                <div className="clip-actions">
                  <button
                    className="button button-primary button-small"
                    type="button"
                    onClick={() => onOpenLibraryItem(featured.path)}
                  >
                    <Play className="h-3.5 w-3.5" />
                    Review and export
                  </button>
                  <button
                    className="icon-button"
                    type="button"
                    title="Open save folder"
                    aria-label="Open save folder"
                    onClick={() =>
                      void invoke("reveal_in_finder", {
                        path: bootstrap.settings.default_save_dir ?? "",
                      }).catch(() => undefined)
                    }
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                  </button>
                </div>
              </article>

              {queue.length > 0 && (
                <div className="queue-list">
                  {queue.map((item, index) => (
                    <button
                      key={item.path}
                      className="queue-row"
                      type="button"
                      onClick={() => onOpenLibraryItem(item.path)}
                    >
                      <span className={`queue-thumb thumb-${thumbVariant(index)}`} />
                      <span className="queue-copy">
                        <strong>{recordingTitle(item.filename)}</strong>
                        <small>
                          {formatDate(item.modified_epoch_secs)} · {formatBytes(item.size_bytes)}
                        </small>
                      </span>
                      <ChevronRight className="queue-arrow h-3 w-3" />
                    </button>
                  ))}
                </div>
              )}
            </>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-[19px] border border-dashed border-white/10 px-5 py-7 text-center">
              <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-rose-400/20 bg-rose-500/10 text-rose-200">
                <Video className="h-4 w-4" />
              </span>
              <div>
                <div className="text-[11.5px] font-semibold">No recordings waiting for review</div>
                <p className="mt-1 text-[10px] leading-relaxed text-[var(--muted)]">
                  Stop a recording and it will appear here, ready to export.
                </p>
              </div>
              <button className="button button-glass button-small" type="button" onClick={onNewRecording}>
                <Plus className="h-3.5 w-3.5" />
                Start a recording
              </button>
            </div>
          )}
        </aside>
      </div>

      <div className="home-lower">
        <section className="shelf-card glass-panel">
          <div className="card-head">
            <div>
              <span className="eyebrow">Recent snips</span>
              <h2>Last captures</h2>
            </div>
            <button className="text-button" type="button" onClick={onOpenGeneralSettings}>
              Snip settings
              <ChevronRight className="h-3 w-3" />
            </button>
          </div>

          {recentCaptures.length === 0 ? (
            <div className="lsr-empty-strip">
              <span className="lsr-empty-item-icon">
                <Scissors className="h-4 w-4" />
              </span>
              <div className="lsr-empty-item-copy">
                <strong>No snips yet</strong>
                <span>Take a snip or open an image to start annotating.</span>
              </div>
              <button className="button button-glass button-small" type="button" onClick={onNewSnip}>
                New snip
              </button>
            </div>
          ) : (
            <div className="recent-strip">
              {recentCaptures.slice(0, 3).map((capture) => (
                <button
                  key={capture.id}
                  className="snip-card"
                  type="button"
                  onClick={() => onOpenCapture(capture)}
                >
                  <span className="snip-thumb">
                    <img src={captureUrlForId(capture.id)} alt="" />
                  </span>
                  <span className="snip-info">
                    <strong>{capture.label}</strong>
                    <small>
                      {capture.width}×{capture.height}
                    </small>
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>

        <section className="saved-card glass-panel">
          <div className="card-head">
            <div>
              <span className="eyebrow">Saved recordings</span>
              <h2>From your folder</h2>
            </div>
            {bootstrap.settings.default_save_dir && (
              <button
                className="icon-button"
                type="button"
                title="Open save folder"
                aria-label="Open save folder"
                onClick={() =>
                  void invoke("reveal_in_finder", {
                    path: bootstrap.settings.default_save_dir ?? "",
                  }).catch(() => undefined)
                }
              >
                <FolderOpen className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {saved.length === 0 ? (
            <div className="clip-empty">
              Saved recordings in your save folder will appear here.
            </div>
          ) : (
            <div className="saved-list">
              {saved.slice(0, 4).map((item, index) => {
                const badge = modeBadgeForFilename(item.filename);
                return (
                  <button
                    key={item.path}
                    className="saved-row"
                    type="button"
                    onClick={() => onOpenLibraryItem(item.path)}
                  >
                    <span className={`saved-thumb saved-art-${thumbVariant(index)}`}>
                      <span className="saved-art-lines" />
                    </span>
                    <span className="saved-copy">
                      <strong>{item.filename}</strong>
                      <small>
                        {badge.label} · {formatDate(item.modified_epoch_secs)} ·{" "}
                        {formatBytes(item.size_bytes)}
                      </small>
                    </span>
                    <Play className="saved-arrow h-3 w-3 fill-current" />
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
