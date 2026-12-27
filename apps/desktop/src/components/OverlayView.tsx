import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { normalizeRect } from "../annotationReducer";
import type { Point, Rect, WindowInfo } from "../types";

interface OverlayViewProps {
  displayId: number;
  scaleFactor: number;
}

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

const LOUPE_SIZE = 120;
const LOUPE_ZOOM = 6;

export function OverlayView({ displayId, scaleFactor }: OverlayViewProps) {
  const [imageUrl] = useState<string>(() => frameProtocolUrl(`/overlay/${displayId}`));
  const [loadError, setLoadError] = useState(false);
  const [windows, setWindows] = useState<WindowInfo[]>([]);
  const [cursor, setCursor] = useState<Point | null>(null);
  const [hoveredWindow, setHoveredWindow] = useState<WindowInfo | null>(null);
  const [dragStart, setDragStart] = useState<Point | null>(null);
  const [dragCurrent, setDragCurrent] = useState<Point | null>(null);
  const [pixelHex, setPixelHex] = useState<string>("#000000");

  const imgRef = useRef<HTMLImageElement | null>(null);
  const loupeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const pixelProbeCanvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    invoke<WindowInfo[]>("get_overlay_windows", { displayId })
      .then((list) => setWindows(list))
      .catch(() => setWindows([]));

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        void invoke("cancel_snip");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [displayId]);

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

    // Center crosshair
    const mid = LOUPE_SIZE / 2;
    lctx.strokeStyle = "rgba(244, 63, 94, 0.9)";
    lctx.lineWidth = 1.5;
    lctx.beginPath();
    lctx.moveTo(mid, 0);
    lctx.lineTo(mid, LOUPE_SIZE);
    lctx.moveTo(0, mid);
    lctx.lineTo(LOUPE_SIZE, mid);
    lctx.stroke();

    // Sample center pixel color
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
      // Ignore if pixel read unavailable
    }
  }, [cursor]);

  const selection: Rect | null =
    dragStart && dragCurrent
      ? normalizeRect(dragStart.x, dragStart.y, dragCurrent.x, dragCurrent.y)
      : null;

  const isDraggingRegion = Boolean(
    selection && (selection.width >= 6 || selection.height >= 6),
  );

  const findHoveredWindow = (x: number, y: number): WindowInfo | null => {
    for (const w of windows) {
      const b = w.local_bounds;
      if (x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height) {
        return w;
      }
    }
    return null;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = { x: e.clientX, y: e.clientY };
    setDragStart(p);
    setDragCurrent(p);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const p = { x: e.clientX, y: e.clientY };
    setCursor(p);
    if (dragStart) {
      setDragCurrent(p);
    } else {
      setHoveredWindow(findHoveredWindow(p.x, p.y));
    }
  };

  const handlePointerUp = async (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStart) return;
    const rect = normalizeRect(dragStart.x, dragStart.y, e.clientX, e.clientY);
    setDragStart(null);
    setDragCurrent(null);

    // Click without dragging -> Window Snap if hovering a window!
    if (rect.width < 6 && rect.height < 6) {
      const targetWin = hoveredWindow ?? findHoveredWindow(e.clientX, e.clientY);
      if (targetWin) {
        const b = targetWin.local_bounds;
        const winLabel = targetWin.owner_name
          ? targetWin.title
            ? `${targetWin.owner_name} — ${targetWin.title}`
            : targetWin.owner_name
          : "Window";
        await invoke("commit_region_snip", {
          displayId,
          x: b.x,
          y: b.y,
          width: b.width,
          height: b.height,
          label: winLabel,
        });
        return;
      }
      await invoke("cancel_snip");
      return;
    }

    await invoke("commit_region_snip", {
      displayId,
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      label: null,
    });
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
      onPointerDown={handlePointerDown}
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

      {/* Top Hint Pill */}
      {!isDraggingRegion && (
        <div className="pointer-events-none fixed left-1/2 top-6 z-20 -translate-x-1/2 rounded-full bg-slate-950/90 px-4 py-1.5 text-xs font-medium text-slate-100 shadow-lg ring-1 ring-white/15">
          {loadError
            ? "Could not load frozen frame — press Esc to cancel"
            : hoveredWindow
              ? `Click to snap "${hoveredWindow.owner_name || "Window"}" · Drag for custom region · Esc to cancel`
              : "Drag to snip region · Hover & click a window to snap · Press Esc to cancel"}
        </div>
      )}

      {/* Window Snap Highlight (when hovering before dragging) */}
      {!isDraggingRegion && hoveredWindow && (
        <div
          className="pointer-events-none absolute border-2 border-sky-400 bg-sky-400/10 shadow-[0_0_0_9999px_rgba(0,0,0,0.35)] transition-all duration-75"
          style={{
            left: hoveredWindow.local_bounds.x,
            top: hoveredWindow.local_bounds.y,
            width: hoveredWindow.local_bounds.width,
            height: hoveredWindow.local_bounds.height,
          }}
        >
          <div className="inline-block rounded-br-md bg-sky-500 px-2 py-0.5 text-[11px] font-medium text-white shadow">
            {hoveredWindow.owner_name}
            {hoveredWindow.title ? ` · ${hoveredWindow.title.slice(0, 40)}` : ""}
          </div>
        </div>
      )}

      {/* Custom Drag Selection Cutout + Dimensions */}
      {isDraggingRegion && selection && (
        <>
          <div
            className="pointer-events-none absolute border-2 border-rose-500 shadow-[0_0_0_9999px_rgba(0,0,0,0.45)]"
            style={{
              left: selection.x,
              top: selection.y,
              width: selection.width,
              height: selection.height,
            }}
          />
          <div
            className="pointer-events-none absolute z-20 rounded-md bg-slate-950/95 px-2.5 py-1 text-xs font-mono text-slate-100 shadow-lg ring-1 ring-white/15"
            style={{
              left: Math.min(selection.x, window.innerWidth - 180),
              top: selection.y > 36 ? selection.y - 32 : selection.y + selection.height + 8,
            }}
          >
            {Math.round(selection.width * scaleFactor)} × {Math.round(selection.height * scaleFactor)} px
            {scaleFactor > 1.05 ? ` (${scaleFactor}×)` : ""}
          </div>
        </>
      )}

      {/* Live 6x Pixel Loupe Magnifier */}
      {cursor && !loadError && (
        <div
          className="pointer-events-none fixed z-30 flex flex-col items-center overflow-hidden rounded-xl bg-slate-950/95 shadow-2xl ring-1 ring-white/20"
          style={{ left: loupeLeft, top: loupeTop, width: LOUPE_SIZE }}
        >
          <canvas
            ref={loupeCanvasRef}
            width={LOUPE_SIZE}
            height={LOUPE_SIZE}
            className="block"
          />
          <div className="flex w-full items-center justify-between gap-1 px-2 py-1 font-mono text-[10px] text-slate-200">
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
