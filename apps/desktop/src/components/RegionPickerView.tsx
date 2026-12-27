import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Check, Circle, MousePointer2, X } from "lucide-react";
import { normalizeRect } from "../annotationReducer";
import type { Point, Rect } from "../types";

type DragMode =
  | "draw"
  | "move"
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
  // Dual Mode now uses mouse-follow 9:16; offset is only a fallback/initial hint.
  const offsetRatio = initialOffsetRatio;
  const [drag, setDrag] = useState<{
    mode: DragMode;
    startPointer: Point;
    startRect: Rect;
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
    try {
      await invoke("commit_recording_region", {
        rect: evenRect,
        autoStart,
        offsetRatio,
      });
    } catch {
      await invoke("cancel_region_picker").catch(() => {});
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        void invoke("cancel_region_picker").catch(() => {});
      } else if (e.key === "Enter" && rect) {
        e.preventDefault();
        void confirm();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [rect, autoStart, offsetRatio]);

  const startInteraction = (mode: DragMode, e: React.PointerEvent) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const p = { x: e.clientX, y: e.clientY };
    setDrag({ mode, startPointer: p, startRect: rect });
    if (mode === "draw") {
      setRect({ x: p.x, y: p.y, width: 1, height: 1 });
    }
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!drag) return;
    const dx = e.clientX - drag.startPointer.x;
    const dy = e.clientY - drag.startPointer.y;
    const r = drag.startRect;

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
  const innerMobX = Math.round(((offsetRatio + 1) / 2) * maxSlide) & ~1;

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

      <div className="guide-hint">
        {isDual
          ? "Dual Mode · Drag to move or resize the desktop recording container · 9:16 crop follows your cursor live · Enter to start"
          : isPortrait
            ? "Portrait 9:16 · Drag to move · Drag any edge or corner to resize · Enter to start"
            : `Drag box to move · Drag any edge or corner to resize · Enter to ${autoStart ? "start" : "confirm"} · Esc to cancel`}
      </div>

      {rect && rect.width > 4 && rect.height > 4 && (
        <>
          <div
            onPointerDown={(e) => startInteraction("move", e)}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            className={`guide-frame cursor-move ${
              isDual ? "is-desktop is-dual-recording" : "is-rose is-recording"
            }`}
            style={{
              left: rect.x,
              top: rect.y,
              width: rect.width,
              height: rect.height,
            }}
          >
            <div
              className={`guide-label ${
                isDual || framingMode === "desktop16x9" ? "is-desktop" : isPortrait ? "is-mobile" : ""
              }`}
              style={{ position: "absolute", left: 12, top: 12 }}
            >
              <span className="guide-label-dot" />
              {isDual
                ? "16:9 Desktop"
                : isPortrait
                  ? "9:16 Portrait"
                  : framingMode === "desktop16x9"
                    ? "16:9 Desktop"
                    : "Custom region"}
            </div>
            {isDual && (
              <div
                title="9:16 Mobile crop follows the mouse cursor while recording"
                className="guide-frame is-mobile"
                style={{ left: innerMobX, top: 0, width: innerMobW, height: "100%" }}
              >
                <div
                  className="guide-label is-mobile"
                  style={{
                    position: "absolute",
                    left: "50%",
                    top: 12,
                    transform: "translateX(-50%)",
                  }}
                >
                  <MousePointer2 className="h-3 w-3" />
                  9:16 Mobile
                </div>
              </div>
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
                className={`guide-handle ${cls}`}
              />
            ))}
          </div>

          <div
            onPointerDown={(e) => e.stopPropagation()}
            className="guide-action-bar"
            style={{ left: barLeft, top: barTop }}
          >
            <span className="guide-meta">
              {Math.round(rect.width * scaleFactor)} × {Math.round(rect.height * scaleFactor)} px
            </span>
            {isDual && (
              <span className="guide-meta-note">
                <MousePointer2 className="h-3 w-3" />
                9:16 follows cursor
              </span>
            )}
            <button
              type="button"
              onClick={() => void confirm()}
              className="guide-action-btn is-primary"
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
              className="guide-action-btn"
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
