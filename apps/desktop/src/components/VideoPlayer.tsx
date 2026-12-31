import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  Maximize2,
  Minimize2,
  Pause,
  PictureInPicture2,
  Play,
  Volume2,
  VolumeX,
} from "lucide-react";

import {
  formatPlaybackTime,
  motionPosAt,
  portraitVideoStyle,
  type VideoMotion,
} from "../videoMotion";

interface VideoPlayerProps {
  src: string;
  poster?: string;
  title?: string;
  badge?: string;
  /** Render a 9:16 portrait crop instead of the full frame. */
  crop?: "none" | "portrait";
  /** Mouse-follow timeline; falls back to staticCropPos when missing. */
  motion?: VideoMotion | null;
  /** Normalized horizontal crop position in [0, 1] for static 9:16 framing. */
  staticCropPos?: number;
  initialMuted?: boolean;
  autoPlay?: boolean;
  /** Opens the same video in a dedicated player window. */
  onDetach?: () => void;
  /** Reports playback state so a parent preview can coordinate multiple players. */
  onPlayStateChange?: (playing: boolean) => void;
  /** Reports playback time + duration (used to drive the edit timeline). */
  onTimeUpdate?: (current: number, duration: number) => void;
  /** Fill the parent container instead of using a fixed aspect-ratio card. */
  fill?: boolean;
  className?: string;
}

export interface VideoPlayerHandle {
  play: () => void;
  pause: () => void;
  seek: (time: number) => void;
  getPlayableTime: () => number;
  isMuted: () => boolean;
  setMuted: (muted: boolean) => void;
}

export const VideoPlayer = forwardRef<VideoPlayerHandle, VideoPlayerProps>(function VideoPlayer(
  {
    src,
    poster,
    title,
    badge,
    crop = "none",
    motion = null,
    staticCropPos = 0.5,
    initialMuted = true,
    autoPlay = false,
    onDetach,
    onPlayStateChange,
    onTimeUpdate,
    fill = false,
    className = "",
  }: VideoPlayerProps,
  ref,
) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const wasFullscreenRef = useRef(false);
  const [playing, setPlaying] = useState(false);
  const [muted, setMutedState] = useState(initialMuted);
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const expandedRef = useRef(false);
  const onPlayStateChangeRef = useRef(onPlayStateChange);
  expandedRef.current = expanded;
  onPlayStateChangeRef.current = onPlayStateChange;

  const isPortrait = crop === "portrait";
  const isFillMode = expanded || fill;

  // Keep the 9:16 crop transform in sync with playback/scrubbing without burning 60fps CPU when paused.
  useEffect(() => {
    const video = videoRef.current;
    if (!isPortrait) {
      if (video) {
        video.style.width = "";
        video.style.height = "";
        video.style.left = "";
        video.style.top = "";
      }
      return;
    }

    const hasMotion = Boolean(motion && motion.keyframes && motion.keyframes.length > 0);
    let raf = 0;

    const applyOnce = () => {
      const el = videoRef.current;
      if (!el) return;
      const nativeW = el.videoWidth || motion?.master_width || 1920;
      const nativeH = el.videoHeight || motion?.master_height || 1080;
      const pos = hasMotion
        ? motionPosAt(motion, el.currentTime)
        : Math.min(1, Math.max(0, staticCropPos));
      const style = portraitVideoStyle(nativeW, nativeH, pos);
      el.style.width = style.width;
      el.style.height = style.height;
      el.style.left = style.left;
      el.style.top = style.top;
    };

    const stopLoop = () => {
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
    };

    const tick = () => {
      applyOnce();
      const el = videoRef.current;
      if (hasMotion && el && !el.paused && !el.ended) {
        raf = requestAnimationFrame(tick);
      } else {
        raf = 0;
      }
    };

    const onPlay = () => {
      if (hasMotion && !raf) {
        raf = requestAnimationFrame(tick);
      } else {
        applyOnce();
      }
    };

    applyOnce();
    if (video) {
      video.addEventListener("loadedmetadata", applyOnce);
      video.addEventListener("seeked", applyOnce);
      video.addEventListener("timeupdate", applyOnce);
      video.addEventListener("play", onPlay);
      video.addEventListener("pause", stopLoop);
      video.addEventListener("ended", stopLoop);
      if (hasMotion && !video.paused && !video.ended) {
        raf = requestAnimationFrame(tick);
      }
    }

    return () => {
      stopLoop();
      if (video) {
        video.removeEventListener("loadedmetadata", applyOnce);
        video.removeEventListener("seeked", applyOnce);
        video.removeEventListener("timeupdate", applyOnce);
        video.removeEventListener("play", onPlay);
        video.removeEventListener("pause", stopLoop);
        video.removeEventListener("ended", stopLoop);
      }
    };
  }, [isPortrait, motion, staticCropPos, src]);

  const setWindowFullscreen = useCallback(async (next: boolean) => {
    try {
      await getCurrentWindow().setFullscreen(next);
    } catch {
      // The in-app overlay still fills the window if native fullscreen is unavailable.
    }
  }, []);

  const enterExpanded = useCallback(async () => {
    setExpanded(true);
    try {
      const win = getCurrentWindow();
      const alreadyFullscreen = await win.isFullscreen().catch(() => false);
      wasFullscreenRef.current = alreadyFullscreen;
      if (!alreadyFullscreen) await win.setFullscreen(true);
    } catch {
      // Ignore - overlay is still full-window.
    }
  }, []);

  const exitExpanded = useCallback(async () => {
    setExpanded(false);
    if (!wasFullscreenRef.current) {
      await setWindowFullscreen(false);
    }
    wasFullscreenRef.current = false;
  }, [setWindowFullscreen]);

  // Escape closes the fullscreen overlay; leaving the view restores windowed mode.
  useEffect(() => {
    if (!expanded) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        void exitExpanded();
      } else if (event.key === " " && event.target === document.body) {
        event.preventDefault();
        const video = videoRef.current;
        if (!video) return;
        if (video.paused) void video.play().catch(() => {});
        else video.pause();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [expanded, exitExpanded]);

  useEffect(() => {
    return () => {
      if (wasFullscreenRef.current === false && expandedRef.current) {
        void setWindowFullscreen(false);
      }
    };
  }, [setWindowFullscreen]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    setPlaying(false);
    setCurrent(0);
    setDuration(0);
    if (autoPlay) {
      void video.play().catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src]);

  useEffect(() => {
    onPlayStateChangeRef.current?.(playing);
  }, [playing]);

  const seek = useCallback((time: number) => {
    const video = videoRef.current;
    if (!video) return;
    const limit = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : time;
    const next = Math.max(0, Math.min(time, limit));
    video.currentTime = next;
    setCurrent(next);
  }, []);

  const play = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.ended) {
      video.currentTime = 0;
      setCurrent(0);
    }
    void video.play().catch(() => {});
  }, []);

  const pause = useCallback(() => {
    videoRef.current?.pause();
  }, []);

  const getPlayableTime = useCallback(() => {
    const video = videoRef.current;
    if (!video || video.ended) return 0;
    return Number.isFinite(video.currentTime) ? video.currentTime : 0;
  }, []);

  const applyMuted = useCallback((next: boolean) => {
    setMutedState(next);
    if (videoRef.current) videoRef.current.muted = next;
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      play,
      pause,
      seek,
      getPlayableTime,
      isMuted: () => muted,
      setMuted: applyMuted,
    }),
    [applyMuted, getPlayableTime, muted, pause, play, seek],
  );

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      void video.play().catch(() => {});
    } else {
      video.pause();
    }
  };

  const handleSeek = (value: number) => {
    seek(value);
  };

  const handleDetach = () => {
    if (!onDetach) return;
    if (expanded) {
      void exitExpanded().finally(onDetach);
    } else {
      onDetach();
    }
  };

  const wrapperClass = expanded
    ? "fixed inset-0 z-[200] flex flex-col bg-black text-white"
    : fill
      ? `flex h-full min-h-0 w-full flex-col bg-black text-white ${className}`
      : `flex w-full flex-col overflow-hidden rounded-xl bg-black text-white ring-1 ring-white/10 ${className}`;

  return (
    <div ref={wrapperRef} className={wrapperClass}>
      {expanded && (
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-white/10 bg-black/90 px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            {badge && (
              <span className="shrink-0 rounded-md bg-white/10 px-1.5 py-0.5 text-[12.5px] font-semibold text-white/90">
                {badge}
              </span>
            )}
            <span className="truncate text-xs font-medium text-white/90">
              {title ?? "Video Preview"}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            {onDetach && (
              <button
                type="button"
                onClick={handleDetach}
                title="Open in separate player window"
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 px-2.5 py-1.5 text-[13px] font-medium text-white/90 hover:bg-white/10"
              >
                <PictureInPicture2 className="h-3.5 w-3.5" />
                Pop out
              </button>
            )}
            <button
              type="button"
              onClick={() => void exitExpanded()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-white/10 px-2.5 py-1.5 text-[13px] font-medium text-white hover:bg-white/20"
            >
              <Minimize2 className="h-3.5 w-3.5" />
              Exit Fullscreen
            </button>
          </div>
        </div>
      )}

      <div
        className={
          isFillMode
            ? `relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-black ${expanded ? "p-3 sm:p-5" : ""}`
            : `relative w-full overflow-hidden bg-black ${
                isPortrait ? "aspect-[9/16]" : "aspect-video"
              }`
        }
      >
        <div
          className={
            isFillMode
              ? isPortrait
                ? "relative aspect-[9/16] h-full max-h-full max-w-full overflow-hidden bg-black"
                : "relative flex h-full min-h-0 w-full items-center justify-center"
              : "absolute inset-0 overflow-hidden"
          }
        >
          <video
            ref={videoRef}
            src={src}
            poster={poster}
            playsInline
            preload="metadata"
            muted={muted}
            onClick={togglePlay}
            onDoubleClick={() => void (expanded ? exitExpanded() : enterExpanded())}
            onLoadedMetadata={(e) => {
              const dur = Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : 0;
              setDuration(dur);
              onTimeUpdate?.(e.currentTarget.currentTime, dur);
              if (autoPlay) {
                void e.currentTarget.play().catch(() => {});
              } else if (e.currentTarget.currentTime === 0 && dur > 0.02) {
                try {
                  e.currentTarget.currentTime = Math.min(0.05, dur / 2);
                } catch {
                  // ignore seek failures on partially written recordings
                }
              }
            }}
            onDurationChange={(e) => {
              const dur = Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : 0;
              setDuration(dur);
              onTimeUpdate?.(e.currentTarget.currentTime, dur);
            }}
            onTimeUpdate={(e) => {
              setCurrent(e.currentTarget.currentTime);
              const dur = Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : 0;
              onTimeUpdate?.(e.currentTarget.currentTime, dur);
            }}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={() => setPlaying(false)}
            className={
              isPortrait
                ? "absolute max-w-none cursor-pointer select-none"
                : "h-full w-full cursor-pointer object-contain"
            }
            style={isPortrait ? { maxWidth: "none" } : undefined}
          />

          {!playing && (
            <button
              type="button"
              onClick={togglePlay}
              aria-label="Play video"
              className="absolute inset-0 flex items-center justify-center bg-black/15 transition hover:bg-black/25"
            >
              <span className="flex h-11 w-11 items-center justify-center rounded-full bg-black/70 text-white shadow-lg ring-1 ring-white/25 backdrop-blur">
                <Play className="ml-0.5 h-5 w-5 fill-current" />
              </span>
            </button>
          )}

          {badge && !expanded && (
            <span className="pointer-events-none absolute left-2 top-2 rounded-md bg-black/65 px-1.5 py-0.5 text-[12.5px] font-semibold text-white/90 backdrop-blur">
              {badge}
            </span>
          )}

          {!expanded && (
            <div className="absolute right-2 top-2 flex items-center gap-1">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  void enterExpanded();
                }}
                title="Expand to fullscreen"
                aria-label="Expand to fullscreen"
                className="inline-flex items-center gap-1 rounded-lg bg-black/65 px-1.5 py-1 text-[12.5px] font-medium text-white/90 backdrop-blur transition hover:bg-black/85"
              >
                <Maximize2 className="h-3 w-3" />
                Expand
              </button>
              {onDetach && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleDetach();
                  }}
                  title="Open in separate player window"
                  aria-label="Open in separate player window"
                  className="inline-flex items-center gap-1 rounded-lg bg-black/65 px-1.5 py-1 text-[12.5px] font-medium text-white/90 backdrop-blur transition hover:bg-black/85"
                >
                  <PictureInPicture2 className="h-3 w-3" />
                  Pop out
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      <div
        className={`flex shrink-0 items-center gap-2 border-t border-white/10 bg-black/85 ${
          expanded ? "px-4 py-2" : "px-2.5 py-1.5"
        }`}
      >
        <button
          type="button"
          onClick={togglePlay}
          aria-label={playing ? "Pause" : "Play"}
          className="rounded p-1 text-white/90 hover:bg-white/10"
        >
          {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
        </button>
        <span className="w-9 text-right font-mono text-[12.5px] tabular-nums text-white/70">
          {formatPlaybackTime(current)}
        </span>
        <input
          type="range"
          min={0}
          max={duration > 0 ? duration : 0}
          step={0.05}
          value={duration > 0 ? Math.min(current, duration) : 0}
          disabled={duration <= 0}
          onChange={(e) => handleSeek(Number(e.target.value))}
          aria-label="Seek"
          className="h-1 min-w-0 flex-1 cursor-pointer accent-rose-500 disabled:cursor-default disabled:opacity-40"
        />
        <span className="w-9 font-mono text-[12.5px] tabular-nums text-white/70">
          {formatPlaybackTime(duration)}
        </span>
        <button
          type="button"
          onClick={() => applyMuted(!muted)}
          title={muted ? "Unmute" : "Mute"}
          aria-label={muted ? "Unmute" : "Mute"}
          className="rounded p-1 text-white/90 hover:bg-white/10"
        >
          {muted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
        </button>
        <button
          type="button"
          onClick={() => void (expanded ? exitExpanded() : enterExpanded())}
          title={expanded ? "Exit fullscreen" : "Fullscreen"}
          aria-label={expanded ? "Exit fullscreen" : "Fullscreen"}
          className="rounded p-1 text-white/90 hover:bg-white/10"
        >
          {expanded ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
        </button>
      </div>
    </div>
  );
});
