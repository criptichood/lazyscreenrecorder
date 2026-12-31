import { ChevronLeft, ChevronRight, X } from "lucide-react";

import { useRecentShelf } from "../../hooks/useRecentShelf";
import type { CaptureMeta } from "../../types";
import { captureUrlForId } from "./constants";

export interface RecentSnipsShelfProps {
  active: boolean;
  recentCaptures: CaptureMeta[];
  activeCaptureId: string | null;
  onSelectCapture: (meta: CaptureMeta) => void;
  onDeleteCapture: (meta: CaptureMeta) => void;
  onContextMenu: (menu: { x: number; y: number; target: CaptureMeta }) => void;
}

export function RecentSnipsShelf({
  active,
  recentCaptures,
  activeCaptureId,
  onSelectCapture,
  onDeleteCapture,
  onContextMenu,
}: RecentSnipsShelfProps) {
  const {
    recentScrollerRef,
    recentScroll,
    syncRecentScroll,
    scrollRecentBy,
    handleRecentPointerDown,
    handleRecentPointerMove,
    finishRecentDrag,
    handleRecentClickCapture,
  } = useRecentShelf(recentCaptures, activeCaptureId, active);

  if (recentCaptures.length === 0) return null;

  return (
    <div
      className="recent-shelf lsr-snip-recent glass-float"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <span className="shelf-label">Recent</span>
      {recentScroll.left && (
        <button
          type="button"
          title="Scroll recent captures left"
          aria-label="Scroll recent captures left"
          className="lsr-recent-nav"
          onClick={() => scrollRecentBy(-1)}
        >
          <ChevronLeft className="h-3.5 w-3.5" />
        </button>
      )}
      <div
        ref={recentScrollerRef}
        className="lsr-recent-scroller"
        onPointerDown={handleRecentPointerDown}
        onPointerMove={handleRecentPointerMove}
        onPointerUp={finishRecentDrag}
        onPointerCancel={finishRecentDrag}
        onScroll={syncRecentScroll}
        onClickCapture={handleRecentClickCapture}
      >
        {recentCaptures.map((item) => {
          const isCurrent = activeCaptureId === item.id;
          return (
            <div
              key={item.id}
              className="lsr-recent-mini-wrap"
              onContextMenu={(e) => {
                e.preventDefault();
                onContextMenu({ x: e.clientX, y: e.clientY, target: item });
              }}
            >
              <button
                type="button"
                title={`${item.label} · ${item.width}×${item.height}`}
                onClick={() => onSelectCapture(item)}
                className={`recent-mini ${isCurrent ? "is-active" : ""}`}
              >
                <img src={captureUrlForId(item.id)} alt="" />
              </button>
              <button
                type="button"
                title="Delete image"
                aria-label={`Delete ${item.label}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onDeleteCapture(item);
                }}
                className="lsr-recent-delete"
              >
                <X className="h-2.5 w-2.5" />
              </button>
            </div>
          );
        })}
      </div>
      {recentScroll.right && (
        <button
          type="button"
          title="Scroll recent captures right"
          aria-label="Scroll recent captures right"
          className="lsr-recent-nav"
          onClick={() => scrollRecentBy(1)}
        >
          <ChevronRight className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}
