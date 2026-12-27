export interface MotionKeyframe {
  /** Seconds on the master recording timeline. */
  t: number;
  /** Normalized horizontal position of the 9:16 crop in [0, 1]. */
  pos: number;
}

export interface VideoMotion {
  version?: number;
  master_width: number;
  master_height: number;
  mobile_width: number;
  keyframes: MotionKeyframe[];
}

export interface PortraitVideoStyle {
  width: string;
  height: string;
  left: string;
  top: string;
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/** Evaluate the mouse-follow crop position (0..1) at a timeline time, linearly interpolated. */
export function motionPosAt(motion: VideoMotion | null | undefined, timeSec: number): number {
  const frames = motion?.keyframes;
  if (!frames || frames.length === 0) return 0.5;
  if (!Number.isFinite(timeSec) || timeSec <= frames[0].t) return clamp01(frames[0].pos);
  const last = frames[frames.length - 1];
  if (timeSec >= last.t) return clamp01(last.pos);

  let lo = 0;
  let hi = frames.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].t <= timeSec) lo = mid;
    else hi = mid;
  }
  const a = frames[lo];
  const b = frames[hi];
  const span = b.t - a.t;
  if (span <= 1e-9) return clamp01(b.pos);
  const frac = clamp01((timeSec - a.t) / span);
  return clamp01(a.pos + (b.pos - a.pos) * frac);
}

/**
 * Compute CSS styles for a `<video>` element rendered inside a 9:16 frame so that the
 * visible region matches the exported mobile crop (full height, 9:16 width, panned by pos).
 */
export function portraitVideoStyle(
  videoWidth: number,
  videoHeight: number,
  pos: number,
): PortraitVideoStyle {
  const safeW = Math.max(2, videoWidth || 1920);
  const safeH = Math.max(2, videoHeight || 1080);
  const idealH = safeH & ~1;
  const idealW = Math.round((idealH * 9) / 16) & ~1;
  const cropW = Math.max(2, Math.min(idealW, safeW) & ~1);
  const slackX = Math.max(0, safeW - cropW);
  const cropX = clamp01(pos) * slackX;
  return {
    width: `${(safeW / cropW) * 100}%`,
    height: `${(safeH / idealH) * 100}%`,
    left: `${-(cropX / cropW) * 100}%`,
    top: "0%",
  };
}

/** Format seconds as m:ss (or h:mm:ss) for compact player controls. */
export function formatPlaybackTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const whole = Math.floor(seconds);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${m}:${String(s).padStart(2, "0")}`;
}
