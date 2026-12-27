import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Clock,
  FolderOpen,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  Plus,
  RefreshCw,
  Search,
  X,
} from "lucide-react";

import { lsrframeUrl } from "../platform";
import type {
  AppSettings,
  CompletedRecording,
  DisplayInfo,
  DualExportResult,
  EncoderCapability,
  OrphanedRecording,
  QualityPreset,
} from "../types";
import type { VideoMotion } from "../videoMotion";
import { ReviewWorkspace, type LibraryPreviewItem } from "./ReviewWorkspace";
import { VideoThumbnail } from "./VideoThumbnail";

export interface LibraryTarget {
  path?: string;
  completed?: CompletedRecording;
  nonce: number;
}

interface LibraryWorkspaceProps {
  active: boolean;
  settings: AppSettings;
  displays: DisplayInfo[];
  encoders: EncoderCapability[];
  target: LibraryTarget | null;
  onToast: (msg: string) => void;
  onNewRecording: () => void;
}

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

function thumbVariantForKind(kind: string, index: number): string {
  if (kind === "dual") return index % 2 === 0 ? "library" : "violet";
  if (kind === "region") return "blue";
  if (kind === "portrait") return "rose";
  return index % 2 === 0 ? "violet" : "rose";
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

function defaultPresetForDisplay(display: DisplayInfo | undefined): QualityPreset | undefined {
  if (!display) return undefined;
  return {
    id: "you_tube1080p",
    label: "1920×1080",
    width: 1920,
    height: 1080,
    is_portrait: false,
    bitrate_30fps_mbps: 8,
    bitrate_60fps_mbps: 12,
    selectable: true,
    warning: null,
  };
}

export function LibraryWorkspace({
  active,
  settings,
  displays,
  encoders,
  target,
  onToast,
  onNewRecording,
}: LibraryWorkspaceProps) {
  const [staged, setStaged] = useState<OrphanedRecording[]>([]);
  const [saved, setSaved] = useState<OrphanedRecording[]>([]);
  const [tab, setTab] = useState<"staged" | "saved">("staged");
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [completed, setCompleted] = useState<CompletedRecording | null>(null);
  const [previewingItem, setPreviewingItem] = useState<LibraryPreviewItem | null>(null);
  const [previewNonce, setPreviewNonce] = useState(0);
  const [previewMotion, setPreviewMotion] = useState<VideoMotion | null>(null);
  const [exportingDual, setExportingDual] = useState(false);
  const [mobileOffsetRatio, setMobileOffsetRatio] = useState(0);
  const [applyingTarget, setApplyingTarget] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [drawerCollapsed, setDrawerCollapsed] = useState(false);
  const [search, setSearch] = useState("");
  const handledTargetNonceRef = useRef(0);

  const refreshLibrary = useCallback(async () => {
    setRefreshing(true);
    try {
      const [stagedList, savedList] = await Promise.all([
        invoke<OrphanedRecording[]>("list_orphaned_recordings").catch(() => []),
        invoke<OrphanedRecording[]>("list_saved_recordings").catch(() => []),
      ]);
      setStaged(stagedList);
      setSaved(savedList);
      return { stagedList, savedList };
    } finally {
      setRefreshing(false);
    }
  }, []);

  const selectItem = useCallback(
    async (
      item: OrphanedRecording,
      isStaged: boolean,
      knownCompleted?: CompletedRecording | null,
    ) => {
      try {
        await invoke("load_preview_video", { path: item.path });
        setPreviewNonce(Date.now());
        setSelectedPath(item.path);
        setPreviewingItem({
          filename: item.filename,
          path: item.path,
          size_bytes: item.size_bytes,
          isStaged,
        });
        const isDualMaster =
          Boolean(knownCompleted?.is_dual_mode) ||
          (isStaged && item.filename.includes("rec_dual_"));
        if (isDualMaster) {
          const display = displays.find((d) => d.is_primary) ?? displays[0];
          const fallback: CompletedRecording = {
            video_path: item.path,
            separate_audio_path: null,
            duration_ms: 0,
            width: display?.physical_width ?? 1920,
            height: display?.physical_height ?? 1080,
            fps: 60,
            size_bytes: item.size_bytes,
            active_encoder: encoders[0]?.display_name ?? "Hardware Encoder",
            is_dual_mode: true,
            follow_mouse: item.has_motion ?? false,
          };
          setCompleted(knownCompleted ?? fallback);
        } else {
          setCompleted(null);
        }
      } catch (err) {
        onToast(typeof err === "string" ? err : "Could not load video preview");
      }
    },
    [displays, encoders, onToast],
  );

  useEffect(() => {
    if (!active) return;
    void refreshLibrary();
  }, [active, refreshLibrary]);

  useEffect(() => {
    if (!active || !target || target.nonce === handledTargetNonceRef.current) return;
    handledTargetNonceRef.current = target.nonce;
    setApplyingTarget(true);
    void (async () => {
      try {
        const { stagedList, savedList } = await refreshLibrary();
        const targetPath = target.path ?? target.completed?.video_path;
        const stagedItem = stagedList.find((item) => item.path === targetPath);
        const savedItem = savedList.find((item) => item.path === targetPath);
        if (stagedItem) {
          setTab("staged");
          await selectItem(stagedItem, true, target.completed);
        } else if (savedItem) {
          setTab("saved");
          await selectItem(savedItem, false, null);
        } else if (target.completed && targetPath) {
          const filename = targetPath.split(/[\\/]/).pop() ?? targetPath;
          setTab("staged");
          setSelectedPath(targetPath);
          setPreviewingItem({
            filename,
            path: targetPath,
            size_bytes: target.completed.size_bytes,
            isStaged: true,
          });
          setCompleted(target.completed);
          await invoke("load_preview_video", { path: targetPath }).catch(() => {});
          setPreviewNonce(Date.now());
        }
      } finally {
        setApplyingTarget(false);
      }
    })();
  }, [active, target, refreshLibrary, selectItem]);

  useEffect(() => {
    if (!active || applyingTarget || selectedPath) return;
    const list = tab === "staged" ? staged : saved;
    if (list.length > 0) {
      void selectItem(list[0], tab === "staged");
    }
  }, [active, applyingTarget, tab, staged, saved, selectedPath, selectItem]);

  useEffect(() => {
    let cancelled = false;
    setPreviewMotion(null);
    if (!previewingItem?.path) return;
    invoke<VideoMotion | null>("get_preview_motion")
      .then((motion) => {
        if (!cancelled) setPreviewMotion(motion);
      })
      .catch(() => {
        if (!cancelled) setPreviewMotion(null);
      });
    return () => {
      cancelled = true;
    };
  }, [previewNonce, previewingItem?.path]);

  const clearSelection = () => {
    setSelectedPath(null);
    setCompleted(null);
    setPreviewingItem(null);
    setPreviewMotion(null);
  };

  const switchTab = (next: "staged" | "saved") => {
    if (next === tab) return;
    setTab(next);
    clearSelection();
  };

  const handleSaveRecording = async (
    videoPath: string,
    separateAudioPath: string | null,
    forceDialog = false,
  ) => {
    try {
      const cmd =
        !forceDialog && settings.default_save_dir
          ? "quick_save_recording"
          : "save_recording_dialog";
      const res = await invoke<{ video_path: string; audio_path: string | null } | null>(cmd, {
        videoPath,
        separateAudioPath,
      });
      if (res) {
        const extra = res.audio_path ? " + separate audio" : "";
        const shortName = res.video_path.split(/[\\/]/).pop() ?? res.video_path;
        onToast(`Saved ${shortName}${extra}`);
        await refreshLibrary();
        clearSelection();
      }
    } catch (err) {
      onToast(typeof err === "string" ? err : "Failed to save recording");
    }
  };

  const handleDiscard = async (path: string) => {
    try {
      await invoke("discard_staged_recording", { path });
      onToast("Staged recording discarded");
      await refreshLibrary();
      if (selectedPath === path) clearSelection();
    } catch (err) {
      onToast(typeof err === "string" ? err : "Failed to discard recording");
    }
  };

  const handleRevealInFinder = (path: string) => {
    void invoke("reveal_in_finder", { path }).catch((err) =>
      onToast(typeof err === "string" ? err : "Could not open folder"),
    );
  };

  const handleExportSingleVariant = async (variant: "desktop" | "mobile") => {
    if (!completed) return;
    setExportingDual(true);
    try {
      const activeDisplay = displays.find((d) => d.is_primary) ?? displays[0];
      const activePreset = defaultPresetForDisplay(activeDisplay);
      const mobileSharp = completed.height >= 1920;
      const res = await invoke<DualExportResult | null>("export_single_variant_dialog", {
        variant,
        masterPath: completed.video_path,
        masterWidth: completed.width,
        masterHeight: completed.height,
        fps: completed.fps,
        desktopWidth: activePreset?.width ?? 1920,
        desktopHeight: activePreset?.height ?? 1080,
        mobileWidth: mobileSharp ? 1080 : 720,
        mobileHeight: mobileSharp ? 1920 : 1280,
        mobileOffsetRatio,
      });
      if (res) {
        const secs = (res.elapsed_ms / 1000).toFixed(1);
        onToast(
          variant === "desktop"
            ? `Saved Desktop 16:9 video in ${secs}s`
            : `Saved Mobile 9:16 video in ${secs}s`,
        );
        await refreshLibrary();
      }
    } catch (err) {
      onToast(typeof err === "string" ? err : `Failed to export ${variant} video`);
    } finally {
      setExportingDual(false);
    }
  };

  const handleExportDual = async () => {
    if (!completed) return;
    setExportingDual(true);
    try {
      const activeDisplay = displays.find((d) => d.is_primary) ?? displays[0];
      const activePreset = defaultPresetForDisplay(activeDisplay);
      const mobileSharp = completed.height >= 1920;
      const res = await invoke<DualExportResult | null>("export_dual_dialog", {
        masterPath: completed.video_path,
        separateAudioPath: completed.separate_audio_path,
        masterWidth: completed.width,
        masterHeight: completed.height,
        fps: completed.fps,
        desktopWidth: activePreset?.width ?? 1920,
        desktopHeight: activePreset?.height ?? 1080,
        mobileWidth: mobileSharp ? 1080 : 720,
        mobileHeight: mobileSharp ? 1920 : 1280,
        mobileOffsetRatio,
      });
      if (res) {
        const secs = (res.elapsed_ms / 1000).toFixed(1);
        const extra = res.audio_path ? " + audio" : "";
        onToast(`Exported Desktop + Mobile${extra} in ${secs}s`);
        await refreshLibrary();
        clearSelection();
      }
    } catch (err) {
      onToast(typeof err === "string" ? err : "Dual export failed");
    } finally {
      setExportingDual(false);
    }
  };

  const openDetachedPlayer = async (
    crop: "none" | "portrait",
    title: string,
    path?: string,
  ) => {
    const targetPath = path ?? previewingItem?.path;
    if (!targetPath) return;
    try {
      await invoke("open_player_window", {
        path: targetPath,
        title,
        crop,
        offset: mobileOffsetRatio,
      });
    } catch (err) {
      onToast(typeof err === "string" ? err : "Could not open player window");
    }
  };

  const previewUrl = lsrframeUrl("/staging-video", previewNonce);
  const activeDisplay = displays.find((d) => d.is_primary) ?? displays[0];
  const activePreset = defaultPresetForDisplay(activeDisplay);
  const currentList = tab === "staged" ? staged : saved;
  const filteredList = currentList.filter((item) => {
    const query = search.trim().toLowerCase();
    if (!query) return true;
    return `${item.filename} ${modeBadgeForFilename(item.filename).label}`
      .toLowerCase()
      .includes(query);
  });

  return (
    <div className="lsr-library-root">
      <div className={`library-layout ${drawerCollapsed ? "is-drawer-collapsed" : ""}`}>
        <aside className="clip-drawer glass-panel" aria-label="Clip browser">
          <div className="drawer-header">
            <div className="segmented segmented-tabs" role="tablist" aria-label="Library source">
              <button
                type="button"
                role="tab"
                aria-selected={tab === "staged"}
                className={tab === "staged" ? "is-active" : ""}
                onClick={() => switchTab("staged")}
              >
                Staged <span>{staged.length}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "saved"}
                className={tab === "saved" ? "is-active" : ""}
                onClick={() => switchTab("saved")}
              >
                Saved <span>{saved.length}</span>
              </button>
            </div>
            <button
              type="button"
              className="icon-button"
              title="Collapse clip browser"
              aria-label="Collapse clip browser"
              onClick={() => setDrawerCollapsed(true)}
            >
              <PanelLeftClose className="h-3.5 w-3.5" />
            </button>
          </div>

          <label className="search-field">
            <Search className="h-3.5 w-3.5" />
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search clips"
              autoComplete="off"
            />
            {search && (
              <button
                type="button"
                className="lsr-drawer-search-clear"
                aria-label="Clear search"
                onClick={() => setSearch("")}
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </label>

          <div className="clip-list">
            {filteredList.length === 0 ? (
              <div className="clip-empty">
                {search.trim()
                  ? "No clips match this search. Try another name or switch tabs."
                  : tab === "staged"
                    ? "No recordings waiting for review. Stop a recording to see it here."
                    : "No saved recordings in your save folder yet."}
              </div>
            ) : (
              filteredList.map((item, index) => {
                const badge = modeBadgeForFilename(item.filename);
                const selected = selectedPath === item.path;
                return (
                  <button
                    key={item.path}
                    type="button"
                    onClick={() => void selectItem(item, tab === "staged")}
                    className={`clip-card ${selected ? "is-selected" : ""}`}
                  >
                    <span
                      className={`clip-thumb clip-thumb-${thumbVariantForKind(badge.kind, index)}`}
                    >
                      <VideoThumbnail path={item.path} className="clip-thumb-img" />
                    </span>
                    <span className="clip-copy">
                      <span className="clip-title-row">
                        <span className={`clip-kind kind-${badge.kind}`}>{badge.label}</span>
                        <span className="clip-size">{formatBytes(item.size_bytes)}</span>
                      </span>
                      <span className="clip-name" title={item.filename}>
                        {item.filename}
                      </span>
                      <span className="clip-sub">
                        <Clock className="h-2.5 w-2.5" />
                        <span>
                          {formatDate(item.modified_epoch_secs)} ·{" "}
                          {tab === "staged" ? "Waiting for review" : "Saved"}
                        </span>
                      </span>
                    </span>
                  </button>
                );
              })
            )}
          </div>

          <div className="drawer-footer">
            <div className="lsr-drawer-footer-row">
              <button
                type="button"
                className="icon-button"
                title="Refresh library"
                aria-label="Refresh library"
                onClick={() => void refreshLibrary()}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
              </button>
              <button
                type="button"
                className="button button-primary button-full"
                onClick={onNewRecording}
              >
                <Plus className="h-3.5 w-3.5" />
                New recording
              </button>
            </div>
          </div>
        </aside>

        <div className="library-main">
          <button
            type="button"
            className="drawer-reopen glass-float"
            aria-label="Show clip browser"
            title="Show clips"
            onClick={() => setDrawerCollapsed(false)}
          >
            <PanelLeftOpen className="h-3.5 w-3.5" />
            <span>Clips</span>
          </button>

          {completed || previewingItem ? (
            <ReviewWorkspace
              completed={completed}
              previewingItem={previewingItem}
              previewUrl={previewUrl}
              previewMotion={previewMotion}
              mobileOffsetRatio={mobileOffsetRatio}
              onMobileOffsetRatioChange={setMobileOffsetRatio}
              settings={settings}
              activePreset={activePreset}
              exportingDual={exportingDual}
              onExportVariant={(variant) => void handleExportSingleVariant(variant)}
              onExportDual={() => void handleExportDual()}
              onSaveRecording={(videoPath, audioPath, forceDialog) =>
                void handleSaveRecording(videoPath, audioPath, forceDialog)
              }
              onDiscard={(path) => void handleDiscard(path)}
              onRevealInFinder={handleRevealInFinder}
              onOpenDetached={(crop, title, path) => void openDetachedPlayer(crop, title, path)}
              onNewRecording={onNewRecording}
            />
          ) : (
            <section className="preview-shell glass-panel lsr-preview-empty">
              <span className="lsr-preview-empty-icon">
                <Play className="h-5 w-5" />
              </span>
              <div>
                <h2>Your recordings appear here</h2>
                <p className="mt-1">
                  Stop a recording to review and export it, or choose a staged or saved clip from
                  the list.
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={onNewRecording}
                  className="button button-primary button-small"
                >
                  <Plus className="h-3.5 w-3.5" />
                  New recording
                </button>
                <button
                  type="button"
                  onClick={() => setDrawerCollapsed(false)}
                  className="button button-glass button-small"
                >
                  <PanelLeftOpen className="h-3.5 w-3.5" />
                  Browse clips
                </button>
                <button
                  type="button"
                  onClick={() =>
                    invoke("reveal_in_finder", {
                      path: settings.default_save_dir ?? "",
                    }).catch(() => onToast("Choose a save folder in Settings first"))
                  }
                  className="button button-glass button-small"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  Open save folder
                </button>
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
