import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";

import type { CaptureMeta } from "../types";

export function useRecentShelf(
  recentCaptures: CaptureMeta[],
  activeCaptureId: string | null,
  active: boolean,
) {
  const [recentScroll, setRecentScroll] = useState({ left: false, right: false });
  const recentScrollerRef = useRef<HTMLDivElement | null>(null);
  const recentDragRef = useRef<{
    pointerId: number;
    startX: number;
    scrollLeft: number;
    moved: boolean;
  } | null>(null);
  const suppressRecentClickRef = useRef(false);

  const syncRecentScroll = useCallback(() => {
    const el = recentScrollerRef.current;
    if (!el) {
      setRecentScroll((prev) => (prev.left || prev.right ? { left: false, right: false } : prev));
      return;
    }
    const max = Math.max(0, el.scrollWidth - el.clientWidth);
    const left = el.scrollLeft > 1;
    const right = el.scrollLeft < max - 1;
    setRecentScroll((prev) =>
      prev.left === left && prev.right === right ? prev : { left, right },
    );
  }, []);

  useEffect(() => {
    syncRecentScroll();
    const frame = requestAnimationFrame(syncRecentScroll);
    const timer = window.setTimeout(syncRecentScroll, 120);
    window.addEventListener("resize", syncRecentScroll);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      window.removeEventListener("resize", syncRecentScroll);
    };
  }, [recentCaptures, syncRecentScroll]);

  useEffect(() => {
    const el = recentScrollerRef.current;
    if (!el) return;
    const activeEl = el.querySelector<HTMLElement>(".recent-mini.is-active");
    if (!activeEl) return;
    const activeRect = activeEl.getBoundingClientRect();
    const rect = el.getBoundingClientRect();
    if (activeRect.left < rect.left || activeRect.right > rect.right) {
      el.scrollBy({ left: activeRect.left - rect.left - 8, behavior: "smooth" });
    }
  }, [activeCaptureId, recentCaptures]);

  useEffect(() => {
    const el = recentScrollerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth) return;
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      if (delta === 0) return;
      e.preventDefault();
      e.stopPropagation();
      el.scrollLeft += delta;
      syncRecentScroll();
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [recentCaptures.length, active, syncRecentScroll]);

  const scrollRecentBy = (direction: -1 | 1) => {
    const el = recentScrollerRef.current;
    if (!el) return;
    el.scrollBy({
      left: direction * Math.max(84, Math.round(el.clientWidth * 0.8)),
      behavior: "smooth",
    });
    window.setTimeout(syncRecentScroll, 260);
  };

  const handleRecentPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const el = recentScrollerRef.current;
    if (!el || el.scrollWidth <= el.clientWidth) return;
    recentDragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      scrollLeft: el.scrollLeft,
      moved: false,
    };
  };

  const handleRecentPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = recentDragRef.current;
    const el = recentScrollerRef.current;
    if (!drag || !el || e.pointerId !== drag.pointerId) return;
    const dx = e.clientX - drag.startX;
    if (!drag.moved) {
      if (Math.abs(dx) < 6) return;
      drag.moved = true;
      el.setPointerCapture(e.pointerId);
    }
    e.preventDefault();
    el.scrollLeft = drag.scrollLeft - dx;
    syncRecentScroll();
  };

  const finishRecentDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = recentDragRef.current;
    const el = recentScrollerRef.current;
    if (!drag || !el || e.pointerId !== drag.pointerId) return;
    if (drag.moved) {
      suppressRecentClickRef.current = true;
      if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
      window.setTimeout(() => {
        suppressRecentClickRef.current = false;
      }, 0);
    }
    recentDragRef.current = null;
  };

  const handleRecentClickCapture = (e: React.MouseEvent<HTMLDivElement>) => {
    if (suppressRecentClickRef.current) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  return {
    recentScrollerRef,
    recentScroll,
    syncRecentScroll,
    scrollRecentBy,
    handleRecentPointerDown,
    handleRecentPointerMove,
    finishRecentDrag,
    handleRecentClickCapture,
  };
}
