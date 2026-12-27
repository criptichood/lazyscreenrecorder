import type { Annotation, AnnotationDoc, AnnotationHistoryState, Point, Rect } from "./types.ts";

export type ResizeHandleId = "nw" | "ne" | "sw" | "se" | "from" | "to";
export type CropHandleId = "nw" | "ne" | "sw" | "se";

export interface HandlePoint {
  id: ResizeHandleId;
  x: number;
  y: number;
}

export function isPointInRect(rect: Rect, x: number, y: number, pad = 0): boolean {
  return (
    x >= rect.x - pad &&
    x <= rect.x + rect.width + pad &&
    y >= rect.y - pad &&
    y <= rect.y + rect.height + pad
  );
}

export function hitTestCropHandle(
  rect: Rect,
  x: number,
  y: number,
  hitRadius = 14,
): CropHandleId | null {
  const corners: { id: CropHandleId; cx: number; cy: number }[] = [
    { id: "nw", cx: rect.x, cy: rect.y },
    { id: "ne", cx: rect.x + rect.width, cy: rect.y },
    { id: "sw", cx: rect.x, cy: rect.y + rect.height },
    { id: "se", cx: rect.x + rect.width, cy: rect.y + rect.height },
  ];
  for (const corner of corners) {
    if (Math.hypot(x - corner.cx, y - corner.cy) <= hitRadius) {
      return corner.id;
    }
  }
  return null;
}

export function resizeCropHandle(
  rect: Rect,
  handle: CropHandleId,
  target: Point,
  boundsW: number,
  boundsH: number,
): Rect {
  let x1 = rect.x;
  let y1 = rect.y;
  let x2 = rect.x + rect.width;
  let y2 = rect.y + rect.height;
  if (handle === "nw") {
    x1 = target.x;
    y1 = target.y;
  } else if (handle === "ne") {
    x2 = target.x;
    y1 = target.y;
  } else if (handle === "sw") {
    x1 = target.x;
    y2 = target.y;
  } else if (handle === "se") {
    x2 = target.x;
    y2 = target.y;
  }
  return clampRectToBounds(normalizeRect(x1, y1, x2, y2), boundsW, boundsH);
}

export function moveCropRect(rect: Rect, dx: number, dy: number, boundsW: number, boundsH: number): Rect {
  const x = Math.max(0, Math.min(Math.max(0, boundsW - rect.width), rect.x + dx));
  const y = Math.max(0, Math.min(Math.max(0, boundsH - rect.height), rect.y + dy));
  return { ...rect, x: Math.round(x), y: Math.round(y) };
}

export function clampRectToBounds(rect: Rect, boundsW: number, boundsH: number): Rect {
  const x = Math.max(0, Math.min(boundsW - 1, rect.x));
  const y = Math.max(0, Math.min(boundsH - 1, rect.y));
  const width = Math.max(1, Math.min(boundsW - x, rect.width));
  const height = Math.max(1, Math.min(boundsH - y, rect.height));
  return { x, y, width, height };
}

export function createInitialHistory(): AnnotationHistoryState {
  return {
    past: [],
    present: {
      schemaVersion: 1,
      annotations: [],
      cropRect: null,
    },
    future: [],
    selectedId: null,
  };
}

function commitDoc(
  state: AnnotationHistoryState,
  nextPresent: AnnotationDoc,
  selectedId: string | null = state.selectedId,
): AnnotationHistoryState {
  return {
    past: [...state.past.slice(-49), state.present],
    present: nextPresent,
    future: [],
    selectedId,
  };
}

export function pushAnnotation(
  state: AnnotationHistoryState,
  annotation: Annotation,
): AnnotationHistoryState {
  return commitDoc(
    state,
    {
      ...state.present,
      annotations: [...state.present.annotations, annotation],
    },
    annotation.id,
  );
}

export function updateAnnotation(
  state: AnnotationHistoryState,
  id: string,
  updater: (ann: Annotation) => Annotation,
): AnnotationHistoryState {
  const next = state.present.annotations.map((ann) => (ann.id === id ? updater(ann) : ann));
  return commitDoc(state, { ...state.present, annotations: next }, id);
}

export function deleteSelectedAnnotation(state: AnnotationHistoryState): AnnotationHistoryState {
  if (!state.selectedId) return state;
  const next = state.present.annotations.filter((a) => a.id !== state.selectedId);
  if (next.length === state.present.annotations.length) return state;
  return commitDoc(state, { ...state.present, annotations: next }, null);
}

export function applyCropRect(
  state: AnnotationHistoryState,
  cropRect: Rect | null,
): AnnotationHistoryState {
  return commitDoc(state, { ...state.present, cropRect }, null);
}

export function clearAllAnnotations(state: AnnotationHistoryState): AnnotationHistoryState {
  if (state.present.annotations.length === 0 && !state.present.cropRect) return state;
  return commitDoc(state, { schemaVersion: 1, annotations: [], cropRect: null }, null);
}

export function undoHistory(state: AnnotationHistoryState): AnnotationHistoryState {
  if (state.past.length === 0) return state;
  const previous = state.past[state.past.length - 1];
  return {
    past: state.past.slice(0, -1),
    present: previous,
    future: [state.present, ...state.future],
    selectedId: null,
  };
}

export function redoHistory(state: AnnotationHistoryState): AnnotationHistoryState {
  if (state.future.length === 0) return state;
  const [next, ...rest] = state.future;
  return {
    past: [...state.past, state.present],
    present: next,
    future: rest,
    selectedId: null,
  };
}

export function nextStepBadgeNumber(annotations: Annotation[]): number {
  let maxStep = 0;
  for (const a of annotations) {
    if (a.kind === "step_badge" && a.step > maxStep) {
      maxStep = a.step;
    }
  }
  return maxStep + 1;
}

export function normalizeRect(x1: number, y1: number, x2: number, y2: number): Rect {
  const x = Math.min(x1, x2);
  const y = Math.min(y1, y2);
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.max(1, Math.round(Math.abs(x2 - x1))),
    height: Math.max(1, Math.round(Math.abs(y2 - y1))),
  };
}

export function moveAnnotationBy(ann: Annotation, dx: number, dy: number): Annotation {
  switch (ann.kind) {
    case "arrow":
      return {
        ...ann,
        from: { x: ann.from.x + dx, y: ann.from.y + dy },
        to: { x: ann.to.x + dx, y: ann.to.y + dy },
      };
    case "rect":
    case "ellipse":
    case "redact":
    case "pixelate":
    case "blur":
      return {
        ...ann,
        rect: { ...ann.rect, x: ann.rect.x + dx, y: ann.rect.y + dy },
      };
    case "pen":
    case "highlighter":
      return {
        ...ann,
        points: ann.points.map((p) => ({ x: p.x + dx, y: p.y + dy })),
      };
    case "text":
    case "step_badge":
      return {
        ...ann,
        at: { x: ann.at.x + dx, y: ann.at.y + dy },
      };
  }
}

export function getAnnotationHandles(ann: Annotation): HandlePoint[] {
  if (ann.kind === "arrow") {
    return [
      { id: "from", x: ann.from.x, y: ann.from.y },
      { id: "to", x: ann.to.x, y: ann.to.y },
    ];
  }
  if ("rect" in ann) {
    const { x, y, width, height } = ann.rect;
    return [
      { id: "nw", x, y },
      { id: "ne", x: x + width, y },
      { id: "sw", x, y: y + height },
      { id: "se", x: x + width, y: y + height },
    ];
  }
  return [];
}

export function hitTestHandle(
  ann: Annotation,
  x: number,
  y: number,
  hitRadius = 14,
): ResizeHandleId | null {
  for (const h of getAnnotationHandles(ann)) {
    if (Math.hypot(x - h.x, y - h.y) <= hitRadius) {
      return h.id;
    }
  }
  return null;
}

export function resizeAnnotationHandle(
  ann: Annotation,
  handle: ResizeHandleId,
  target: Point,
): Annotation {
  if (ann.kind === "arrow") {
    if (handle === "from") return { ...ann, from: target };
    if (handle === "to") return { ...ann, to: target };
    return ann;
  }
  if ("rect" in ann) {
    const r = ann.rect;
    let x1 = r.x;
    let y1 = r.y;
    let x2 = r.x + r.width;
    let y2 = r.y + r.height;

    if (handle === "nw") {
      x1 = target.x;
      y1 = target.y;
    } else if (handle === "ne") {
      x2 = target.x;
      y1 = target.y;
    } else if (handle === "sw") {
      x1 = target.x;
      y2 = target.y;
    } else if (handle === "se") {
      x2 = target.x;
      y2 = target.y;
    }
    return {
      ...ann,
      rect: normalizeRect(x1, y1, x2, y2),
    };
  }
  return ann;
}

function pointToSegmentDistance(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

export function hitTestAnnotation(ann: Annotation, x: number, y: number, pad = 12): boolean {
  switch (ann.kind) {
    case "rect":
    case "ellipse":
    case "redact":
    case "pixelate":
    case "blur": {
      const r = ann.rect;
      return x >= r.x - pad && x <= r.x + r.width + pad && y >= r.y - pad && y <= r.y + r.height + pad;
    }
    case "arrow": {
      return pointToSegmentDistance(x, y, ann.from.x, ann.from.y, ann.to.x, ann.to.y) <= Math.max(pad, ann.strokeWidth * 2);
    }
    case "step_badge": {
      return Math.hypot(x - ann.at.x, y - ann.at.y) <= ann.radius + pad;
    }
    case "text": {
      const estW = Math.max(40, ann.text.length * ann.fontSize * 0.6);
      const estH = ann.fontSize * 1.4;
      return x >= ann.at.x - pad && x <= ann.at.x + estW + pad && y >= ann.at.y - estH && y <= ann.at.y + pad;
    }
    case "pen":
    case "highlighter":
      return ann.points.some((p) => Math.hypot(p.x - x, p.y - y) <= Math.max(pad, ann.strokeWidth * 2));
  }
}
