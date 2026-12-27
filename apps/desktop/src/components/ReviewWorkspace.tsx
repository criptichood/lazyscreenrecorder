import {
  Columns2,
  FileAudio,
  Film,
  FolderOpen,
  MousePointer2,
  Save,
  Trash2,
  Video,
} from "lucide-react";

import type { AppSettings, CompletedRecording, QualityPreset } from "../types";
import { revealInFileManagerLabel } from "../platform";
import type { VideoMotion } from "../videoMotion";
import { VideoPlayer } from "./VideoPlayer";

export interface LibraryPreviewItem {
  filename: string;
  path: string;
  size_bytes: number;
  isStaged: boolean;
}

interface ReviewWorkspaceProps {
  completed: CompletedRecording | null;
  previewingItem: LibraryPreviewItem | null;
  previewUrl: string;
  previewMotion: VideoMotion | null;
  mobileOffsetRatio: number;
  onMobileOffsetRatioChange: (value: number) => void;
  settings: AppSettings;
  activePreset?: QualityPreset;
  exportingDual: boolean;
  onExportVariant: (variant: "desktop" | "mobile") => void;
  onExportDual: () => void;
  onSaveRecording: (
    videoPath: string,
    separateAudioPath: string | null,
    forceDialog?: boolean,
  ) => void;
  onDiscard: (path: string) => void;
  onRevealInFinder: (path: string) => void;
  onOpenDetached: (crop: "none" | "portrait", title: string, path?: string) => void;
  onNewRecording: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function ReviewWorkspace({
  completed,
  previewingItem,
  previewUrl,
  previewMotion,
  mobileOffsetRatio,
  onMobileOffsetRatioChange,
  settings,
  activePreset,
  exportingDual,
  onExportVariant,
  onExportDual,
  onSaveRecording,
  onDiscard,
  onRevealInFinder,
  onOpenDetached,
  onNewRecording,
}: ReviewWorkspaceProps) {
  if (!completed && !previewingItem) return null;

  const dual = Boolean(completed?.is_dual_mode);
  const isStaged = previewingItem?.isStaged ?? Boolean(completed);
  const title = completed
    ? completed.is_dual_mode
      ? "Dual Mode Recording"
      : "Recording"
    : previewingItem?.filename ?? "Library Preview";
  const sourcePath = completed?.video_path ?? previewingItem?.path ?? "";
  const desktopResolution = `${activePreset?.width ?? 1920}×${activePreset?.height ?? 1080}`;
  const mobileResolution =
    completed && completed.height >= 1920 ? "1080×1920" : "720×1280";
  const desktopTitle = "Desktop Output (16:9)";
  const mobileTitle = "Mobile Output (9:16)";
  const meta = completed
    ? `${completed.is_dual_mode ? "Master" : "Video"} ${completed.width}×${completed.height} · ${completed.fps} fps · ${formatBytes(completed.size_bytes)}`
    : previewingItem
      ? `${formatBytes(previewingItem.size_bytes)} · ${previewingItem.isStaged ? "Staged" : "Saved"}`
      : "";

  const handleSave = () => {
    if (completed) {
      onSaveRecording(completed.video_path, completed.separate_audio_path, false);
    } else if (previewingItem) {
      onSaveRecording(previewingItem.path, null, false);
    }
  };

  const handleSaveAs = () => {
    if (completed) {
      onSaveRecording(completed.video_path, completed.separate_audio_path, true);
    } else if (previewingItem) {
      onSaveRecording(previewingItem.path, null, true);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-4 py-3">
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-2 text-sm font-semibold">
            {dual ? (
              <Columns2 className="h-4 w-4 shrink-0 text-rose-500" />
            ) : (
              <Video className="h-4 w-4 shrink-0 text-rose-500" />
            )}
            <span className="truncate">{title}</span>
            <span className="rounded-md bg-black/5 px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text-muted)] dark:bg-white/10">
              {isStaged ? "Staged" : "Saved"}
            </span>
          </div>
          <div className="mt-1 truncate font-mono text-[11px] text-[var(--text-muted)]">
            {previewingItem?.filename ?? meta}
          </div>
          {completed?.separate_audio_path && (
            <div className="mt-1 inline-flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
              <FileAudio className="h-3 w-3" />
              Standalone audio ready alongside video
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isStaged && dual && completed && (
            <>
              <button
                type="button"
                disabled={exportingDual}
                onClick={() => onExportVariant("desktop")}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1.5 text-[11px] font-medium hover:bg-black/5 disabled:opacity-50 dark:hover:bg-white/5"
              >
                <Save className="h-3.5 w-3.5" />
                Export Desktop
              </button>
              <button
                type="button"
                disabled={exportingDual}
                onClick={() => onExportVariant("mobile")}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1.5 text-[11px] font-medium hover:bg-black/5 disabled:opacity-50 dark:hover:bg-white/5"
              >
                <Save className="h-3.5 w-3.5" />
                Export Mobile
              </button>
              <button
                type="button"
                disabled={exportingDual}
                onClick={onExportDual}
                className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" />
                {exportingDual
                  ? "Exporting…"
                  : completed.separate_audio_path
                    ? "Export Both + Audio"
                    : "Export Both"}
              </button>
              <button
                type="button"
                disabled={exportingDual}
                onClick={() => onDiscard(completed.video_path)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1.5 text-[11px] font-medium text-rose-500 hover:bg-rose-500/10 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Discard
              </button>
            </>
          )}
          {isStaged && !dual && (
            <>
              <button
                type="button"
                onClick={handleSave}
                className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-rose-500"
              >
                <Save className="h-3.5 w-3.5" />
                {settings.default_save_dir ? "Save to Folder" : "Save"}
              </button>
              {settings.default_save_dir && (
                <button
                  type="button"
                  onClick={handleSaveAs}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1.5 text-[11px] font-medium hover:bg-black/5 dark:hover:bg-white/5"
                >
                  Save As…
                </button>
              )}
              <button
                type="button"
                onClick={() => onDiscard(sourcePath)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1.5 text-[11px] font-medium text-rose-500 hover:bg-rose-500/10"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Discard
              </button>
            </>
          )}
          {!isStaged && (
            <button
              type="button"
              onClick={() => onRevealInFinder(sourcePath)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1.5 text-[11px] font-medium hover:bg-black/5 dark:hover:bg-white/5"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              {revealInFileManagerLabel()}
            </button>
          )}
          <button
            type="button"
            onClick={onNewRecording}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1.5 text-[11px] font-medium hover:bg-black/5 dark:hover:bg-white/5"
          >
            <Film className="h-3.5 w-3.5" />
            New Recording
          </button>
        </div>
      </section>

      <section className="flex flex-col gap-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-5">
        {dual && completed ? (
          <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_260px] xl:grid-cols-[minmax(0,1fr)_300px]">
            <div className="flex min-w-0 flex-col gap-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-[var(--text-muted)]">
                  {desktopTitle} · {desktopResolution}
                </span>
                <span className="font-mono text-[10px] text-[var(--text-muted)]">
                  Master {completed.width}×{completed.height}
                </span>
              </div>
              <VideoPlayer
                src={previewUrl}
                title={desktopTitle}
                badge="16:9"
                crop="none"
                initialMuted
                onDetach={() => onOpenDetached("none", desktopTitle, sourcePath)}
              />
            </div>
            <div className="mx-auto flex w-full max-w-[260px] flex-col gap-1.5 lg:mx-0 xl:max-w-[300px]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-[var(--text-muted)]">
                  {mobileTitle} · {mobileResolution}
                </span>
                {completed.follow_mouse && (
                  <span className="inline-flex items-center gap-1 rounded-md bg-rose-500/10 px-1.5 py-0.5 text-[9px] font-semibold text-rose-500 dark:text-rose-300">
                    <MousePointer2 className="h-2.5 w-2.5" />
                    Follow
                  </span>
                )}
              </div>
              <VideoPlayer
                src={previewUrl}
                title={mobileTitle}
                badge="9:16"
                crop="portrait"
                motion={completed.follow_mouse ? previewMotion : null}
                staticCropPos={completed.follow_mouse ? 0.5 : (mobileOffsetRatio + 1) / 2}
                initialMuted
                className="ring-2 ring-rose-500/70"
                onDetach={() => onOpenDetached("portrait", mobileTitle, sourcePath)}
              />
            </div>
          </div>
        ) : (
          <div className="mx-auto flex w-full max-w-5xl flex-col gap-1.5">
            <span className="text-[11px] font-medium text-[var(--text-muted)]">
              {completed
                ? `Full Recording · ${completed.width}×${completed.height}`
                : previewingItem?.filename}
            </span>
            <VideoPlayer
              src={previewUrl}
              title={title}
              badge={completed ? `${completed.width}×${completed.height}` : undefined}
              crop="none"
              initialMuted={false}
              onDetach={() => onOpenDetached("none", title, sourcePath)}
            />
          </div>
        )}

        {dual && completed && isStaged && (
          completed.follow_mouse ? (
            <div className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/5 px-3 py-2 text-[11px]">
              <MousePointer2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-500" />
              <span className="text-[var(--text-muted)]">
                <span className="font-medium text-rose-500 dark:text-rose-300">
                  Mobile 9:16 follows the mouse.
                </span>{" "}
                The crop pans with the cursor recorded across the desktop frame.
              </span>
            </div>
          ) : (
            <div className="flex flex-col gap-1.5 rounded-lg border border-[var(--border-subtle)] px-3 py-2.5 text-[11px]">
              <div className="flex items-center justify-between">
                <span className="font-medium">Mobile 9:16 horizontal crop</span>
                <span className="font-mono text-[10px] text-[var(--text-muted)]">
                  {mobileOffsetRatio === 0
                    ? "Center (0%)"
                    : `${mobileOffsetRatio > 0 ? "+" : ""}${Math.round(mobileOffsetRatio * 100)}%`}
                </span>
              </div>
              <input
                type="range"
                min={-1}
                max={1}
                step={0.02}
                value={mobileOffsetRatio}
                onChange={(e) => onMobileOffsetRatioChange(Number(e.target.value))}
                className="w-full"
              />
            </div>
          )
        )}
      </section>
    </div>
  );
}
