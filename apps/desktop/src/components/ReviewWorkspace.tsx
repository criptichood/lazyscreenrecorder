import { useEffect, useRef, useState } from "react";
import {
  Columns2,
  FileAudio,
  Film,
  FolderOpen,
  MousePointer2,
  Pause,
  Play,
  Save,
  Trash2,
  Video,
} from "lucide-react";

import type { AppSettings, CompletedRecording, QualityPreset } from "../types";
import { revealInFileManagerLabel } from "../platform";
import type { VideoMotion } from "../videoMotion";
import { useVideoThumbnail } from "./VideoThumbnail";
import { VideoPlayer, type VideoPlayerHandle } from "./VideoPlayer";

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
  const sourcePath = completed?.video_path ?? previewingItem?.path ?? "";
  const videoPoster = useVideoThumbnail(sourcePath || null);
  const desktopPlayerRef = useRef<VideoPlayerHandle | null>(null);
  const mobilePlayerRef = useRef<VideoPlayerHandle | null>(null);
  const singlePlayerRef = useRef<VideoPlayerHandle | null>(null);
  const [desktopPlaying, setDesktopPlaying] = useState(false);
  const [mobilePlaying, setMobilePlaying] = useState(false);
  const [singlePlaying, setSinglePlaying] = useState(false);

  useEffect(() => {
    setDesktopPlaying(false);
    setMobilePlaying(false);
    setSinglePlaying(false);
  }, [previewUrl, sourcePath]);

  if (!completed && !previewingItem) return null;

  const dual = Boolean(completed?.is_dual_mode);
  const masterPlaying = dual && completed ? desktopPlaying || mobilePlaying : singlePlaying;
  const handleMasterPlay = () => {
    if (dual && completed) {
      if (masterPlaying) {
        desktopPlayerRef.current?.pause();
        mobilePlayerRef.current?.pause();
        return;
      }
      const desktop = desktopPlayerRef.current;
      const mobile = mobilePlayerRef.current;
      const startAt = desktop?.getPlayableTime() ?? 0;
      mobile?.seek(startAt);
      if (desktop?.isMuted() === false && mobile?.isMuted() === false) {
        mobile.setMuted(true);
      }
      desktop?.play();
      mobile?.play();
      return;
    }
    const single = singlePlayerRef.current;
    if (singlePlaying) {
      single?.pause();
    } else {
      single?.play();
    }
  };
  const isStaged = previewingItem?.isStaged ?? Boolean(completed);
  const title = completed
    ? completed.is_dual_mode
      ? "Dual Mode Recording"
      : "Recording"
    : previewingItem?.filename ?? "Library Preview";
  const desktopResolution = `${activePreset?.width ?? 1920}×${activePreset?.height ?? 1080}`;
  const desktopTitle = "Desktop Output (16:9)";
  const mobileTitle = "Mobile Output (9:16)";
  const meta = completed
    ? `${completed.is_dual_mode ? "Master" : "Video"} ${completed.width}×${completed.height} · ${completed.fps} fps · ${formatBytes(completed.size_bytes)}`
    : previewingItem
      ? `${formatBytes(previewingItem.size_bytes)} · ${previewingItem.isStaged ? "Staged" : "Saved"}`
      : "";
  const singleLabel = completed
    ? `Full recording · ${completed.width}×${completed.height}`
    : previewingItem?.filename ?? "Preview";
  const codecLabel = completed?.active_encoder?.toLowerCase().includes("h264")
    ? "H.264"
    : completed?.active_encoder?.toLowerCase().includes("hevc")
      ? "HEVC"
      : "H.264";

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
    <section className="preview-shell glass-panel lsr-preview-shell">
      <header className="preview-header">
        <div className="preview-heading">
          <span className="preview-icon">
            {dual ? <Columns2 className="h-4 w-4" /> : <Video className="h-4 w-4" />}
          </span>
          <div className="preview-heading-copy">
            <div className="preview-title-line">
              <h2>{title}</h2>
              <span className="clip-status">{isStaged ? "Staged" : "Saved"}</span>
              {completed?.separate_audio_path && (
                <span className="clip-status" title="Standalone audio is ready">
                  <FileAudio className="mr-1 h-2.5 w-2.5" />
                  Audio
                </span>
              )}
            </div>
            <span className="preview-filename" title={previewingItem?.filename ?? meta}>
              {previewingItem?.filename ?? meta}
            </span>
          </div>
        </div>

        <div className="preview-actions">
          {isStaged && dual && completed && (
            <>
              <div className="split-button">
                <button type="button" disabled={exportingDual} onClick={() => onExportVariant("desktop")}>
                  <Save className="h-3 w-3" />
                  Export desktop
                </button>
                <button type="button" disabled={exportingDual} onClick={() => onExportVariant("mobile")}>
                  <Save className="h-3 w-3" />
                  Export mobile
                </button>
              </div>
              <button
                type="button"
                disabled={exportingDual}
                onClick={onExportDual}
                className="button button-primary button-compact"
              >
                <Save className="h-3.5 w-3.5" />
                {exportingDual
                  ? "Exporting…"
                  : completed.separate_audio_path
                    ? "Export both + audio"
                    : "Export both"}
              </button>
            </>
          )}

          {isStaged && !dual && (
            <>
              <button
                type="button"
                onClick={handleSave}
                className="button button-primary button-compact"
              >
                <Save className="h-3.5 w-3.5" />
                {settings.default_save_dir ? "Save to folder" : "Save"}
              </button>
              {settings.default_save_dir && (
                <button
                  type="button"
                  onClick={handleSaveAs}
                  className="button button-glass button-compact"
                >
                  Save as…
                </button>
              )}
            </>
          )}

          {!isStaged && (
            <button
              type="button"
              onClick={() => onRevealInFinder(sourcePath)}
              className="button button-glass button-compact"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              {revealInFileManagerLabel()}
            </button>
          )}
        </div>
      </header>

      <div className={`preview-canvas lsr-preview-canvas ${dual && completed ? "" : "is-single"}`}>
        <div className="lsr-preview-players">
          {dual && completed ? (
            <>
              <div className="player player-desktop">
                <div className="player-head">
                  <span className="player-label">
                    {desktopTitle} · {desktopResolution}
                  </span>
                  <span className="player-meta">
                    Master {completed.width}×{completed.height}
                  </span>
                </div>
                <div className="video-frame">
                  <VideoPlayer
                    ref={desktopPlayerRef}
                    src={previewUrl}
                    poster={videoPoster ?? undefined}
                    title={desktopTitle}
                    badge="16:9"
                    crop="none"
                    initialMuted
                    onPlayStateChange={setDesktopPlaying}
                    onDetach={() => onOpenDetached("none", desktopTitle, sourcePath)}
                  />
                </div>
              </div>

              <div className="player player-portrait">
                <div className="player-head">
                  <span className="player-label">{mobileTitle} · 9:16</span>
                  {completed.follow_mouse && (
                    <span className="follow-badge">
                      <MousePointer2 className="h-2.5 w-2.5" />
                      Follow
                    </span>
                  )}
                </div>
                <div className="video-frame">
                  <VideoPlayer
                    ref={mobilePlayerRef}
                    src={previewUrl}
                    poster={videoPoster ?? undefined}
                    title={mobileTitle}
                    badge="9:16"
                    crop="portrait"
                    motion={completed.follow_mouse ? previewMotion : null}
                    staticCropPos={completed.follow_mouse ? 0.5 : (mobileOffsetRatio + 1) / 2}
                    initialMuted
                    onPlayStateChange={setMobilePlaying}
                    onDetach={() => onOpenDetached("portrait", mobileTitle, sourcePath)}
                  />
                </div>
              </div>
            </>
          ) : (
            <div className="player player-desktop">
              <div className="player-head">
                <span className="player-label">{singleLabel}</span>
                {completed && <span className="player-meta">{completed.fps} fps</span>}
              </div>
              <div className="video-frame">
                <VideoPlayer
                  ref={singlePlayerRef}
                  src={previewUrl}
                  poster={videoPoster ?? undefined}
                  title={title}
                  badge={completed ? `${completed.width}×${completed.height}` : undefined}
                  crop="none"
                  initialMuted={false}
                  onPlayStateChange={setSinglePlaying}
                  onDetach={() => onOpenDetached("none", title, sourcePath)}
                />
              </div>
            </div>
          )}
        </div>

        {dual && completed && isStaged && !completed.follow_mouse && (
          <div className="lsr-crop-bar">
            <span className="shrink-0 font-semibold text-[#e7e9ef]">
              Mobile 9:16 horizontal crop
            </span>
            <input
              type="range"
              min={-1}
              max={1}
              step={0.02}
              value={mobileOffsetRatio}
              onChange={(e) => onMobileOffsetRatioChange(Number(e.target.value))}
            />
            <span className="font-mono text-[12px] text-[var(--muted)]">
              {mobileOffsetRatio === 0
                ? "Center (0%)"
                : `${mobileOffsetRatio > 0 ? "+" : ""}${Math.round(mobileOffsetRatio * 100)}%`}
            </span>
          </div>
        )}
      </div>

      <footer className="preview-footer">
        <div className="meta-pills">
          {completed ? (
            <>
              <span>
                {completed.width}×{completed.height}
              </span>
              <span>{completed.fps} fps</span>
              <span>{codecLabel}</span>
              <span>{formatBytes(completed.size_bytes)}</span>
            </>
          ) : previewingItem ? (
            <>
              <span>{formatBytes(previewingItem.size_bytes)}</span>
              <span>{previewingItem.isStaged ? "Staged" : "Saved"}</span>
            </>
          ) : null}
        </div>

        <button
          type="button"
          onClick={handleMasterPlay}
          className={`preview-master-play button button-glass button-small ${
            masterPlaying ? "is-playing" : ""
          }`}
          aria-label={
            dual
              ? masterPlaying
                ? "Pause both videos"
                : "Play both videos"
              : masterPlaying
                ? "Pause video"
                : "Play video"
          }
        >
          {masterPlaying ? (
            <Pause className="h-3.5 w-3.5 fill-current" />
          ) : (
            <Play className="ml-0.5 h-3.5 w-3.5 fill-current" />
          )}
          {dual ? (masterPlaying ? "Pause both" : "Play both") : masterPlaying ? "Pause" : "Play"}
        </button>

        <div className="preview-footer-actions">
          {isStaged && (
            <button
              type="button"
              onClick={() => onDiscard(sourcePath)}
              className="button button-glass button-small is-danger"
            >
              <Trash2 className="h-3 w-3" />
              Discard
            </button>
          )}
          {!isStaged && (
            <button
              type="button"
              onClick={() => onRevealInFinder(sourcePath)}
              className="button button-glass button-small"
            >
              <FolderOpen className="h-3 w-3" />
              {revealInFileManagerLabel()}
            </button>
          )}
          <button
            type="button"
            onClick={onNewRecording}
            className="button button-glass button-small"
          >
            <Film className="h-3 w-3" />
            New recording
          </button>
        </div>
      </footer>
    </section>
  );
}
