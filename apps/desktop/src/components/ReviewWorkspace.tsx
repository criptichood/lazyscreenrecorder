import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowLeft,
  AudioLines,
  Captions,
  Clapperboard,
  Columns2,
  FileAudio,
  Film,
  FolderOpen,
  MousePointer2,
  Pencil,
  Redo2,
  Save,
  Scissors,
  Sparkles,
  SplitSquareHorizontal,
  Trash2,
  Type,
  Undo2,
  Video,
  ZoomIn,
} from "lucide-react";

import type { AppSettings, CompletedRecording, QualityPreset } from "../types";
import { revealInFileManagerLabel } from "../platform";
import { formatPlaybackTime, type VideoMotion } from "../videoMotion";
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
  onClosePreview: () => void;
  onNewRecording: () => void;
  onToast: (message: string) => void;
}

const EDIT_TOOLS = [
  { id: "trim", label: "Trim", icon: Scissors },
  { id: "split", label: "Split", icon: SplitSquareHorizontal },
  { id: "text", label: "Text", icon: Type },
  { id: "zoom", label: "Zoom", icon: ZoomIn },
  { id: "captions", label: "Captions", icon: Captions },
  { id: "audio", label: "Audio", icon: AudioLines },
] as const;

type EditToolId = (typeof EDIT_TOOLS)[number]["id"];

function formatDuration(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000);
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

interface TrackRowProps {
  label: string;
  icon: ReactNode;
  children: ReactNode;
}

function TrackRow({ label, icon, children }: TrackRowProps) {
  return (
    <div className="grid grid-cols-[86px_minmax(0,1fr)] items-center gap-2">
      <div className="flex items-center gap-1.5 text-[10px] font-medium text-[var(--text-muted)]">
        {icon}
        <span className="truncate">{label}</span>
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

interface TimelinePanelProps {
  durationSec: number;
  currentSec: number;
  dual: boolean;
  editMode: boolean;
  onOpenEditor?: () => void;
  onSmartCuts?: () => void;
}

function TimelinePanel({
  durationSec,
  currentSec,
  dual,
  editMode,
  onOpenEditor,
  onSmartCuts,
}: TimelinePanelProps) {
  const total = durationSec > 0 ? durationSec : 0;
  const progress =
    total > 0 ? Math.min(100, Math.max(0, (currentSec / total) * 100)) : 0;

  return (
    <section className="flex flex-col gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold">Timeline</span>
          <span
            className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${
              editMode
                ? "bg-rose-500/15 text-rose-500 dark:text-rose-300"
                : "bg-slate-500/15 text-[var(--text-muted)]"
            }`}
          >
            {editMode ? "Edit Mode" : "Preview"}
          </span>
          <span className="font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
            {formatPlaybackTime(currentSec)} / {formatPlaybackTime(total)}
          </span>
        </div>
        {!editMode && (
          <div className="flex flex-wrap items-center gap-2">
            {onSmartCuts && (
              <button
                type="button"
                onClick={onSmartCuts}
                className="inline-flex items-center gap-1.5 rounded-lg border border-violet-500/35 bg-violet-500/10 px-2.5 py-1.5 text-[11px] font-medium text-violet-600 transition hover:bg-violet-500/20 dark:text-violet-300"
              >
                <Sparkles className="h-3.5 w-3.5" />
                Smart Cuts
                <span className="rounded bg-violet-500/15 px-1 py-0.5 text-[9px] font-semibold uppercase tracking-wide">
                  Soon
                </span>
              </button>
            )}
            {onOpenEditor && (
              <button
                type="button"
                onClick={onOpenEditor}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-[11px] font-medium text-rose-500 transition hover:bg-rose-500/20 dark:text-rose-300"
              >
                <Pencil className="h-3.5 w-3.5" />
                Migrate to Edit
              </button>
            )}
          </div>
        )}
      </div>

      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-bg)] p-3">
        <div className="relative mb-1 h-4 px-0.5">
          {[0, 25, 50, 75, 100].map((pct, idx) => (
            <span
              key={pct}
              className="absolute top-0 font-mono text-[9px] text-[var(--text-muted)]"
              style={{
                left: `${pct}%`,
                transform:
                  idx === 0
                    ? "translateX(0)"
                    : idx === 4
                      ? "translateX(-100%)"
                      : "translateX(-50%)",
              }}
            >
              {formatPlaybackTime((total * pct) / 100)}
            </span>
          ))}
        </div>

        <div className="relative flex flex-col gap-1.5 border-t border-[var(--border-subtle)] pt-2">
          <div
            className="pointer-events-none absolute bottom-0 top-0 z-10 w-px bg-rose-500"
            style={{ left: `${progress}%` }}
          >
            <span className="absolute -left-1 -top-0.5 h-2.5 w-2.5 rounded-full bg-rose-500 shadow" />
          </div>

          <TrackRow label="Desktop" icon={<Video className="h-3 w-3 text-rose-500 dark:text-rose-300" />}>
            <div className="flex h-7 items-center gap-1.5 rounded-md border border-rose-500/35 bg-rose-500/10 px-2 text-[10px] text-rose-600 dark:text-rose-200/90">
              <Film className="h-3 w-3 shrink-0" />
              <span className="truncate">
                {dual ? "Desktop 16:9 · full frame" : "Video · full duration"}
              </span>
            </div>
          </TrackRow>

          {dual && (
            <TrackRow
              label="Mobile 9:16"
              icon={<Columns2 className="h-3 w-3 text-violet-500 dark:text-violet-300" />}
            >
              <div className="relative flex h-7 items-center gap-1.5 overflow-hidden rounded-md border border-violet-500/35 bg-violet-500/10 px-2 text-[10px] text-violet-600 dark:text-violet-200/90">
                <MousePointer2 className="h-3 w-3 shrink-0" />
                <span className="truncate">Auto-reframed portrait pan</span>
                <div className="ml-auto hidden items-center gap-1 sm:flex">
                  {[0, 18, 42, 64, 88].map((left) => (
                    <span
                      key={left}
                      className="h-1.5 w-1.5 rounded-full bg-violet-500/60"
                      style={{ position: "absolute", left: `${left}%`, top: "50%" }}
                    />
                  ))}
                </div>
              </div>
            </TrackRow>
          )}

          <TrackRow label="Audio" icon={<AudioLines className="h-3 w-3 text-emerald-500 dark:text-emerald-300" />}>
            <div className="flex h-7 items-center gap-2 overflow-hidden rounded-md border border-emerald-500/35 bg-emerald-500/10 px-2">
              <div className="flex h-4 flex-1 items-center gap-[2px]">
                {Array.from({ length: 48 }, (_, idx) => {
                  const h = 20 + Math.abs(Math.sin(idx * 1.3)) * 75;
                  return (
                    <span
                      key={idx}
                      className="w-[2px] shrink-0 rounded-full bg-emerald-500/50"
                      style={{ height: `${h}%` }}
                    />
                  );
                })}
              </div>
              <span className="shrink-0 text-[10px] text-emerald-600 dark:text-emerald-200/90">
                Mic + System
              </span>
            </div>
          </TrackRow>

          <TrackRow
            label="Smart Cuts"
            icon={<Sparkles className="h-3 w-3 text-violet-500 dark:text-violet-300" />}
          >
            <div className="flex h-7 items-center gap-1.5 rounded-md border border-dashed border-violet-500/40 px-2 text-[10px] text-violet-600/90 dark:text-violet-200/80">
              <Sparkles className="h-3 w-3 shrink-0" />
              <span className="truncate">AI silence detection &amp; auto-cuts — coming soon</span>
            </div>
          </TrackRow>
        </div>
      </div>
    </section>
  );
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
  onClosePreview,
  onNewRecording,
  onToast,
}: ReviewWorkspaceProps) {
  const [mode, setMode] = useState<"review" | "edit">("review");
  const [editPreview, setEditPreview] = useState<"desktop" | "mobile">("desktop");
  const [activeTool, setActiveTool] = useState<EditToolId>("trim");
  const [currentSec, setCurrentSec] = useState(0);
  const [durationSec, setDurationSec] = useState(() =>
    completed ? completed.duration_ms / 1000 : 0,
  );
  const topRef = useRef<HTMLDivElement>(null);
  const sourcePath = completed?.video_path ?? previewingItem?.path ?? "";

  // Reset workspace mode and timeline when a different recording is opened.
  useEffect(() => {
    setMode("review");
    setEditPreview("desktop");
    setCurrentSec(0);
    setDurationSec(completed ? completed.duration_ms / 1000 : 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourcePath]);

  useEffect(() => {
    topRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [mode]);

  if (!completed && !previewingItem) return null;

  const dual = Boolean(completed?.is_dual_mode);
  const title = completed
    ? completed.is_dual_mode
      ? "Dual Mode Review & Export"
      : "Recording Review & Save"
    : previewingItem?.filename ?? "Library Preview";
  const meta = completed
    ? `${completed.is_dual_mode ? "Master" : "Video"} ${completed.width}×${completed.height} @ ${completed.fps}fps · ${formatDuration(completed.duration_ms)} · ${formatBytes(completed.size_bytes)}`
    : previewingItem
      ? `${formatBytes(previewingItem.size_bytes)} · ${previewingItem.isStaged ? "Staged (Unsaved)" : "Saved on Disk"}`
      : "";
  const statusLabel = completed
    ? "Ready to export"
    : previewingItem?.isStaged
      ? "Staged"
      : "Saved";
  const desktopResolution = `${activePreset?.width ?? 1920}×${activePreset?.height ?? 1080}`;
  const mobileResolution =
    completed && completed.height >= 1920 ? "1080×1920 Sharp" : "720×1280";
  const mobileTitle = "Mobile Output (9:16)";
  const desktopTitle = "Desktop Output (16:9)";

  const handleTime = (current: number, duration: number) => {
    setCurrentSec(current);
    if (duration > 0) setDurationSec(duration);
  };

  const handleSmartCuts = () => {
    onToast("Smart Cuts & silence clipping is coming soon — AI cuts will plug into this timeline.");
  };

  const handleToolClick = (id: EditToolId, label: string) => {
    setActiveTool(id);
    onToast(`${label} tool is scaffolded — editing actions arrive in the next phase.`);
  };

  const renderSaveActions = () => {
    if (completed?.is_dual_mode) {
      return (
        <>
          <button
            type="button"
            disabled={exportingDual}
            onClick={() => onExportVariant("desktop")}
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-[11px] font-medium text-emerald-600 hover:bg-emerald-500/20 disabled:opacity-50 dark:text-emerald-400"
          >
            <Save className="h-3.5 w-3.5" />
            Save Desktop (16:9)
          </button>
          <button
            type="button"
            disabled={exportingDual}
            onClick={() => onExportVariant("mobile")}
            className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-[11px] font-medium text-rose-600 hover:bg-rose-500/20 disabled:opacity-50 dark:text-rose-400"
          >
            <Save className="h-3.5 w-3.5" />
            Save Mobile (9:16)
          </button>
          <button
            type="button"
            disabled={exportingDual}
            onClick={onExportDual}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" />
            {exportingDual
              ? "Exporting on GPU…"
              : `Export Both${completed.separate_audio_path ? " + Audio" : ""}`}
          </button>
        </>
      );
    }

    if (completed) {
      return (
        <>
          <button
            type="button"
            onClick={() =>
              onSaveRecording(completed.video_path, completed.separate_audio_path, false)
            }
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-500"
          >
            <Save className="h-3.5 w-3.5" />
            {settings.default_save_dir ? "Save to Folder" : "Save Recording"}
            {completed.separate_audio_path ? " + Audio" : ""}
          </button>
          {settings.default_save_dir && (
            <button
              type="button"
              onClick={() =>
                onSaveRecording(completed.video_path, completed.separate_audio_path, true)
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-[11px] font-medium hover:bg-black/5 dark:hover:bg-white/5"
            >
              Save As…
            </button>
          )}
        </>
      );
    }

    if (previewingItem) {
      return (
        <>
          {previewingItem.isStaged ? (
            <button
              type="button"
              onClick={() => onSaveRecording(previewingItem.path, null, false)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-500"
            >
              <Save className="h-3.5 w-3.5" />
              {settings.default_save_dir ? "Save to Folder" : "Save"}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onRevealInFinder(previewingItem.path)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-[11px] font-medium hover:bg-black/5 dark:hover:bg-white/5"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              {revealInFileManagerLabel()}
            </button>
          )}
          <button
            type="button"
            onClick={onClosePreview}
            className="rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-[11px] font-medium hover:bg-black/5 dark:hover:bg-white/5"
          >
            Close
          </button>
        </>
      );
    }

    return null;
  };

  const renderPrimaryAction = () => {
    if (completed?.is_dual_mode) {
      return (
        <button
          type="button"
          disabled={exportingDual}
          onClick={onExportDual}
          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
        >
          <Save className="h-3.5 w-3.5" />
          {exportingDual
            ? "Exporting on GPU…"
            : `Export Both${completed.separate_audio_path ? " + Audio" : ""}`}
        </button>
      );
    }
    if (completed) {
      return (
        <button
          type="button"
          onClick={() => onSaveRecording(completed.video_path, completed.separate_audio_path, false)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-500"
        >
          <Save className="h-3.5 w-3.5" />
          {settings.default_save_dir ? "Save to Folder" : "Save Recording"}
        </button>
      );
    }
    if (previewingItem?.isStaged) {
      return (
        <button
          type="button"
          onClick={() => onSaveRecording(previewingItem.path, null, false)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-500"
        >
          <Save className="h-3.5 w-3.5" />
          {settings.default_save_dir ? "Save to Folder" : "Save"}
        </button>
      );
    }
    return null;
  };

  if (mode === "edit") {
    const showingMobile = dual && editPreview === "mobile";
    return (
      <div ref={topRef} className="flex flex-col gap-4">
        <section className="flex flex-col gap-3 rounded-2xl border border-rose-500/35 bg-[var(--surface-panel)] p-5 shadow-lg">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <button
                type="button"
                onClick={() => setMode("review")}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1.5 text-[11px] font-medium hover:bg-black/5 dark:hover:bg-white/5"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Back to Review
              </button>
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-sm font-semibold">
                  <Clapperboard className="h-4 w-4 text-rose-500" />
                  Edit Studio
                  <span className="rounded-md bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-rose-500 dark:text-rose-300">
                    Scaffold
                  </span>
                </div>
                <div className="truncate font-mono text-[11px] text-[var(--text-muted)]">
                  {previewingItem?.filename ?? (completed?.is_dual_mode ? "Dual Mode master" : "Recording")}{" "}
                  · {meta}
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled
                title="Undo is coming with timeline editing"
                aria-label="Undo"
                className="rounded-lg border border-[var(--border-subtle)] p-1.5 text-[var(--text-muted)] opacity-45"
              >
                <Undo2 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                disabled
                title="Redo is coming with timeline editing"
                aria-label="Redo"
                className="rounded-lg border border-[var(--border-subtle)] p-1.5 text-[var(--text-muted)] opacity-45"
              >
                <Redo2 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={handleSmartCuts}
                className="inline-flex items-center gap-1.5 rounded-lg border border-violet-500/35 bg-violet-500/10 px-2.5 py-1.5 text-[11px] font-medium text-violet-600 hover:bg-violet-500/20 dark:text-violet-300"
              >
                <Sparkles className="h-3.5 w-3.5" />
                Smart Cuts
                <span className="rounded bg-violet-500/15 px-1 py-0.5 text-[9px] font-semibold uppercase tracking-wide">
                  Soon
                </span>
              </button>
              {renderPrimaryAction()}
            </div>
          </div>
        </section>

        <div className="grid grid-cols-[74px_minmax(0,1fr)] items-start gap-4">
          <aside className="flex flex-col gap-1 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-2">
            <div className="pb-1 text-center text-[9px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
              Tools
            </div>
            {EDIT_TOOLS.map(({ id, label, icon: Icon }) => {
              const active = activeTool === id;
              return (
                <button
                  key={id}
                  type="button"
                  title={`${label} (coming soon)`}
                  aria-pressed={active}
                  onClick={() => handleToolClick(id, label)}
                  className={`flex flex-col items-center gap-1 rounded-xl px-1 py-2 text-[10px] font-medium transition ${
                    active
                      ? "bg-rose-600 text-white shadow-sm"
                      : "text-[var(--text-muted)] hover:bg-black/5 hover:text-[var(--text-primary)] dark:hover:bg-white/10"
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  {label}
                </button>
              );
            })}
            <div className="my-1 h-px bg-[var(--border-subtle)]" />
            <button
              type="button"
              onClick={handleSmartCuts}
              title="Smart Cuts (coming soon)"
              className="flex flex-col items-center gap-1 rounded-xl px-1 py-2 text-[10px] font-medium text-violet-600 transition hover:bg-violet-500/10 dark:text-violet-300"
            >
              <Sparkles className="h-4 w-4" />
              AI Cuts
            </button>
          </aside>

          <div className="flex min-w-0 flex-col gap-4">
            <section className="flex flex-col gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-semibold">Preview</div>
                {dual ? (
                  <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-bg)] p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setEditPreview("desktop")}
                      className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition ${
                        editPreview === "desktop"
                          ? "bg-[var(--surface-panel)] text-[var(--text-primary)] shadow-xs"
                          : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      <Video className="h-3 w-3" />
                      Desktop 16:9
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditPreview("mobile")}
                      className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition ${
                        editPreview === "mobile"
                          ? "bg-[var(--surface-panel)] text-[var(--text-primary)] shadow-xs"
                          : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      <Columns2 className="h-3 w-3" />
                      Mobile 9:16
                    </button>
                  </div>
                ) : (
                  <span className="font-mono text-[11px] text-[var(--text-muted)]">
                    {completed ? `${completed.width}×${completed.height}` : previewingItem?.filename}
                  </span>
                )}
              </div>

              <div
                className={
                  showingMobile ? "mx-auto w-full max-w-[340px]" : "mx-auto w-full max-w-5xl"
                }
              >
                <VideoPlayer
                  src={previewUrl}
                  title={showingMobile ? mobileTitle : title}
                  badge={
                    showingMobile
                      ? "9:16"
                      : completed
                        ? `${completed.width}×${completed.height}`
                        : undefined
                  }
                  crop={showingMobile ? "portrait" : "none"}
                  motion={showingMobile && completed?.follow_mouse ? previewMotion : null}
                  staticCropPos={
                    completed?.follow_mouse ? 0.5 : (mobileOffsetRatio + 1) / 2
                  }
                  initialMuted={false}
                  onTimeUpdate={handleTime}
                  onDetach={() =>
                    onOpenDetached(
                      showingMobile ? "portrait" : "none",
                      showingMobile ? mobileTitle : desktopTitle,
                      sourcePath,
                    )
                  }
                />
              </div>

              <div className="rounded-lg border border-dashed border-[var(--border-subtle)] bg-[var(--surface-bg)] px-3 py-2 text-[11px] leading-relaxed text-[var(--text-muted)]">
                <span className="font-medium text-violet-600 dark:text-violet-300">
                  Edit mode scaffold:
                </span>{" "}
                the timeline stays in sync with preview playback. Trimming, splitting, captions,
                audio cleanup, undo/redo and Smart Cuts will plug into these tools next.
              </div>
            </section>

            <TimelinePanel
              durationSec={durationSec}
              currentSec={currentSec}
              dual={dual}
              editMode
            />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div ref={topRef} className="flex flex-col gap-4">
      <section
        className={`flex flex-col gap-4 rounded-2xl border ${
          completed ? "border-emerald-500/35" : "border-sky-500/35"
        } bg-[var(--surface-panel)] p-5 shadow-lg`}
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div
              className={`flex flex-wrap items-center gap-2 text-sm font-semibold ${
                completed ? "text-emerald-600 dark:text-emerald-400" : "text-sky-600 dark:text-sky-400"
              }`}
            >
              {completed?.is_dual_mode ? (
                <Columns2 className="h-4 w-4 shrink-0" />
              ) : completed ? (
                <Video className="h-4 w-4 shrink-0" />
              ) : (
                <Film className="h-4 w-4 shrink-0" />
              )}
              <span className="truncate">{title}</span>
              <span className="rounded-md bg-black/5 px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text-muted)] dark:bg-white/10">
                {statusLabel}
              </span>
            </div>
            <div className="font-mono text-xs text-[var(--text-muted)]">{meta}</div>
            {completed?.separate_audio_path && (
              <div className="inline-flex items-center gap-1.5 text-xs text-emerald-500">
                <FileAudio className="h-3.5 w-3.5" />
                Standalone audio file ready alongside video (for transcription)
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleSmartCuts}
              className="inline-flex items-center gap-1.5 rounded-lg border border-violet-500/35 bg-violet-500/10 px-2.5 py-1.5 text-[11px] font-medium text-violet-600 transition hover:bg-violet-500/20 dark:text-violet-300"
            >
              <Sparkles className="h-3.5 w-3.5" />
              Smart Cuts
              <span className="rounded bg-violet-500/15 px-1 py-0.5 text-[9px] font-semibold uppercase tracking-wide">
                Soon
              </span>
            </button>
            <button
              type="button"
              onClick={() => setMode("edit")}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-[11px] font-medium text-rose-500 transition hover:bg-rose-500/20 dark:text-rose-300"
            >
              <Pencil className="h-3.5 w-3.5" />
              Edit Video
            </button>
            {completed && (
              <button
                type="button"
                onClick={onNewRecording}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1.5 text-[11px] font-medium hover:bg-black/5 dark:hover:bg-white/5"
              >
                New Recording
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-bg)] px-3 py-2">
          <div className="text-[11px] text-[var(--text-muted)]">
            {completed?.is_dual_mode
              ? "Review both outputs, save each variant, or hand the master off to the edit workspace."
              : completed
                ? "Save the recording or continue in the edit workspace."
                : "Previewing a clip from your library."}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {renderSaveActions()}
            {completed && (
              <button
                type="button"
                disabled={exportingDual}
                onClick={() => onDiscard(completed.video_path)}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1.5 text-[11px] font-medium hover:bg-black/5 disabled:opacity-50 dark:hover:bg-white/5"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Discard
              </button>
            )}
          </div>
        </div>
      </section>

      <section className="flex flex-col gap-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-5">
        {dual && completed ? (
          <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_300px]">
            <div className="flex min-w-0 flex-col gap-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-[var(--text-muted)]">
                  {desktopTitle} — {desktopResolution}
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
                onTimeUpdate={handleTime}
                onDetach={() => onOpenDetached("none", desktopTitle, completed.video_path)}
              />
            </div>

            <div className="mx-auto flex w-full max-w-[300px] flex-col gap-1.5 xl:mx-0">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-[var(--text-muted)]">
                  {mobileTitle} — {mobileResolution}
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
                onDetach={() => onOpenDetached("portrait", mobileTitle, completed.video_path)}
              />
            </div>
          </div>
        ) : (
          <div className="mx-auto flex w-full max-w-5xl flex-col gap-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-[var(--text-muted)]">
                {completed
                  ? `Full Recording — ${completed.width}×${completed.height}`
                  : previewingItem?.filename}
              </span>
              <span className="text-[10px] text-[var(--text-muted)]">
                Expand or pop out for a closer look
              </span>
            </div>
            <VideoPlayer
              src={previewUrl}
              title={title}
              badge={
                completed ? `${completed.width}×${completed.height}` : undefined
              }
              crop="none"
              initialMuted={false}
              onTimeUpdate={handleTime}
              onDetach={() => onOpenDetached("none", title, sourcePath)}
            />
          </div>
        )}

        {dual && completed && (
          completed.follow_mouse ? (
            <div className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/5 px-3 py-2 text-[11px]">
              <MousePointer2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-500" />
              <div>
                <span className="font-medium text-rose-500 dark:text-rose-300">
                  Mobile 9:16 follows your mouse.
                </span>{" "}
                <span className="text-[var(--text-muted)]">
                  The crop pans with the cursor recorded across the desktop frame, matching the
                  exported mobile video.
                </span>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-1.5 rounded-xl border border-[var(--border-subtle)] px-3 py-2.5 text-[11px]">
              <div className="flex items-center justify-between">
                <span className="font-medium">
                  Reframe Mobile 9:16 Horizontal Crop Before Export
                </span>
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

      <TimelinePanel
        durationSec={durationSec}
        currentSec={currentSec}
        dual={dual}
        editMode={false}
        onOpenEditor={() => setMode("edit")}
        onSmartCuts={handleSmartCuts}
      />
    </div>
  );
}
