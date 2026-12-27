import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Check, Circle, MoveHorizontal, X } from "lucide-react";
import { normalizeRect } from "../annotationReducer";
import type { Point, Rect } from "../types";

type DragMode =
  | "draw"
  | "move"
  | "move_mobile"
  | "nw"
  | "ne"
  | "sw"
  | "se"
  | "n"
  | "s"
  | "e"
  | "w";

function frameProtocolUrl(path: string): string {
  const nonce = Date.now();
  const isWindows = navigator.userAgent.includes("Windows");
  return isWindows
    ? `http://lsrframe.localhost${path}?t=${nonce}`
    : `lsrframe://localhost${path}?t=${nonce}`;
}

function initialRectForMode(framingMode: string): Rect {
  const sw = window.innerWidth;
  const sh = window.innerHeight;

  if (framingMode === "portrait9x16") {
    const h = Math.max(240, Math.round(sh * 0.82) & ~1);
    const w = Math.min(sw - 40, Math.round((h * 9) / 16) & ~1);
    return {
      x: Math.round((sw - w) / 2) & ~1,
      y: Math.round((sh - h) / 2) & ~1,
      width: w,
      height: h,
    };
  }

  if (framingMode === "dual_mode" || framingMode === "desktop16x9") {
    const maxW = Math.round(sw * 0.86) & ~1;
    const maxH = Math.round(sh * 0.82) & ~1;
    let w = maxW;
    let h = Math.round((w * 9) / 16) & ~1;
    if (h > maxH) {
      h = maxH;
      w = Math.round((h * 16) / 9) & ~1;
    }
    return {
      x: Math.round((sw - w) / 2) & ~1,
      y: Math.round((sh - h) / 2) & ~1,
      width: w,
      height: h,
    };
  }

  const w = Math.round(sw * 0.62) & ~1;
  const h = Math.round(sh * 0.62) & ~1;
  return {
    x: Math.round((sw - w) / 2) & ~1,
    y: Math.round((sh - h) / 2) & ~1,
    width: w,
    height: h,
  };
}

export function RegionPickerView({
  displayId,
  scaleFactor,
  framingMode = "custom_region",
  autoStart = false,
  initialOffsetRatio = 0,
}: {
  displayId: number;
  scaleFactor: number;
  framingMode?: string;
  autoStart?: boolean;
  initialOffsetRatio?: number;
}) {
  const [imageUrl] = useState(() => frameProtocolUrl(`/overlay/${displayId}`));
  const [rect, setRect] = useState<Rect>(() => initialRectForMode(framingMode));
  const [offsetRatio, setOffsetRatio] = useState<number>(initialOffsetRatio);
  const [drag, setDrag] = useState<{
    mode: DragMode;
    startPointer: Point;
    startRect: Rect;
    startOffsetRatio: number;
  } | null>(null);

  const isPortrait = framingMode === "portrait9x16";
  const isDual = framingMode === "dual_mode";

  const confirm = async () => {
    if (!rect || rect.width < 32 || rect.height < 32) return;
    const evenRect: Rect = {
      x: Math.max(0, rect.x) & ~1,
      y: Math.max(0, rect.y) & ~1,
      width: Math.max(64, rect.width & ~1),
      height: Math.max(64, rect.height & ~1),
    };
    await invoke("commit_recording_region", {
      rect: evenRect,
      autoStart,
      offsetRatio,
    });
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        void invoke("cancel_region_picker");
      } else if (e.key === "Enter" && rect) {
        e.preventDefault();
        void confirm();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  const startInteraction = (mode: DragMode, e: React.PointerEvent) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const p = { x: e.clientX, y: e.clientY };
    setDrag({ mode, startPointer: p, startRect: rect, startOffsetRatio: offsetRatio });
    if (mode === "draw") {
      setRect({ x: p.x, y: p.y, width: 1, height: 1 });
    }
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!drag) return;
    const dx = e.clientX - drag.startPointer.x;
    const dy = e.clientY - drag.startPointer.y;
    const r = drag.startRect;

    if (drag.mode === "move_mobile") {
      const mobW = Math.min(r.width, Math.round((r.height * 9) / 16));
      const slide = Math.max(1, r.width - mobW);
      const deltaRatio = (dx / slide) * 2;
      const clamped = Math.max(
        -1,
        Math.min(1, Math.round((drag.startOffsetRatio + deltaRatio) * 100) / 100),
      );
      setOffsetRatio(clamped);
      return;
    }

    if (drag.mode === "draw") {
      setRect(normalizeRect(drag.startPointer.x, drag.startPointer.y, e.clientX, e.clientY));
    } else if (drag.mode === "move") {
      const nx = Math.max(0, Math.min(window.innerWidth - r.width, r.x + dx));
      const ny = Math.max(0, Math.min(window.innerHeight - r.height, r.y + dy));
      setRect({ ...r, x: Math.round(nx), y: Math.round(ny) });
    } else {
      let x1 = r.x;
      let y1 = r.y;
      let x2 = r.x + r.width;
      let y2 = r.y + r.height;
      if (drag.mode === "nw" || drag.mode === "w" || drag.mode === "sw") x1 += dx;
      if (drag.mode === "ne" || drag.mode === "e" || drag.mode === "se") x2 += dx;
      if (drag.mode === "nw" || drag.mode === "n" || drag.mode === "ne") y1 += dy;
      if (drag.mode === "sw" || drag.mode === "s" || drag.mode === "se") y2 += dy;

      const next = normalizeRect(x1, y1, x2, y2);
      if (isPortrait) {
        const h = Math.max(160, Math.min(window.innerHeight - 24, next.height));
        const w = Math.round((h * 9) / 16);
        setRect({
          x: Math.max(0, Math.min(window.innerWidth - w, next.x)),
          y: Math.max(0, Math.min(window.innerHeight - h, next.y)),
          width: w,
          height: h,
        });
      } else {
        setRect({
          x: Math.max(0, next.x),
          y: Math.max(0, next.y),
          width: Math.max(160, Math.min(window.innerWidth - Math.max(0, next.x), next.width)),
          height: Math.max(120, Math.min(window.innerHeight - Math.max(0, next.y), next.height)),
        });
      }
    }
  };

  const handlePointerUp = () => {
    setDrag(null);
  };

  const innerMobW = Math.min(rect.width, Math.round((rect.height * 9) / 16));
  const maxSlide = Math.max(0, rect.width - innerMobW);
  const innerMobX = Math.round(((offsetRatio + 1) / 2) * maxSlide);

  const barW = isDual ? 470 : 340;
  let barLeft = Math.max(
    12,
    Math.min(rect.x + (rect.width - barW) / 2, window.innerWidth - barW - 12),
  );
  let barTop = rect.y + rect.height + 12;
  if (barTop + 48 > window.innerHeight - 8) {
    if (rect.y - 52 >= 44) {
      barTop = rect.y - 52;
    } else if (rect.x + rect.width + barW + 16 < window.innerWidth) {
      barLeft = rect.x + rect.width + 14;
      barTop = Math.max(52, rect.y + 12);
    } else {
      barTop = window.innerHeight - 56;
    }
  }

  return (
    <div
      className="relative h-screen w-screen select-none overflow-hidden cursor-crosshair bg-black"
      onPointerDown={(e) => startInteraction("draw", e)}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
    >
      <img
        src={imageUrl}
        alt=""
        draggable={false}
        className="pointer-events-none h-full w-full object-fill"
      />

      <div className="pointer-events-none fixed left-1/2 top-4 z-20 -translate-x-1/2 rounded-full bg-slate-950/95 px-4 py-1.5 text-xs font-medium text-slate-100 shadow-lg ring-1 ring-white/15">
        {isDual
          ? "Dual Mode · Drag any edge/corner to resize 16:9 frame · Drag 9:16 box left/right · Enter to start"
          : isPortrait
            ? "Portrait 9:16 · Drag to move · Drag any edge/corner to resize · Enter to start"
            : "Drag box to move · Drag any edge/corner to resize · Enter to confirm · Esc to cancel"}
      </div>

      {rect && rect.width > 4 && rect.height > 4 && (
        <>
          <div
            onPointerDown={(e) => startInteraction("move", e)}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            className={`absolute cursor-move border-2 border-dashed shadow-[0_0_0_9999px_rgba(0,0,0,0.48)] ${
              isDual ? "border-emerald-400" : "border-rose-500"
            }`}
            style={{
              left: rect.x,
              top: rect.y,
              width: rect.width,
              height: rect.height,
            }}
          >
            {isDual && (
              <>
                <div className="pointer-events-none absolute left-2.5 top-2 rounded bg-slate-950/85 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                  16:9 Desktop Boundary
                </div>
                <div
                  onPointerDown={(e) => startInteraction("move_mobile", e)}
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerUp}
                  title="Drag horizontally to position 9:16 Mobile Safe Zone"
                  className="absolute top-0 h-full cursor-ew-resize border-2 border-dashed border-rose-500"
                  style={{ left: innerMobX, width: innerMobW }}
                >
                  <div className="pointer-events-none mx-auto mt-2 inline-flex w-fit items-center gap-1 rounded-full bg-slate-950/90 px-2.5 py-0.5 text-[10px] font-semibold text-rose-300 shadow">
                    <MoveHorizontal className="h-3 w-3" />
                    9:16 Mobile · Drag
                  </div>
                </div>
              </>
            )}

            {/* 4 Edge Drag Strips for Effortless Resizing */}
            <div
              onPointerDown={(e) => startInteraction("n", e)}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              className="absolute -top-1.5 left-3 right-3 h-3 cursor-ns-resize"
            />
            <div
              onPointerDown={(e) => startInteraction("s", e)}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              className="absolute -bottom-1.5 left-3 right-3 h-3 cursor-ns-resize"
            />
            <div
              onPointerDown={(e) => startInteraction("w", e)}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              className="absolute -left-1.5 bottom-3 top-3 w-3 cursor-ew-resize"
            />
            <div
              onPointerDown={(e) => startInteraction("e", e)}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              className="absolute -right-1.5 bottom-3 top-3 w-3 cursor-ew-resize"
            />

            {/* 4 Visible Corner Handles */}
            {(
              [
                ["nw", "-left-2 -top-2 cursor-nwse-resize"],
                ["ne", "-right-2 -top-2 cursor-nesw-resize"],
                ["sw", "-left-2 -bottom-2 cursor-nesw-resize"],
                ["se", "-right-2 -bottom-2 cursor-nwse-resize"],
              ] as const
            ).map(([corner, cls]) => (
              <div
                key={corner}
                onPointerDown={(e) => startInteraction(corner, e)}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                className={`absolute h-4 w-4 rounded-full border-2 bg-white shadow ${
                  isDual ? "border-emerald-500" : "border-rose-500"
                } ${cls}`}
              />
            ))}
          </div>

          <div
            onPointerDown={(e) => e.stopPropagation()}
            className="fixed z-30 flex items-center gap-2.5 rounded-xl bg-slate-950/95 px-3 py-1.5 text-xs text-slate-100 shadow-2xl ring-1 ring-white/15"
            style={{ left: barLeft, top: barTop }}
          >
            <span className="font-mono text-[11px] text-slate-300">
              {Math.round(rect.width * scaleFactor)} × {Math.round(rect.height * scaleFactor)} px
            </span>
            {isDual && (
              <label className="flex items-center gap-1.5 border-l border-white/15 pl-2.5 text-[11px] text-slate-300">
                <span>9:16</span>
                <input
                  type="range"
                  min={-1}
                  max={1}
                  step={0.04}
                  value={offsetRatio}
                  onChange={(e) => setOffsetRatio(Number(e.target.value))}
                  className="w-20"
                />
              </label>
            )}
            <button
              type="button"
              onClick={() => void confirm()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1 text-xs font-semibold text-white hover:bg-rose-500"
            >
              {autoStart ? (
                <>
                  <Circle className="h-3 w-3 fill-current" />
                  Start Recording
                </>
              ) : (
                <>
                  <Check className="h-3.5 w-3.5" />
                  Confirm Frame
                </>
              )}
            </button>
            <button
              type="button"
              onClick={() => void invoke("cancel_region_picker")}
              className="inline-flex items-center gap-1 rounded-lg border border-white/20 px-2 py-1 text-xs hover:bg-white/10"
            >
              <X className="h-3.5 w-3.5" />
              Cancel
            </button>
          </div>
        </>
      )}
    </div>
  );
}
