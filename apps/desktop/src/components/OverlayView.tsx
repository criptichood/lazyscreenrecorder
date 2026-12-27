import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { normalizeRect } from "../annotationReducer";
import type { Point, Rect } from "../types";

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

export function OverlayView({ displayId, scaleFactor }: OverlayViewProps) {
  const [imageUrl] = useState<string>(() => frameProtocolUrl(`/overlay/${displayId}`));
  const [loadError, setLoadError] = useState(false);
  const [dragStart, setDragStart] = useState<Point | null>(null);
  const [dragCurrent, setDragCurrent] = useState<Point | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        void invoke("cancel_snip");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const selection: Rect | null =
    dragStart && dragCurrent
      ? normalizeRect(dragStart.x, dragStart.y, dragCurrent.x, dragCurrent.y)
      : null;

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = { x: e.clientX, y: e.clientY };
    setDragStart(p);
    setDragCurrent(p);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStart) return;
    setDragCurrent({ x: e.clientX, y: e.clientY });
  };

  const handlePointerUp = async (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStart) return;
    const rect = normalizeRect(dragStart.x, dragStart.y, e.clientX, e.clientY);
    setDragStart(null);
    setDragCurrent(null);

    if (rect.width < 6 || rect.height < 6) {
      await invoke("cancel_snip");
      return;
    }

    await invoke("commit_region_snip", {
      displayId,
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
    });
  };

  return (
    <div
      className="relative h-screen w-screen select-none overflow-hidden cursor-crosshair bg-black"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
    >
      {!loadError && (
        <img
          src={imageUrl}
          alt=""
          draggable={false}
          onError={() => setLoadError(true)}
          className="pointer-events-none h-full w-full object-fill"
        />
      )}

      {/* Subtle dim layer */}
      <div className="pointer-events-none absolute inset-0 bg-black/25" />

      {/* Hint pill before dragging */}
      {!selection && (
        <div className="pointer-events-none fixed left-1/2 top-6 -translate-x-1/2 rounded-full bg-slate-950/90 px-4 py-1.5 text-xs font-medium text-slate-100 shadow-lg ring-1 ring-white/15">
          {loadError
            ? "Could not load frozen frame — press Esc to cancel"
            : "Drag to snip region · Press Esc to cancel"}
        </div>
      )}

      {/* Selection cutout + dimensions readout */}
      {selection && (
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
            className="pointer-events-none absolute rounded-md bg-slate-950/95 px-2.5 py-1 text-xs font-mono text-slate-100 shadow-lg ring-1 ring-white/15"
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
    </div>
  );
}
