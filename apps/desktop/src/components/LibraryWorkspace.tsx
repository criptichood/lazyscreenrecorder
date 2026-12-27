import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Clock, Film, FolderOpen, Play, Plus, RefreshCw } from "lucide-react";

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

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <aside className="flex w-64 shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--surface-panel)] xl:w-72">
        <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-2.5">
          <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-bg)] p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => switchTab("staged")}
              className={`rounded-md px-2.5 py-1 font-medium transition ${
                tab === "staged"
                  ? "bg-[var(--surface-panel)] text-[var(--text-primary)] shadow-xs"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
            >
              Staged ({staged.length})
            </button>
            <button
              type="button"
              onClick={() => switchTab("saved")}
              className={`rounded-md px-2.5 py-1 font-medium transition ${
                tab === "saved"
                  ? "bg-[var(--surface-panel)] text-[var(--text-primary)] shadow-xs"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
            >
              Saved ({saved.length})
            </button>
          </div>
          <button
            type="button"
            onClick={() => void refreshLibrary()}
            title="Refresh library"
            className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-black/5 dark:hover:bg-white/10"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-2.5">
          {currentList.length === 0 ? (
            <div className="px-3 py-10 text-center text-[11px] leading-relaxed text-[var(--text-muted)]">
              {tab === "staged"
                ? "No recordings waiting for review."
                : "No saved recordings in your save folder yet."}
            </div>
          ) : (
            <div className="flex flex-col gap-1.5">
              {currentList.map((item) => {
                const badge = modeBadgeForFilename(item.filename);
                const selected = selectedPath === item.path;
                return (
                  <button
                    key={item.path}
                    type="button"
                    onClick={() => void selectItem(item, tab === "staged")}
                    className={`flex w-full flex-col gap-1.5 rounded-lg border px-2.5 py-2 text-left transition ${
                      selected
                        ? "border-rose-500 bg-rose-500/10"
                        : "border-transparent bg-[var(--surface-bg)] hover:border-[var(--border-subtle)]"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className={`rounded px-1.5 py-0.5 text-[9px] font-semibold ${badge.cls}`}>
                        {badge.label}
                      </span>
                      <span className="font-mono text-[10px] text-[var(--text-muted)]">
                        {formatBytes(item.size_bytes)}
                      </span>
                    </div>
                    <div className="truncate font-mono text-[11px]" title={item.filename}>
                      {item.filename}
                    </div>
                    <div className="flex items-center gap-1 text-[10px] text-[var(--text-muted)]">
                      <Clock className="h-2.5 w-2.5" />
                      {formatDate(item.modified_epoch_secs)}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="border-t border-[var(--border-subtle)] p-3">
          <button
            type="button"
            onClick={onNewRecording}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-rose-600 px-3 py-2 text-xs font-semibold text-white hover:bg-rose-500"
          >
            <Plus className="h-3.5 w-3.5" />
            New Recording
          </button>
        </div>
      </aside>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
        <div className="mx-auto w-full max-w-[1280px]">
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
            <div className="flex min-h-[420px] flex-col items-center justify-center gap-4 rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--surface-panel)] p-10 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-rose-600/15 text-rose-500">
                <Film className="h-6 w-6" />
              </div>
              <div className="space-y-1">
                <div className="text-sm font-semibold">Your recordings appear here</div>
                <p className="max-w-sm text-xs leading-relaxed text-[var(--text-muted)]">
                  Stop a recording to review it, or choose a staged or saved clip from the list.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onNewRecording}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500"
                >
                  <Play className="h-3.5 w-3.5" />
                  Start Recording
                </button>
                <button
                  type="button"
                  onClick={() =>
                    invoke("reveal_in_finder", {
                      path: settings.default_save_dir ?? "",
                    }).catch(() => onToast("Choose a save folder in Settings first"))
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] px-3 py-2 text-xs font-medium hover:bg-black/5 dark:hover:bg-white/5"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  Open Save Folder
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
