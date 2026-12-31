import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  applyCropRect,
  clampRectToBounds,
  hitTestAnnotation,
  hitTestCropHandle,
  hitTestHandle,
  isPointInRect,
  moveAnnotationBy,
  moveCropRect,
  nextStepBadgeNumber,
  normalizeRect,
  pushAnnotation,
  resizeAnnotationHandle,
  resizeCropHandle,
  updateAnnotation,
  type CropHandleId,
  type ResizeHandleId,
} from "../annotationReducer";
import {
  AUTO_SELECT_AFTER_DRAW,
  BRUSH_CURSOR,
  PENCIL_CURSOR,
  handleCursor,
} from "../components/snip/constants";
import {
  computeStageLayout,
  drawStageViewport,
  type StageImageLayout,
} from "../renderExport";
import type {
  Annotation,
  AnnotationHistoryState,
  Point,
  Rect,
  ToolId,
} from "../types";

export interface UseSnipCanvasParams {
  active: boolean;
  sourceImage: HTMLImageElement | null;
  history: AnnotationHistoryState;
  historyRef: React.MutableRefObject<AnnotationHistoryState>;
  setHistory: React.Dispatch<React.SetStateAction<AnnotationHistoryState>>;
  activeTool: ToolId;
  setActiveTool: React.Dispatch<React.SetStateAction<ToolId>>;
  activeColor: string;
  strokeWidth: number;
  setToolOptionsOpen: React.Dispatch<React.SetStateAction<boolean>>;
  showToast: (msg: string) => void;
}

export function useSnipCanvas({
  active,
  sourceImage,
  history,
  historyRef,
  setHistory,
  activeTool,
  setActiveTool,
  activeColor,
  strokeWidth,
  setToolOptionsOpen,
  showToast,
}: UseSnipCanvasParams) {
  const [zoom, setZoom] = useState<number>(1);
  const [pan, setPan] = useState<Point>({ x: 0, y: 0 });
  const [spacePressed, setSpacePressed] = useState(false);
  const [isPanning, setIsPanning] = useState(false);
  const [hoverCursor, setHoverCursor] = useState<string>("grab");
  const [draftAnnotation, setDraftAnnotation] = useState<Annotation | null>(null);
  const [liveEdit, setLiveEdit] = useState<Annotation | null>(null);
  const [draftCrop, setDraftCrop] = useState<Rect | null>(null);
  const [textInput, setTextInput] = useState<{ at: Point; value: string } | null>(null);
  const [stageSize, setStageSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 });

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const stageLayoutRef = useRef<StageImageLayout | null>(null);
  const textInputRef = useRef<HTMLInputElement | null>(null);
  const zoomRef = useRef<number>(zoom);
  const panRef = useRef<Point>(pan);
  const pendingFitIdRef = useRef<string | null>(null);
  const dragOriginRef = useRef<Point | null>(null);
  const cropInteractRef = useRef<
    | { mode: "draw"; start: Point }
    | { mode: "move"; start: Point; original: Rect }
    | { mode: "resize"; handle: CropHandleId; original: Rect }
    | null
  >(null);
  const panOriginRef = useRef<{ client: Point; startPan: Point } | null>(null);
  const interactRef = useRef<
    | { mode: "move"; id: string; startPoint: Point; original: Annotation }
    | { mode: "resize"; id: string; handle: ResizeHandleId; original: Annotation }
    | null
  >(null);

  zoomRef.current = zoom;
  panRef.current = pan;

  const fitToStage = useCallback((imgW: number, imgH: number) => {
    const stage = stageRef.current;
    if (!stage || imgW <= 0 || imgH <= 0) return;
    const availW = Math.max(200, stage.clientWidth - 128);
    const availH = Math.max(200, stage.clientHeight - 176);
    const ratio = Math.min(1, availW / imgW, availH / imgH);
    setZoom(Math.max(0.15, Math.round(ratio * 100) / 100));
    setPan({ x: 0, y: 0 });
  }, []);

  const resetTransientState = useCallback(() => {
    setLiveEdit(null);
    setDraftAnnotation(null);
    setDraftCrop(null);
    setTextInput(null);
    cropInteractRef.current = null;
  }, []);

  const scheduleFitForImage = useCallback(
    (captureId: string, imgW: number, imgH: number) => {
      if (stageRef.current) {
        pendingFitIdRef.current = null;
        fitToStage(imgW, imgH);
      } else {
        pendingFitIdRef.current = captureId;
      }
    },
    [fitToStage],
  );

  const commitCrop = useCallback(() => {
    const rect = draftCrop ?? historyRef.current.present.cropRect;
    if (!rect) return;
    if (rect.width < 10 || rect.height < 10) {
      showToast("Crop area is too small");
      return;
    }
    setHistory((h) => applyCropRect(h, rect));
    setDraftCrop(null);
    cropInteractRef.current = null;
    setActiveTool("select");
    showToast(`Crop applied · ${Math.round(rect.width)} × ${Math.round(rect.height)} px`);
  }, [draftCrop, historyRef, setActiveTool, setHistory, showToast]);

  const cancelCrop = useCallback(() => {
    setDraftCrop(null);
    cropInteractRef.current = null;
    setActiveTool("select");
  }, [setActiveTool]);

  const clearDraftCrop = useCallback(() => {
    setDraftCrop(null);
    cropInteractRef.current = null;
  }, []);

  const textEditing = textInput !== null;
  useEffect(() => {
    if (!textEditing) return;
    const frame = requestAnimationFrame(() => {
      textInputRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [textEditing]);

  useEffect(() => {
    if (!active || !sourceImage || !stageRef.current) return;
    if (!pendingFitIdRef.current) return;
    pendingFitIdRef.current = null;
    fitToStage(sourceImage.naturalWidth, sourceImage.naturalHeight);
  }, [active, sourceImage, fitToStage]);

  // Track stage viewport dimensions so the HiDPI canvas always matches native screen pixels
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const sync = () => {
      const w = stage.clientWidth;
      const h = stage.clientHeight;
      setStageSize((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(stage);
    window.addEventListener("resize", sync);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", sync);
    };
  }, [active]);

  // Redraw viewport-resolution HiDPI stage canvas whenever image, zoom, pan, or annotations change
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !sourceImage || stageSize.width <= 0 || stageSize.height <= 0) return;

    const dpr = window.devicePixelRatio || 1;
    const targetW = Math.max(1, Math.round(stageSize.width * dpr));
    const targetH = Math.max(1, Math.round(stageSize.height * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext("2d", { colorSpace: "srgb" });
    if (!ctx) return;

    const baseList = history.present.annotations.map((a) =>
      liveEdit && a.id === liveEdit.id ? liveEdit : a,
    );
    const list = draftAnnotation ? [...baseList, draftAnnotation] : baseList;
    const activeCrop = draftCrop ?? history.present.cropRect;

    stageLayoutRef.current = drawStageViewport(ctx, {
      stageW: stageSize.width,
      stageH: stageSize.height,
      dpr,
      sourceImage,
      zoom,
      pan,
      annotations: list,
      selectedId: history.selectedId,
      activeCrop,
      showCropHandles: activeTool === "crop" || draftCrop !== null,
    });
  }, [active, sourceImage, stageSize, zoom, pan, history, liveEdit, draftAnnotation, draftCrop, activeTool]);

  // Native non-passive wheel listener for cursor-anchored smooth zoom (pins exact point under cursor)
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const onWheel = (e: WheelEvent) => {
      if (!sourceImage) return;
      e.preventDefault();
      const prevZoom = zoomRef.current;
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      let nextZoom = Math.round(Math.max(0.15, Math.min(6, prevZoom * factor)) * 100) / 100;
      // Gently snap onto exact 100% when crossing 1.0
      if ((prevZoom < 1 && nextZoom > 1) || (prevZoom > 1 && nextZoom < 1)) {
        nextZoom = 1;
      }
      if (nextZoom === prevZoom) return;
      setToolOptionsOpen(false);

      const rect = stage.getBoundingClientRect();
      const centerX = rect.left + rect.width / 2;
      const centerY = rect.top + rect.height / 2;
      const mx = e.clientX - centerX;
      const my = e.clientY - centerY;
      const ratio = nextZoom / prevZoom;
      const prevPan = panRef.current;

      setZoom(nextZoom);
      setPan({
        x: Math.round(mx - (mx - prevPan.x) * ratio),
        y: Math.round(my - (my - prevPan.y) * ratio),
      });
    };
    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => stage.removeEventListener("wheel", onWheel);
  }, [sourceImage, active, setToolOptionsOpen]);

  const toCanvasPoint = (e: React.PointerEvent<HTMLCanvasElement>): Point => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const layout =
      stageLayoutRef.current ??
      computeStageLayout(
        rect.width,
        rect.height,
        sourceImage?.naturalWidth ?? 1,
        sourceImage?.naturalHeight ?? 1,
        zoom,
        pan,
        window.devicePixelRatio || 1,
      );
    return {
      x: Math.round((sx - layout.originX) / zoom),
      y: Math.round((sy - layout.originY) / zoom),
    };
  };

  const beginPan = (e: React.PointerEvent<HTMLElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    panOriginRef.current = {
      client: { x: e.clientX, y: e.clientY },
      startPan: pan,
    };
    setIsPanning(true);
  };

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!sourceImage) return;
    setToolOptionsOpen(false);
    // Middle mouse button, Spacebar+drag, or Select tool on empty stage background pans
    if (e.button === 1 || spacePressed || (activeTool === "select" && e.target === stageRef.current)) {
      e.preventDefault();
      beginPan(e);
    }
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!panOriginRef.current) return;
    const dx = e.clientX - panOriginRef.current.client.x;
    const dy = e.clientY - panOriginRef.current.client.y;
    setPan({
      x: Math.round(panOriginRef.current.startPan.x + dx),
      y: Math.round(panOriginRef.current.startPan.y + dy),
    });
  };

  const handleStagePointerUp = () => {
    if (panOriginRef.current) {
      panOriginRef.current = null;
      setIsPanning(false);
    }
  };

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!sourceImage) return;
    setToolOptionsOpen(false);

    // Middle click or Spacebar+click always pans the canvas
    if (e.button === 1 || spacePressed) {
      e.preventDefault();
      beginPan(e);
      return;
    }

    if (e.button !== 0) return;
    const p = toCanvasPoint(e);
    const hitRadius = Math.max(12, Math.round(14 / zoom));

    if (activeTool === "select") {
      // 1. Check resize handles on currently selected annotation first
      if (history.selectedId) {
        const selected = history.present.annotations.find((a) => a.id === history.selectedId);
        if (selected) {
          const handle = hitTestHandle(selected, p.x, p.y, hitRadius);
          if (handle) {
            e.currentTarget.setPointerCapture(e.pointerId);
            interactRef.current = { mode: "resize", id: selected.id, handle, original: selected };
            setLiveEdit(selected);
            return;
          }
        }
      }

      // 2. Check if clicking any annotation to select & drag-move
      const hit = [...history.present.annotations]
        .reverse()
        .find((a) => hitTestAnnotation(a, p.x, p.y, hitRadius));

      if (hit) {
        setHistory((h) => ({ ...h, selectedId: hit.id }));
        e.currentTarget.setPointerCapture(e.pointerId);
        interactRef.current = { mode: "move", id: hit.id, startPoint: p, original: hit };
        setLiveEdit(hit);
        return;
      }

      // 3. Clicked empty canvas in Select mode -> deselect and pan smoothly!
      setHistory((h) => ({ ...h, selectedId: null }));
      beginPan(e);
      return;
    }

    if (activeTool === "step_badge") {
      const step = nextStepBadgeNumber(history.present.annotations);
      setHistory((h) =>
        pushAnnotation(h, {
          id: crypto.randomUUID(),
          kind: "step_badge",
          color: activeColor,
          strokeWidth,
          at: p,
          step,
          radius: Math.max(16, strokeWidth * 4),
        }),
      );
      return;
    }

    if (activeTool === "text") {
      e.preventDefault();
      e.stopPropagation();
      setTextInput({ at: p, value: "" });
      return;
    }

    if (activeTool === "crop") {
      e.preventDefault();
      const imgW = sourceImage.naturalWidth;
      const imgH = sourceImage.naturalHeight;
      const editable = draftCrop ?? history.present.cropRect;
      const handleRadius = Math.max(12, Math.round(18 / zoom));
      if (editable) {
        const handle = hitTestCropHandle(editable, p.x, p.y, handleRadius);
        if (handle) {
          e.currentTarget.setPointerCapture(e.pointerId);
          cropInteractRef.current = { mode: "resize", handle, original: editable };
          setDraftCrop(editable);
          return;
        }
        if (isPointInRect(editable, p.x, p.y)) {
          e.currentTarget.setPointerCapture(e.pointerId);
          cropInteractRef.current = { mode: "move", start: p, original: editable };
          setDraftCrop(editable);
          return;
        }
      }
      e.currentTarget.setPointerCapture(e.pointerId);
      const start = { x: Math.max(0, Math.min(imgW, p.x)), y: Math.max(0, Math.min(imgH, p.y)) };
      cropInteractRef.current = { mode: "draw", start };
      setDraftCrop(clampRectToBounds({ x: start.x, y: start.y, width: 1, height: 1 }, imgW, imgH));
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    dragOriginRef.current = p;

    if (activeTool === "pen" || activeTool === "highlighter") {
      setDraftAnnotation({
        id: crypto.randomUUID(),
        kind: activeTool,
        color: activeColor,
        strokeWidth,
        points: [p],
      });
    }
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!sourceImage) return;

    if (panOriginRef.current) {
      const dx = e.clientX - panOriginRef.current.client.x;
      const dy = e.clientY - panOriginRef.current.client.y;
      setPan({
        x: Math.round(panOriginRef.current.startPan.x + dx),
        y: Math.round(panOriginRef.current.startPan.y + dy),
      });
      return;
    }

    const p = toCanvasPoint(e);

    if (interactRef.current) {
      if (interactRef.current.mode === "move") {
        const dx = p.x - interactRef.current.startPoint.x;
        const dy = p.y - interactRef.current.startPoint.y;
        setLiveEdit(moveAnnotationBy(interactRef.current.original, dx, dy));
      } else {
        setLiveEdit(resizeAnnotationHandle(interactRef.current.original, interactRef.current.handle, p));
      }
      return;
    }

    if (cropInteractRef.current) {
      const crop = cropInteractRef.current;
      const imgW = sourceImage.naturalWidth;
      const imgH = sourceImage.naturalHeight;
      const clamped = { x: Math.max(0, Math.min(imgW, p.x)), y: Math.max(0, Math.min(imgH, p.y)) };
      if (crop.mode === "draw") {
        setDraftCrop(clampRectToBounds(normalizeRect(crop.start.x, crop.start.y, clamped.x, clamped.y), imgW, imgH));
      } else if (crop.mode === "move") {
        setDraftCrop(
          moveCropRect(crop.original, clamped.x - crop.start.x, clamped.y - crop.start.y, imgW, imgH),
        );
      } else {
        setDraftCrop(resizeCropHandle(crop.original, crop.handle, clamped, imgW, imgH));
      }
      return;
    }

    const origin = dragOriginRef.current;
    if (origin) {
      if (activeTool === "pen" || activeTool === "highlighter") {
        setDraftAnnotation((prev) =>
          prev && (prev.kind === "pen" || prev.kind === "highlighter")
            ? { ...prev, points: [...prev.points, p] }
            : prev,
        );
        return;
      }

      const id = draftAnnotation?.id ?? crypto.randomUUID();
      const rect = normalizeRect(origin.x, origin.y, p.x, p.y);

      switch (activeTool) {
        case "arrow":
          setDraftAnnotation({ id, kind: "arrow", color: activeColor, strokeWidth, from: origin, to: p });
          break;
        case "rect":
          setDraftAnnotation({ id, kind: "rect", color: activeColor, strokeWidth, rect });
          break;
        case "ellipse":
          setDraftAnnotation({ id, kind: "ellipse", color: activeColor, strokeWidth, rect });
          break;
        case "redact":
          setDraftAnnotation({ id, kind: "redact", color: "#0f172a", strokeWidth, rect });
          break;
        case "pixelate":
          setDraftAnnotation({ id, kind: "pixelate", color: activeColor, strokeWidth, rect, blockSize: 16 });
          break;
        case "blur":
          setDraftAnnotation({ id, kind: "blur", color: activeColor, strokeWidth, rect, radius: 14 });
          break;
      }
      return;
    }

    // Hover cursor feedback in Select mode
    if (spacePressed) {
      setHoverCursor("grab");
      return;
    }
    if (activeTool === "select") {
      const hitRadius = Math.max(12, Math.round(14 / zoom));
      if (history.selectedId) {
        const selected = history.present.annotations.find((a) => a.id === history.selectedId);
        if (selected) {
          const handle = hitTestHandle(selected, p.x, p.y, hitRadius);
          if (handle) {
            setHoverCursor(handleCursor(handle));
            return;
          }
        }
      }
      const hit = [...history.present.annotations]
        .reverse()
        .find((a) => hitTestAnnotation(a, p.x, p.y, hitRadius));
      setHoverCursor(hit ? "move" : "grab");
    } else {
      setHoverCursor("crosshair");
    }
  };

  const handleCanvasPointerUp = () => {
    if (panOriginRef.current) {
      panOriginRef.current = null;
      setIsPanning(false);
      return;
    }
    if (interactRef.current && liveEdit) {
      const id = interactRef.current.id;
      const committed = liveEdit;
      interactRef.current = null;
      setLiveEdit(null);
      setHistory((h) => updateAnnotation(h, id, () => committed));
      return;
    }
    interactRef.current = null;
    setLiveEdit(null);

    if (cropInteractRef.current) {
      cropInteractRef.current = null;
      dragOriginRef.current = null;
      return;
    }

    if (draftAnnotation) {
      const placedTool = activeTool;
      // Commit with selectedId cleared so changing color/stroke next starts a fresh object
      // instead of recoloring the shape that was just drawn.
      setHistory((h) => ({ ...pushAnnotation(h, draftAnnotation), selectedId: null }));
      setDraftAnnotation(null);
      if (AUTO_SELECT_AFTER_DRAW.has(placedTool)) {
        setActiveTool("select");
      }
    }
    dragOriginRef.current = null;
  };

  const commitTextInput = () => {
    if (textInput && textInput.value.trim()) {
      setHistory((h) => ({
        ...pushAnnotation(h, {
          id: crypto.randomUUID(),
          kind: "text",
          color: activeColor,
          strokeWidth,
          at: textInput.at,
          text: textInput.value.trim(),
          fontSize: Math.max(18, strokeWidth * 5),
        }),
        selectedId: null,
      }));
      setActiveTool("select");
    }
    setTextInput(null);
  };

  const effectiveCursor = isPanning
    ? "grabbing"
    : spacePressed
      ? "grab"
      : activeTool === "pen"
        ? PENCIL_CURSOR
        : activeTool === "highlighter"
          ? BRUSH_CURSOR
          : activeTool === "text"
            ? "text"
            : activeTool === "select"
              ? hoverCursor
              : "crosshair";

  return {
    canvasRef,
    stageRef,
    textInputRef,
    stageSize,
    zoom,
    setZoom,
    pan,
    setPan,
    spacePressed,
    setSpacePressed,
    isPanning,
    setHoverCursor,
    draftCrop,
    textInput,
    setTextInput,
    effectiveCursor,
    fitToStage,
    resetTransientState,
    scheduleFitForImage,
    commitCrop,
    cancelCrop,
    clearDraftCrop,
    commitTextInput,
    handleStagePointerDown,
    handleStagePointerMove,
    handleStagePointerUp,
    handleCanvasPointerDown,
    handleCanvasPointerMove,
    handleCanvasPointerUp,
  };
}
