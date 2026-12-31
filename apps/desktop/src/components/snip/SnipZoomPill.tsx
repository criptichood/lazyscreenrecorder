import { ZoomIn, ZoomOut } from "lucide-react";

export interface SnipZoomPillProps {
  zoom: number;
  onZoomChange: (nextZoom: number) => void;
  onFit: () => void;
  onActualSize: () => void;
}

const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6];

export function SnipZoomPill({
  zoom,
  onZoomChange,
  onFit,
  onActualSize,
}: SnipZoomPillProps) {
  return (
    <div
      className="zoom-pill lsr-snip-zoom glass-float"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        aria-label="Zoom out"
        onClick={() => {
          const prev = [...ZOOM_STEPS].reverse().find((s) => s < zoom - 0.01) ?? 0.15;
          onZoomChange(prev);
        }}
      >
        <ZoomOut className="h-3.5 w-3.5" />
      </button>
      <span>{Math.round(zoom * 100)}%</span>
      <button
        type="button"
        aria-label="Zoom in"
        onClick={() => {
          const next = ZOOM_STEPS.find((s) => s > zoom + 0.01) ?? 6;
          onZoomChange(next);
        }}
      >
        <ZoomIn className="h-3.5 w-3.5" />
      </button>
      <span className="zoom-divider" />
      <button
        type="button"
        className="zoom-fit"
        onClick={onFit}
      >
        Fit
      </button>
      <button
        type="button"
        onClick={onActualSize}
      >
        100%
      </button>
    </div>
  );
}
