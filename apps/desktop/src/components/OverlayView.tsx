import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AppWindow, Check, Crop, Monitor, X } from "lucide-react";
import { normalizeRect } from "../annotationReducer";
import type { Point, Rect, WindowInfo } from "../types";

interface OverlayViewProps {
  displayId: number;
  scaleFactor: number;
}

type SnipMode = "region" | "window";
type DragMode = "draw" | "move" | "nw" | "ne" | "sw" | "se";

function frameProtocolUrl(path: string): string {
  const nonce = Date.now();
  const isWindows = navigator.userAgent.includes("Windows");
  return isWindows
    ? `http://lsrframe.localhost${path}?t=${nonce}`
    : `lsrframe://localhost${path}?t=${nonce}`;
}

function rgbToHex(r: number, g: number, b: number): string {
  return (
    "#" +
    [r, g, b]
      .map((v) => v.toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase()
  );
}

const LOUPE_SIZE = 116;
const LOUPE_ZOOM = 6;

export function OverlayView({ displayId, scaleFactor }: OverlayViewProps) {
  const [imageUrl] = useState<string>(() => frameProtocolUrl(`/overlay/${displayId}`));
  const [loadError, setLoadError] = useState(false);
  const [snipMode, setSnipMode] = useState<SnipMode>("region");
  const [windows, setWindows] = useState<WindowInfo[]>([]);
  const [cursor, setCursor] = useState<Point | null>(null);
  const [hoveredWindow, setHoveredWindow] = useState<WindowInfo | null>(null);
  const [selection, setSelection] = useState<Rect | null>(null);
  const [selectionLabel, setSelectionLabel] = useState<string | null>(null);
  const [drag, setDrag] = useState<{
    mode: DragMode;
    startPointer: Point;
    startRect: Rect;
  } | null>(null);
  const [pixelHex, setPixelHex] = useState<string>("#000000");

  const imgRef = useRef<HTMLImageElement | null>(null);
  const loupeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const pixelProbeCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const commitCapture = async (rect: Rect, label: string | null) => {
    if (rect.width < 4 || rect.height < 4) return;
    try {
      await invoke("commit_region_snip", {
        displayId,
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        label,
      });
    } catch {
      await invoke("cancel_snip").catch(() => {});
    }
  };

  useEffect(() => {
    invoke<WindowInfo[]>("get_overlay_windows", { displayId })
      .then((list) => setWindows(list))
      .catch(() => setWindows([]));
  }, [displayId]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        void invoke("cancel_snip").catch(() => {});
      } else if (e.key === "Enter" && selection) {
        e.preventDefault();
        void commitCapture(selection, selectionLabel);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [displayId, selection, selectionLabel]);

  // Draw zoomed 6x Pixel Loupe around cursor
  useEffect(() => {
    const img = imgRef.current;
    const loupe = loupeCanvasRef.current;
    if (!img || !loupe || !cursor || !img.complete || img.naturalWidth === 0) return;

    const lctx = loupe.getContext("2d");
    if (!lctx) return;

    const scaleX = img.naturalWidth / window.innerWidth;
    const scaleY = img.naturalHeight / window.innerHeight;
    const srcCx = Math.round(cursor.x * scaleX);
    const srcCy = Math.round(cursor.y * scaleY);
    const sampleSpan = Math.round(LOUPE_SIZE / LOUPE_ZOOM);
    const sx = Math.max(0, Math.min(img.naturalWidth - sampleSpan, srcCx - Math.floor(sampleSpan / 2)));
    const sy = Math.max(0, Math.min(img.naturalHeight - sampleSpan, srcCy - Math.floor(sampleSpan / 2)));

    lctx.imageSmoothingEnabled = false;
    lctx.clearRect(0, 0, LOUPE_SIZE, LOUPE_SIZE);
    lctx.drawImage(img, sx, sy, sampleSpan, sampleSpan, 0, 0, LOUPE_SIZE, LOUPE_SIZE);

    const mid = LOUPE_SIZE / 2;
    lctx.strokeStyle = "rgba(244, 63, 94, 0.9)";
    lctx.lineWidth = 1.5;
    lctx.beginPath();
    lctx.moveTo(mid, 0);
    lctx.lineTo(mid, LOUPE_SIZE);
    lctx.moveTo(0, mid);
    lctx.lineTo(LOUPE_SIZE, mid);
    lctx.stroke();

    try {
      if (!pixelProbeCanvasRef.current) {
        pixelProbeCanvasRef.current = document.createElement("canvas");
        pixelProbeCanvasRef.current.width = 1;
        pixelProbeCanvasRef.current.height = 1;
      }
      const pctx = pixelProbeCanvasRef.current.getContext("2d", { willReadFrequently: true });
      if (pctx) {
        pctx.drawImage(img, srcCx, srcCy, 1, 1, 0, 0, 1, 1);
        const data = pctx.getImageData(0, 0, 1, 1).data;
        setPixelHex(rgbToHex(data[0], data[1], data[2]));
      }
    } catch {
      // Ignore pixel read error
    }
  }, [cursor]);

  const findHoveredWindow = (x: number, y: number): WindowInfo | null => {
    for (const w of windows) {
      const b = w.local_bounds;
      if (x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height) {
        return w;
      }
    }
    return null;
  };

  const startInteraction = (mode: DragMode, e: React.PointerEvent) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    const p = { x: e.clientX, y: e.clientY };

    // In Window mode, clicking picks the hovered window into an adjustable selection box!
    if (mode === "draw" && snipMode === "window") {
      const targetWin = hoveredWindow ?? findHoveredWindow(p.x, p.y);
      if (targetWin) {
        const winLabel = targetWin.owner_name
          ? targetWin.title
            ? `${targetWin.owner_name} - ${targetWin.title}`
            : targetWin.owner_name
          : "Window";
        setSelection(targetWin.local_bounds);
        setSelectionLabel(winLabel);
        return;
      }
    }

    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const base = selection ?? { x: p.x, y: p.y, width: 1, height: 1 };
    setDrag({ mode, startPointer: p, startRect: base });
    if (mode === "draw") {
      setSelection({ x: p.x, y: p.y, width: 1, height: 1 });
      setSelectionLabel(null);
    }
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const p = { x: e.clientX, y: e.clientY };
    setCursor(p);

    if (drag) {
      const dx = p.x - drag.startPointer.x;
      const dy = p.y - drag.startPointer.y;
      const r = drag.startRect;

      if (drag.mode === "draw") {
        setSelection(normalizeRect(drag.startPointer.x, drag.startPointer.y, p.x, p.y));
      } else if (drag.mode === "move") {
        const nx = Math.max(0, Math.min(window.innerWidth - r.width, r.x + dx));
        const ny = Math.max(0, Math.min(window.innerHeight - r.height, r.y + dy));
        setSelection({ ...r, x: Math.round(nx), y: Math.round(ny) });
      } else {
        let x1 = r.x;
        let y1 = r.y;
        let x2 = r.x + r.width;
        let y2 = r.y + r.height;
        if (drag.mode === "nw") {
          x1 += dx;
          y1 += dy;
        } else if (drag.mode === "ne") {
          x2 += dx;
          y1 += dy;
        } else if (drag.mode === "sw") {
          x1 += dx;
          y2 += dy;
        } else if (drag.mode === "se") {
          x2 += dx;
          y2 += dy;
        }
        setSelection(normalizeRect(x1, y1, x2, y2));
      }
      return;
    }

    if (snipMode === "window") {
      setHoveredWindow(findHoveredWindow(p.x, p.y));
    } else if (hoveredWindow) {
      setHoveredWindow(null);
    }
  };

  const handlePointerUp = () => {
    if (drag && selection && selection.width < 6 && selection.height < 6) {
      setSelection(null);
    }
    setDrag(null);
  };

  const loupeLeft = cursor
    ? cursor.x + 24 + LOUPE_SIZE > window.innerWidth
      ? cursor.x - LOUPE_SIZE - 24
      : cursor.x + 24
    : 0;
  const loupeTop = cursor
    ? cursor.y + 24 + LOUPE_SIZE + 34 > window.innerHeight
      ? cursor.y - LOUPE_SIZE - 48
      : cursor.y + 24
    : 0;

  return (
    <div
      className="relative h-screen w-screen select-none overflow-hidden cursor-crosshair bg-black"
      onPointerDown={(e) => startInteraction("draw", e)}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
    >
      {!loadError && (
        <img
          ref={imgRef}
          src={imageUrl}
          crossOrigin="anonymous"
          alt=""
          draggable={false}
          onError={() => setLoadError(true)}
          className="pointer-events-none h-full w-full object-fill"
        />
      )}

      {/* Subtle dim layer */}
      <div className="pointer-events-none absolute inset-0 bg-black/25" />

      <div onPointerDown={(e) => e.stopPropagation()} className="guide-toolbar">
        <button
          type="button"
          onClick={() => {
            setSnipMode("region");
            setHoveredWindow(null);
          }}
          className={`guide-toolbar-btn ${snipMode === "region" ? "is-active" : ""}`}
        >
          <Crop className="h-3.5 w-3.5" />
          Region
        </button>
        <button
          type="button"
          onClick={() => setSnipMode("window")}
          className={`guide-toolbar-btn is-sky ${snipMode === "window" ? "is-active" : ""}`}
        >
          <AppWindow className="h-3.5 w-3.5" />
          Window
        </button>
        <button
          type="button"
          onClick={() =>
            void commitCapture(
              { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight },
              `Full ${Math.round(window.innerWidth * scaleFactor)}×${Math.round(window.innerHeight * scaleFactor)}`,
            )
          }
          className="guide-toolbar-btn"
        >
          <Monitor className="h-3.5 w-3.5" />
          Full Screen
        </button>
        <div className="guide-toolbar-sep" />
        <button
          type="button"
          onClick={() => void invoke("cancel_snip")}
          className="guide-toolbar-btn"
          title="Cancel (Esc)"
        >
          <X className="h-3.5 w-3.5" />
          Esc
        </button>
      </div>

      {snipMode === "window" && !selection && hoveredWindow && (
        <div
          className="guide-window-highlight pointer-events-none"
          style={{
            left: hoveredWindow.local_bounds.x,
            top: hoveredWindow.local_bounds.y,
            width: hoveredWindow.local_bounds.width,
            height: hoveredWindow.local_bounds.height,
          }}
        >
          <div className="guide-label is-desktop" style={{ position: "absolute", left: 12, top: 12 }}>
            <span className="guide-label-dot" />
            Click to select: {hoveredWindow.owner_name}
            {hoveredWindow.title ? ` · ${hoveredWindow.title.slice(0, 36)}` : ""}
          </div>
        </div>
      )}

      {selection && selection.width >= 6 && selection.height >= 6 && (
        <>
          <div
            onPointerDown={(e) => startInteraction("move", e)}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            className="guide-selection-frame cursor-move"
            style={{
              left: selection.x,
              top: selection.y,
              width: selection.width,
              height: selection.height,
            }}
          >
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

          {!drag && (
            <div
              onPointerDown={(e) => e.stopPropagation()}
              className="guide-action-bar"
              style={{
                left: Math.max(12, Math.min(selection.x, window.innerWidth - 330)),
                top:
                  selection.y + selection.height + 52 < window.innerHeight
                    ? selection.y + selection.height + 10
                    : Math.max(56, selection.y - 48),
              }}
            >
              <span className="guide-meta">
                {Math.round(selection.width * scaleFactor)} × {Math.round(selection.height * scaleFactor)} px
              </span>
              <button
                type="button"
                onClick={() => void commitCapture(selection, selectionLabel)}
                className="guide-action-btn is-primary"
              >
                <Check className="h-3.5 w-3.5" />
                Capture
              </button>
              <button
                type="button"
                onClick={() => {
                  setSelection(null);
                  setSelectionLabel(null);
                }}
                className="guide-action-btn"
              >
                Reset
              </button>
            </div>
          )}
        </>
      )}

      {cursor && !loadError && (drag || !selection) && (
        <div className="guide-loupe" style={{ left: loupeLeft, top: loupeTop, width: LOUPE_SIZE }}>
          <canvas ref={loupeCanvasRef} width={LOUPE_SIZE} height={LOUPE_SIZE} className="block" />
          <div className="guide-loupe-meta">
            <span className="flex items-center gap-1">
              <span
                className="inline-block h-2.5 w-2.5 rounded-sm border border-white/30"
                style={{ backgroundColor: pixelHex }}
              />
              {pixelHex}
            </span>
            <span>
              {Math.round(cursor.x * scaleFactor)},{Math.round(cursor.y * scaleFactor)}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
