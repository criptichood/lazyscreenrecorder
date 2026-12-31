import type {
  DisplayInfo,
  FramingMode,
  QualityPreset,
  Rect,
  VideoCompressionTier,
} from "../../types";

export const IS_MAC = navigator.userAgent.includes("Mac");

export const COMPRESSION_TIERS: Record<
  VideoCompressionTier,
  { label: string; factor: number; rateLabel: string }
> = {
  compact: { label: "Compact", factor: 0.5, rateLabel: "~3–6 MB/min" },
  balanced: { label: "Balanced", factor: 1.0, rateLabel: "~6–14 MB/min" },
  high: { label: "High", factor: 1.6, rateLabel: "~14–28 MB/min" },
};

export const FRAMING_LABELS: Record<FramingMode, string> = {
  desktop16x9: "Desktop 16:9",
  portrait9x16: "Portrait 9:16",
  custom_region: "Custom region",
  dual_mode: "Dual Mode · 16:9 + 9:16",
};

export function formatDuration(ms: number): string {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

export interface ComputedRecordingGeometry {
  cropRect: Rect | null;
  outW: number;
  outH: number;
  bitrateMbps: number;
  frameLabel: string;
}

export function computeRecordingGeometry(params: {
  activeDisplay: DisplayInfo;
  activePreset: QualityPreset;
  framingMode: FramingMode;
  chosenRect: Rect | null;
  fps: number;
  compressionTier: VideoCompressionTier;
}): ComputedRecordingGeometry | { error: string } {
  const { activeDisplay, activePreset, framingMode, chosenRect, fps, compressionTier } = params;
  let cropRect: Rect | null = null;
  let outW = activePreset.width;
  let outH = activePreset.height;
  const baseBitrate =
    fps >= 60 ? activePreset.bitrate_60fps_mbps : activePreset.bitrate_30fps_mbps;
  let bitrateMbps = Math.max(
    2,
    Math.round(baseBitrate * COMPRESSION_TIERS[compressionTier].factor),
  );
  let frameLabel = "Recording Desktop 16:9";

  const lw = activeDisplay.logical_bounds.width;
  const lh = activeDisplay.logical_bounds.height;
  if (framingMode === "dual_mode") {
    // Preserve exact display/region aspect ratio while staying safely inside VideoToolbox H.264
    // hardware macroblock limits (<= 1440p @ 60fps or <= 1920p @ 30fps).
    const maxMasterH = fps >= 60 ? 1440 : 1920;
    const srcW = chosenRect
      ? Math.round(chosenRect.width * activeDisplay.scale_factor)
      : activeDisplay.physical_width;
    const srcH = chosenRect
      ? Math.round(chosenRect.height * activeDisplay.scale_factor)
      : activeDisplay.physical_height;
    cropRect = chosenRect ?? null;
    const scaleDown = srcH > maxMasterH ? maxMasterH / srcH : 1;
    outW = Math.max(640, Math.round(srcW * scaleDown) & ~1);
    outH = Math.max(480, Math.round(srcH * scaleDown) & ~1);
    bitrateMbps = Math.max(14, bitrateMbps);
    frameLabel = "Dual Mode · 16:9 + 9:16";
  } else if (framingMode === "custom_region") {
    if (!chosenRect) {
      return { error: "Select a recording region first" };
    }
    cropRect = chosenRect;
    outW = Math.max(64, Math.round(chosenRect.width * activeDisplay.scale_factor) & ~1);
    outH = Math.max(64, Math.round(chosenRect.height * activeDisplay.scale_factor) & ~1);
    frameLabel = `Recording Region ${outW}×${outH}`;
  } else if (framingMode === "portrait9x16") {
    if (chosenRect) {
      cropRect = chosenRect;
    } else {
      const cropH = Math.round(lh * 0.82) & ~1;
      const cropW = Math.min(lw, Math.round((cropH * 9) / 16)) & ~1;
      cropRect = {
        x: Math.floor((lw - cropW) / 2) & ~1,
        y: Math.floor((lh - cropH) / 2) & ~1,
        width: cropW,
        height: cropH,
      };
    }
    frameLabel = `Recording Portrait 9:16 (${outW}×${outH})`;
  } else if (framingMode === "desktop16x9") {
    if (chosenRect) {
      cropRect = chosenRect;
    } else if (lw / lh < 1.7) {
      const cropH = Math.min(lh, Math.round((lw * 9) / 16)) & ~1;
      const cropY = Math.floor((lh - cropH) / 2);
      cropRect = { x: 0, y: cropY, width: lw & ~1, height: cropH };
    }
    frameLabel = `Recording Desktop 16:9 (${outW}×${outH})`;
  }

  return { cropRect, outW, outH, bitrateMbps, frameLabel };
}
