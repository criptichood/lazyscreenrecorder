import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { lsrframeUrl, modShortcutLabel, subscribeTauriEvent } from "../platform";
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  Circle,
  Copy,
  Crop,
  Download,
  Droplets,
  FolderOpen,
  Grid2x2,
  Highlighter,
  Hash,
  Home,
  Library,
  Monitor,
  MousePointer2,
  Pencil,
  Redo2,
  RefreshCw,
  Save,
  Scissors,
  Settings,
  ShieldAlert,
  Square,
  Trash2,
  Type,
  Undo2,
  Video,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";

import {
  applyCropRect,
  clampRectToBounds,
  clearAllAnnotations,
  createInitialHistory,
  deleteSelectedAnnotation,
  hitTestAnnotation,
  hitTestCropHandle,
  hitTestHandle,
  isPointInRect,
  moveAnnotationBy,
  moveCropRect,
  nextStepBadgeNumber,
  normalizeRect,
  pushAnnotation,
  redoHistory,
  resizeAnnotationHandle,
  resizeCropHandle,
  undoHistory,
  updateAnnotation,
  type CropHandleId,
  type ResizeHandleId,
} from "../annotationReducer";
import {
  computeStageLayout,
  drawStageViewport,
  exportFlattenedImageBytes,
  exportFlattenedPngBytes,
  type StageImageLayout,
} from "../renderExport";
import type {
  Annotation,
  AnnotationHistoryState,
  AppSettings,
  BootstrapState,
  CaptureLibraryState,
  CaptureMeta,
  CompletedRecording,
  ImageExportFormat,
  Point,
  Rect,
  ToolId,
} from "../types";
import { ErrorBoundary } from "./ErrorBoundary";
import { HomeWorkspace } from "./HomeWorkspace";
import { LibraryWorkspace, type LibraryTarget } from "./LibraryWorkspace";
import { McpApprovalDialog } from "./McpApprovalDialog";
import { RecorderPanel } from "./RecorderPanel";
import { SettingsDialog, type SettingsTab } from "./SettingsDialog";

type WorkspaceView = "home" | "snip" | "record" | "library";

const VIEW_META: Record<WorkspaceView, { label: string; subtitle: string }> = {
  home: { label: "Home", subtitle: "Overview and quick actions" },
  snip: { label: "Snip", subtitle: "Capture, annotate, and save an image" },
  record: { label: "Record", subtitle: "Screen, framing, and audio setup" },
  library: { label: "Library", subtitle: "Review, save, and export recordings" },
};

const NAV_ITEMS: Array<{
  id: WorkspaceView;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: "home", label: "Home", icon: Home },
  { id: "snip", label: "Snip", icon: Scissors },
  { id: "record", label: "Record", icon: Video },
  { id: "library", label: "Library", icon: Library },
];

const COLOR_SWATCHES = [
  "#e11d48", // rose
  "#f59e0b", // amber
  "#10b981", // emerald
  "#3b82f6", // blue
  "#a855f7", // purple
  "#ffffff", // white
  "#0f172a", // slate-900 (ideal for solid redaction)
];

const TOOLS: { id: ToolId; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: "select", label: "Select / Move / Pan (V)", icon: MousePointer2 },
  { id: "arrow", label: "Arrow", icon: ArrowUpRight },
  { id: "rect", label: "Rectangle", icon: Square },
  { id: "ellipse", label: "Ellipse", icon: Circle },
  { id: "pen", label: "Freehand Pen", icon: Pencil },
  { id: "highlighter", label: "Highlighter", icon: Highlighter },
  { id: "text", label: "Text Callout", icon: Type },
  { id: "step_badge", label: "Step Badge (1, 2, 3)", icon: Hash },
  { id: "redact", label: "Redact (Solid - Default for Secrets)", icon: ShieldAlert },
  { id: "pixelate", label: "Pixelate", icon: Grid2x2 },
  { id: "blur", label: "Blur", icon: Droplets },
  { id: "crop", label: "Crop", icon: Crop },
];

const COLORABLE_TOOLS = new Set<ToolId>([
  "arrow",
  "rect",
  "ellipse",
  "pen",
  "highlighter",
  "text",
  "step_badge",
  "redact",
]);

const STROKABLE_TOOLS = new Set<ToolId>([
  "arrow",
  "rect",
  "ellipse",
  "pen",
  "highlighter",
  "text",
  "step_badge",
]);

const AUTO_SELECT_AFTER_DRAW = new Set<ToolId>([
  "arrow",
  "rect",
  "ellipse",
  "redact",
  "pixelate",
  "blur",
  "text",
]);

function formatInvokeError(err: unknown, fallback: string): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  return fallback;
}

function handleCursor(handle: ResizeHandleId): string {
  if (handle === "nw" || handle === "se") return "nwse-resize";
  if (handle === "ne" || handle === "sw") return "nesw-resize";
  return "grab";
}

function captureUrlForId(id: string): string {
  return lsrframeUrl(`/capture/${id}`);
}

function exportFormatFromPath(path: string): ImageExportFormat {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "jpg" || ext === "jpeg") return "jpg";
  if (ext === "webp") return "webp";
  return "png";
}

function fileNameFromPath(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

export function AnnotationStudio() {
  const [activeView, setActiveView] = useState<WorkspaceView>("home");
  const [libraryTarget, setLibraryTarget] = useState<LibraryTarget | null>(null);
  const [recordOptionsRequest, setRecordOptionsRequest] = useState(0);
  const [bootstrap, setBootstrap] = useState<BootstrapState | null>(null);
  const [captureMeta, setCaptureMeta] = useState<CaptureMeta | null>(null);
  const [recentCaptures, setRecentCaptures] = useState<CaptureMeta[]>([]);
  const [isDragOver, setIsDragOver] = useState(false);
  const [sourceImage, setSourceImage] = useState<HTMLImageElement | null>(null);
  const [history, setHistory] = useState<AnnotationHistoryState>(createInitialHistory);
  const [activeTool, setActiveTool] = useState<ToolId>("arrow");
  const [activeColor, setActiveColor] = useState<string>("#e11d48");
  const [strokeWidth, setStrokeWidth] = useState<number>(4);
  const [zoom, setZoom] = useState<number>(1);
  const [pan, setPan] = useState<Point>({ x: 0, y: 0 });
  const [spacePressed, setSpacePressed] = useState(false);
  const [isPanning, setIsPanning] = useState(false);
  const [hoverCursor, setHoverCursor] = useState<string>("crosshair");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("general");
  const [toast, setToast] = useState<string | null>(null);
  const [savePrompt, setSavePrompt] = useState<{ path: string } | null>(null);
  const [savingImage, setSavingImage] = useState(false);
  const [quickRecordRequest, setQuickRecordRequest] = useState(0);
  const [draftAnnotation, setDraftAnnotation] = useState<Annotation | null>(null);
  const [liveEdit, setLiveEdit] = useState<Annotation | null>(null);
  const [draftCrop, setDraftCrop] = useState<Rect | null>(null);
  const [textInput, setTextInput] = useState<{ at: Point; value: string } | null>(null);
  const [stageSize, setStageSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 });
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    target: CaptureMeta;
  } | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const stageLayoutRef = useRef<StageImageLayout | null>(null);
  const textInputRef = useRef<HTMLInputElement | null>(null);
  const historiesByIdRef = useRef<Map<string, AnnotationHistoryState>>(new Map());
  const sourcePathsByIdRef = useRef<Map<string, string>>(new Map());
  const historyRef = useRef<AnnotationHistoryState>(history);
  const zoomRef = useRef<number>(zoom);
  const panRef = useRef<Point>(pan);
  const dropHandlerRef = useRef<(paths: string[]) => void>(() => {});
  const pendingFitIdRef = useRef<string | null>(null);
  const dragOriginRef = useRef<Point | null>(null);
  const cropInteractRef = useRef<
    | { mode: "draw"; start: Point }
    | { mode: "move"; start: Point; original: Rect }
    | { mode: "resize"; handle: CropHandleId; original: Rect }
    | null
  >(null);

  historyRef.current = history;
  zoomRef.current = zoom;
  panRef.current = pan;
  const panOriginRef = useRef<{ client: Point; startPan: Point } | null>(null);
  const interactRef = useRef<
    | { mode: "move"; id: string; startPoint: Point; original: Annotation }
    | { mode: "resize"; id: string; handle: ResizeHandleId; original: Annotation }
    | null
  >(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3000);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const openLibraryItem = useCallback((path: string) => {
    setLibraryTarget((prev) => ({ path, nonce: (prev?.nonce ?? 0) + 1 }));
    setActiveView("library");
  }, []);

  const handleRecordingCompleted = useCallback((completed: CompletedRecording) => {
    setLibraryTarget((prev) => ({
      path: completed.video_path,
      completed,
      nonce: (prev?.nonce ?? 0) + 1,
    }));
    setActiveView("library");
  }, []);

  const openNewRecording = useCallback(() => {
    setActiveView("record");
    setRecordOptionsRequest((n) => n + 1);
  }, []);

  const fitToStage = useCallback((imgW: number, imgH: number) => {
    const stage = stageRef.current;
    if (!stage || imgW <= 0 || imgH <= 0) return;
    const pad = 64;
    const availW = Math.max(200, stage.clientWidth - pad);
    const availH = Math.max(200, stage.clientHeight - pad);
    const ratio = Math.min(1, availW / imgW, availH / imgH);
    setZoom(Math.max(0.15, Math.round(ratio * 100) / 100));
    setPan({ x: 0, y: 0 });
  }, []);

  const loadImageFromUrl = useCallback(
    (url: string, meta: CaptureMeta, revokeAfterLoad = false, preservePrevious = true) => {
      // Save current capture's annotation history via ref (never depend on `history` state!)
      if (preservePrevious) {
        setCaptureMeta((prevMeta) => {
          if (prevMeta?.id) {
            historiesByIdRef.current.set(prevMeta.id, historyRef.current);
          }
          return prevMeta;
        });
      }

      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        setSourceImage(img);
        setCaptureMeta(meta);
        if (meta.source_path) {
          sourcePathsByIdRef.current.set(meta.id, meta.source_path);
        }
        const restored = historiesByIdRef.current.get(meta.id) ?? createInitialHistory();
        setHistory(restored);
        setLiveEdit(null);
        setDraftAnnotation(null);
        setDraftCrop(null);
        setTextInput(null);
        cropInteractRef.current = null;
        if (stageRef.current) {
          pendingFitIdRef.current = null;
          fitToStage(img.naturalWidth, img.naturalHeight);
        } else {
          pendingFitIdRef.current = meta.id;
        }
        if (revokeAfterLoad) URL.revokeObjectURL(url);
      };
      img.src = url;
    },
    [fitToStage],
  );

  const selectCapture = useCallback(
    (meta: CaptureMeta) => {
      setRecentCaptures((prev) => {
        const exists = prev.some((c) => c.id === meta.id);
        const next = exists ? prev : [meta, ...prev].slice(0, 5);
        // Evict annotation histories and source paths for captures that aged out of the 5-item ring buffer
        const keepIds = new Set(next.map((c) => c.id));
        for (const cachedId of historiesByIdRef.current.keys()) {
          if (!keepIds.has(cachedId)) {
            historiesByIdRef.current.delete(cachedId);
          }
        }
        for (const cachedId of sourcePathsByIdRef.current.keys()) {
          if (!keepIds.has(cachedId)) {
            sourcePathsByIdRef.current.delete(cachedId);
          }
        }
        return next;
      });
      loadImageFromUrl(`${captureUrlForId(meta.id)}?t=${Date.now()}`, meta, false);
    },
    [loadImageFromUrl],
  );

  const refreshBootstrap = useCallback(async () => {
    try {
      const data = await invoke<BootstrapState>("get_bootstrap_state");
      setBootstrap(data);
      setRecentCaptures(data.recent_captures ?? []);
      if (data.active_capture) {
        selectCapture(data.active_capture);
      }
    } catch (err) {
      showToast(formatInvokeError(err, "Failed to load application state"));
    }
  }, [selectCapture, showToast]);

  const didBootstrapRef = useRef(false);
  useEffect(() => {
    if (didBootstrapRef.current) return;
    didBootstrapRef.current = true;
    void refreshBootstrap();
  }, [refreshBootstrap]);

  useEffect(() => {
    const unlistenSnip = subscribeTauriEvent<CaptureMeta>("snip-ready", (event) => {
      setActiveView("snip");
      selectCapture(event.payload);
      showToast(`Captured: ${event.payload.label}`);
    });

    const unlistenToast = subscribeTauriEvent<string>("app-toast", (event) => {
      if (event.payload) showToast(event.payload);
    });

    const unlistenQuickRecord = subscribeTauriEvent("quick-record-request", () => {
      setActiveView("record");
      setQuickRecordRequest((n) => n + 1);
    });

    const unlistenOpenSettings = subscribeTauriEvent("open-settings-request", () => {
      setSettingsTab("general");
      setSettingsOpen(true);
    });

    const unlistenOpenMcpSettings = subscribeTauriEvent("open-mcp-settings-request", () => {
      setSettingsTab("mcp");
      setSettingsOpen(true);
    });

    return () => {
      unlistenSnip();
      unlistenToast();
      unlistenQuickRecord();
      unlistenOpenSettings();
      unlistenOpenMcpSettings();
    };
  }, [selectCapture, showToast]);

  // Keep native OS drag-and-drop callback in a ref and subscribe once on mount
  useEffect(() => {
    dropHandlerRef.current = async (paths: string[]) => {
      const first = paths[0];
      if (!first) return;
      try {
        const meta = await invoke<CaptureMeta>("load_image_file", { path: first });
        setActiveView("snip");
        selectCapture(meta);
        showToast(`Opened ${meta.label}`);
      } catch (err) {
        showToast(formatInvokeError(err, "Could not open dropped image"));
      }
    };
  }, [selectCapture, showToast]);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    getCurrentWebview()
      .onDragDropEvent((event) => {
        if (event.payload.type === "over" || event.payload.type === "enter") {
          setIsDragOver(true);
        } else if (event.payload.type === "drop") {
          setIsDragOver(false);
          dropHandlerRef.current(event.payload.paths);
        } else {
          setIsDragOver(false);
        }
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => {
      if (unlisten) unlisten();
    };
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
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", close);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
    };
  }, [contextMenu]);

  useEffect(() => {
    if (!savePrompt) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !savingImage) {
        e.preventDefault();
        setSavePrompt(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [savePrompt, savingImage]);

  useEffect(() => {
    if (activeView !== "snip" || !sourceImage || !stageRef.current) return;
    if (!pendingFitIdRef.current) return;
    pendingFitIdRef.current = null;
    fitToStage(sourceImage.naturalWidth, sourceImage.naturalHeight);
  }, [activeView, sourceImage, fitToStage]);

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
  }, [activeView]);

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
  }, [activeView, sourceImage, stageSize, zoom, pan, history, liveEdit, draftAnnotation, draftCrop, activeTool]);

  const handleCopyToClipboard = useCallback(async () => {
    if (!sourceImage) return;
    try {
      const scale = bootstrap?.settings.export_scale ?? "native2x";
      const bytes = await exportFlattenedPngBytes(
        sourceImage,
        history.present,
        captureMeta?.scale_factor ?? 1,
        scale,
      );
      await invoke("copy_png_to_clipboard", { pngBytes: Array.from(bytes) });
      showToast("Copied flattened PNG to clipboard");
    } catch (err) {
      showToast(formatInvokeError(err, "Clipboard copy failed"));
    }
  }, [bootstrap?.settings.export_scale, captureMeta?.scale_factor, history.present, showToast, sourceImage]);

  const renderFlattenedBytes = useCallback(
    async (format: ImageExportFormat, qualityPercent: number) => {
      if (!sourceImage) throw new Error("No image is open");
      const scale = bootstrap?.settings.export_scale ?? "native2x";
      return exportFlattenedImageBytes(
        sourceImage,
        history.present,
        captureMeta?.scale_factor ?? 1,
        scale,
        format,
        qualityPercent / 100,
      );
    },
    [bootstrap?.settings.export_scale, captureMeta?.scale_factor, history.present, sourceImage],
  );

  const rememberSavedPath = useCallback((id: string, path: string) => {
    sourcePathsByIdRef.current.set(id, path);
    setCaptureMeta((prev) => (prev && prev.id === id ? { ...prev, source_path: path } : prev));
    setRecentCaptures((prev) =>
      prev.map((item) => (item.id === id ? { ...item, source_path: path } : item)),
    );
    void invoke("set_capture_source_path", { id, path }).catch(() => {});
  }, []);

  const handleSaveAs = useCallback(async () => {
    if (!sourceImage) return;
    const meta = captureMeta;
    try {
      const format = bootstrap?.settings.export_format ?? "png";
      const quality = bootstrap?.settings.export_quality ?? 85;
      const bytes = await renderFlattenedBytes(format, quality);
      const savedPath = await invoke<string | null>("save_image_dialog", {
        bytes: Array.from(bytes),
        format,
        prefix: bootstrap?.settings.filename_prefix ?? "Snip",
      });
      if (savedPath) {
        if (meta) rememberSavedPath(meta.id, savedPath);
        const kb = Math.round(bytes.byteLength / 1024);
        showToast(`Saved ${format.toUpperCase()} (${kb} KB) to ${savedPath}`);
      }
    } catch (err) {
      showToast(formatInvokeError(err, "Save failed"));
    }
  }, [
    bootstrap?.settings.export_format,
    bootstrap?.settings.export_quality,
    bootstrap?.settings.filename_prefix,
    captureMeta,
    rememberSavedPath,
    renderFlattenedBytes,
    showToast,
    sourceImage,
  ]);

  const handleReplaceOriginal = useCallback(
    async (path: string) => {
      if (!sourceImage) return;
      setSavingImage(true);
      try {
        const format = exportFormatFromPath(path);
        const quality = bootstrap?.settings.export_quality ?? 85;
        const bytes = await renderFlattenedBytes(format, quality);
        const writtenPath = await invoke<string>("overwrite_image_file", {
          path,
          bytes: Array.from(bytes),
        });
        if (captureMeta) rememberSavedPath(captureMeta.id, writtenPath);
        setSavePrompt(null);
        const kb = Math.round(bytes.byteLength / 1024);
        showToast(`Updated original · ${fileNameFromPath(writtenPath)} (${kb} KB)`);
      } catch (err) {
        showToast(formatInvokeError(err, "Could not update original image"));
      } finally {
        setSavingImage(false);
      }
    },
    [
      bootstrap?.settings.export_quality,
      captureMeta,
      rememberSavedPath,
      renderFlattenedBytes,
      showToast,
      sourceImage,
    ],
  );

  const handleSave = useCallback(() => {
    if (!sourceImage || !captureMeta) return;
    const path = sourcePathsByIdRef.current.get(captureMeta.id) ?? captureMeta.source_path ?? null;
    if (path) {
      setSavePrompt({ path });
      return;
    }
    void handleSaveAs();
  }, [captureMeta, handleSaveAs, sourceImage]);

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
  }, [draftCrop, showToast]);

  const cancelCrop = useCallback(() => {
    setDraftCrop(null);
    cropInteractRef.current = null;
    setActiveTool("select");
  }, []);

  const handleDeleteCapture = useCallback(
    async (target?: CaptureMeta | null) => {
      const meta = target ?? captureMeta;
      if (!meta) return;
      const deletingCurrent = captureMeta?.id === meta.id;
      const clearEditor = () => {
        setSourceImage(null);
        setCaptureMeta(null);
        setHistory(createInitialHistory());
        setDraftAnnotation(null);
        setLiveEdit(null);
        setDraftCrop(null);
        setTextInput(null);
        setSavePrompt(null);
        cropInteractRef.current = null;
      };
      if (meta.id.startsWith("local-")) {
        historiesByIdRef.current.delete(meta.id);
        sourcePathsByIdRef.current.delete(meta.id);
        setRecentCaptures((prev) => prev.filter((c) => c.id !== meta.id));
        if (deletingCurrent) clearEditor();
        showToast("Image deleted");
        return;
      }
      try {
        const lib = await invoke<CaptureLibraryState>("delete_capture", { id: meta.id });
        historiesByIdRef.current.delete(meta.id);
        sourcePathsByIdRef.current.delete(meta.id);
        setRecentCaptures(lib.recent_captures);
        if (deletingCurrent) {
          clearEditor();
          if (lib.active_capture) {
            loadImageFromUrl(
              `${captureUrlForId(lib.active_capture.id)}?t=${Date.now()}`,
              lib.active_capture,
              false,
              false,
            );
          }
        }
        showToast("Image deleted");
      } catch (err) {
        showToast(formatInvokeError(err, "Could not delete image"));
      }
    },
    [captureMeta, loadImageFromUrl, showToast],
  );

  // Focus-aware keyboard shortcuts + Spacebar pan hold
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditingText =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.isContentEditable;

      if (isEditingText) return;
      if (savePrompt || settingsOpen) return;
      if (activeView !== "snip") return;

      if (e.code === "Space" && !e.repeat) {
        e.preventDefault();
        setSpacePressed(true);
        return;
      }

      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === "z" && !e.shiftKey) {
        e.preventDefault();
        setHistory((h) => undoHistory(h));
      } else if (mod && e.key.toLowerCase() === "z" && e.shiftKey) {
        e.preventDefault();
        setHistory((h) => redoHistory(h));
      } else if (mod && e.key.toLowerCase() === "c") {
        e.preventDefault();
        void handleCopyToClipboard();
      } else if (mod && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (e.shiftKey) {
          void handleSaveAs();
        } else {
          handleSave();
        }
      } else if (e.key === "Enter" && activeTool === "crop" && sourceImage) {
        if (draftCrop || historyRef.current.present.cropRect) {
          e.preventDefault();
          commitCrop();
        }
      } else if (e.key === "Escape" && activeTool === "crop") {
        e.preventDefault();
        cancelCrop();
      } else if (e.key === "Backspace" || e.key === "Delete") {
        setHistory((h) => deleteSelectedAnnotation(h));
      } else if (e.key.toLowerCase() === "v" && !mod) {
        setActiveTool("select");
      } else if (e.key === "0" && mod && sourceImage) {
        e.preventDefault();
        fitToStage(sourceImage.naturalWidth, sourceImage.naturalHeight);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") {
        setSpacePressed(false);
      }
    };

    const onBlur = () => {
      setSpacePressed(false);
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [activeTool, activeView, cancelCrop, commitCrop, draftCrop, fitToStage, handleCopyToClipboard, handleSave, handleSaveAs, savePrompt, settingsOpen, sourceImage]);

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
  }, [sourceImage, activeView]);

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

  const handleToolSelect = (id: ToolId) => {
    setActiveTool(id);
    if (id !== "crop") {
      setDraftCrop(null);
      cropInteractRef.current = null;
    }
    // Clear selection whenever picking a drawing tool so color/stroke edits only apply to new objects
    if (id !== "select") {
      setHistory((h) => (h.selectedId ? { ...h, selectedId: null } : h));
    }
  };

  const handleColorPick = (hex: string) => {
    if (activeTool === "select" && history.selectedId) {
      const id = history.selectedId;
      setHistory((h) => updateAnnotation(h, id, (ann) => ({ ...ann, color: hex })));
      return;
    }
    setActiveColor(hex);
  };

  const handleStrokeChange = (nextWidth: number) => {
    if (activeTool === "select" && history.selectedId) {
      const id = history.selectedId;
      setHistory((h) => updateAnnotation(h, id, (ann) => ({ ...ann, strokeWidth: nextWidth })));
      return;
    }
    setStrokeWidth(nextWidth);
  };

  const handleOpenImage = async () => {
    try {
      const path = await invoke<string | null>("pick_image_file");
      if (!path) return;
      const meta = await invoke<CaptureMeta>("load_image_file", { path });
      setActiveView("snip");
      selectCapture(meta);
      showToast(`Opened ${meta.label}`);
    } catch (err) {
      showToast(formatInvokeError(err, "Could not open image"));
    }
  };

  const handleStartRegionSnip = async () => {
    try {
      await invoke("start_region_snip");
    } catch (err) {
      showToast(formatInvokeError(err, "Region snip failed"));
    }
  };

  const handleFullscreenSnip = async () => {
    try {
      await invoke("capture_fullscreen_snip", { displayId: null });
    } catch (err) {
      showToast(formatInvokeError(err, "Fullscreen snip failed"));
    }
  };

  const handleSaveSettings = async (next: AppSettings) => {
    const saved = await invoke<AppSettings>("save_settings", { settings: next });
    const warning = await invoke<string | null>("get_hotkey_warning").catch(() => null);
    setBootstrap((b) => (b ? { ...b, settings: saved, hotkey_warning: warning } : b));
    showToast(
      warning
        ? "Settings saved · Some shortcuts could not be registered"
        : "Settings saved",
    );
  };

  const needsScreenPermission = bootstrap && !bootstrap.permissions.screen_recording;
  const effectiveCursor = isPanning ? "grabbing" : spacePressed ? "grab" : hoverCursor;
  const selectedAnnotation =
    activeTool === "select" && history.selectedId
      ? history.present.annotations.find((a) => a.id === history.selectedId) ?? null
      : null;
  const editingSelected = selectedAnnotation !== null;
  const targetToolKind: ToolId = selectedAnnotation ? selectedAnnotation.kind : activeTool;
  const showColorPicker =
    activeView === "snip" &&
    sourceImage !== null &&
    COLORABLE_TOOLS.has(targetToolKind);
  const showStrokePicker =
    activeView === "snip" &&
    sourceImage !== null &&
    STROKABLE_TOOLS.has(targetToolKind);
  const cropEditable = draftCrop ?? (activeTool === "crop" ? history.present.cropRect : null);
  const showContextualBar =
    activeView === "snip" &&
    sourceImage !== null &&
    (showColorPicker ||
      showStrokePicker ||
      editingSelected ||
      history.present.cropRect !== null ||
      activeTool === "crop" ||
      draftCrop !== null);
  const displayedColor = selectedAnnotation ? selectedAnnotation.color : activeColor;
  const displayedStroke = selectedAnnotation ? selectedAnnotation.strokeWidth : strokeWidth;
  const activeToolLabel = TOOLS.find((t) => t.id === targetToolKind)?.label.split(" (")[0] ?? "Tool";

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[var(--surface-bg)]">
      <aside className="flex w-16 shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--surface-panel)] md:w-52">
        <div className="flex h-14 items-center gap-2.5 px-3">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-rose-500">
            <span className="h-2.5 w-2.5 rounded-full bg-rose-500" />
          </div>
          <span className="hidden truncate text-sm font-semibold tracking-tight md:block">
            LazyScreenRecorder
          </span>
        </div>

        <nav className="flex flex-1 flex-col gap-1 p-2">
          {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
            const active = activeView === id;
            return (
              <button
                key={id}
                type="button"
                title={label}
                aria-label={label}
                aria-current={active ? "page" : undefined}
                onClick={() => setActiveView(id)}
                className={`flex items-center justify-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition md:justify-start ${
                  active
                    ? "bg-rose-600/10 font-semibold text-rose-500"
                    : "text-[var(--text-muted)] hover:bg-black/5 hover:text-[var(--text-primary)] dark:hover:bg-white/5"
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className="hidden text-xs md:inline">{label}</span>
              </button>
            );
          })}
        </nav>
      </aside>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--surface-panel)] px-4">
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold tracking-tight">
              {VIEW_META[activeView].label}
            </div>
            <div className="hidden truncate text-[10px] text-[var(--text-muted)] sm:block">
              {VIEW_META[activeView].subtitle}
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              setSettingsTab("general");
              setSettingsOpen(true);
            }}
            aria-label="Open Settings"
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1.5 text-xs font-medium hover:bg-black/5 dark:hover:bg-white/5"
          >
            <Settings className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Settings</span>
          </button>
        </header>

        {needsScreenPermission && (
          <div className="flex items-center justify-between gap-3 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" />
              <span>
                <strong>Screen Recording permission required:</strong> {bootstrap.permissions.note}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void invoke("open_permission_settings", { kind: "screen" })}
                className="rounded-md bg-amber-600 px-2.5 py-1 font-medium text-white hover:bg-amber-500"
              >
                Open System Settings
              </button>
              <button
                type="button"
                onClick={() => void refreshBootstrap()}
                className="inline-flex items-center gap-1 rounded-md border border-amber-500/40 px-2 py-1 font-medium hover:bg-amber-500/15"
              >
                <RefreshCw className="h-3 w-3" />
                Re-check
              </button>
            </div>
          </div>
        )}

        {bootstrap?.hotkey_warning && (
          <div className="flex items-center justify-between border-b border-rose-500/30 bg-rose-500/10 px-4 py-1.5 text-xs text-rose-600 dark:text-rose-300">
            <span>{bootstrap.hotkey_warning}</span>
            <button
              type="button"
              onClick={() => {
                setSettingsTab("shortcuts");
                setSettingsOpen(true);
              }}
              className="underline hover:opacity-80"
            >
              Remap in Settings
            </button>
          </div>
        )}

        {bootstrap && (
          <div className={activeView === "home" ? "flex min-h-0 flex-1" : "hidden"}>
            <HomeWorkspace
              active={activeView === "home"}
              bootstrap={bootstrap}
              recentCaptures={recentCaptures}
              onNewSnip={() => void handleStartRegionSnip()}
              onFullscreenSnip={() => void handleFullscreenSnip()}
              onOpenImage={() => void handleOpenImage()}
              onOpenCapture={(meta) => {
                setActiveView("snip");
                selectCapture(meta);
              }}
              onOpenLibraryItem={openLibraryItem}
              onNewRecording={() => setActiveView("record")}
              onOpenMcpSettings={() => {
                setSettingsTab("mcp");
                setSettingsOpen(true);
              }}
              onOpenGeneralSettings={() => {
                setSettingsTab("general");
                setSettingsOpen(true);
              }}
            />
          </div>
        )}

        {bootstrap && (
          <div className={activeView === "library" ? "flex min-h-0 flex-1" : "hidden"}>
            <LibraryWorkspace
              active={activeView === "library"}
              settings={bootstrap.settings}
              displays={bootstrap.displays}
              encoders={bootstrap.encoders}
              target={libraryTarget}
              onToast={showToast}
              onNewRecording={openNewRecording}
            />
          </div>
        )}

        {bootstrap && (
          <div className={activeView === "record" ? "flex min-h-0 flex-1" : "hidden"}>
            <ErrorBoundary>
              <RecorderPanel
                visible={activeView === "record"}
                displays={bootstrap.displays}
                encoders={bootstrap.encoders}
                settings={bootstrap.settings}
                onUpdateSettings={handleSaveSettings}
                onToast={showToast}
                quickRecordRequest={quickRecordRequest}
                onQuickRecordConsumed={() => setQuickRecordRequest(0)}
                openOptionsRequest={recordOptionsRequest}
                onRecordingCompleted={handleRecordingCompleted}
              />
            </ErrorBoundary>
          </div>
        )}

        {activeView === "home" && !bootstrap && (
          <div className="flex min-h-0 flex-1 items-center justify-center text-xs text-[var(--text-muted)]">
            Loading workspace...
          </div>
        )}

        {activeView === "snip" && (
      <>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--surface-bg)] px-4 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleStartRegionSnip()}
            title="Select a region of the screen to capture"
            className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-500"
          >
            <Scissors className="h-3.5 w-3.5" />
            New Snip
          </button>
          <button
            type="button"
            onClick={() => void handleFullscreenSnip()}
            title="Immediately capture the entire primary display"
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-2.5 py-1.5 text-xs font-medium hover:bg-black/5 dark:hover:bg-white/5"
          >
            <Monitor className="h-3.5 w-3.5" />
            Capture Full Screen
          </button>
          <button
            type="button"
            onClick={() => void handleOpenImage()}
            title="Open an image file from disk"
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-2.5 py-1.5 text-xs font-medium hover:bg-black/5 dark:hover:bg-white/5"
          >
            <FolderOpen className="h-3.5 w-3.5" />
            Open Image
          </button>
        </div>
        {sourceImage && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleCopyToClipboard()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-2.5 py-1.5 text-xs font-medium hover:bg-black/5 dark:hover:bg-white/5"
            >
              <Copy className="h-3.5 w-3.5" />
              Copy
            </button>
            <button
              type="button"
              disabled={savingImage}
              onClick={handleSave}
              title={
                (captureMeta?.source_path ||
                (captureMeta && sourcePathsByIdRef.current.get(captureMeta.id)))
                  ? "Save changes back to the original file"
                  : "Save this image to disk"
              }
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--text-primary)] px-2.5 py-1.5 text-xs font-medium text-[var(--surface-panel)] hover:opacity-90 disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" />
              Save
            </button>
            <button
              type="button"
              onClick={handleSaveAs}
              title="Save as a new image file"
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-2.5 py-1.5 text-xs font-medium hover:bg-black/5 dark:hover:bg-white/5"
            >
              <Download className="h-3.5 w-3.5" />
              Save As
            </button>
            <button
              type="button"
              onClick={() => void handleDeleteCapture()}
              title="Delete this image"
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-2.5 py-1.5 text-xs font-medium text-rose-500 hover:bg-rose-500/10"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Delete
            </button>
          </div>
        )}
      </div>
      <div className="flex min-h-0 flex-1">

        {/* Left Annotation Tool Rail */}
        <aside className="flex w-14 flex-col items-center gap-1 border-r border-[var(--border-subtle)] bg-[var(--surface-panel)] py-3">
          {TOOLS.map(({ id, label, icon: Icon }) => {
            const active = activeTool === id;
            return (
              <button
                key={id}
                type="button"
                title={label}
                aria-label={label}
                aria-pressed={active}
                onClick={() => handleToolSelect(id)}
                className={`flex h-9 w-9 items-center justify-center rounded-lg transition ${
                  active
                    ? "bg-rose-600 text-white shadow-sm"
                    : "text-[var(--text-muted)] hover:bg-black/5 hover:text-[var(--text-primary)] dark:hover:bg-white/10"
                }`}
              >
                <Icon className="h-4 w-4" />
              </button>
            );
          })}

          <div className="my-2 h-px w-7 bg-[var(--border-subtle)]" />

          <button
            type="button"
            title={`Undo (${modShortcutLabel("Z")})`}
            aria-label="Undo"
            disabled={history.past.length === 0}
            onClick={() => setHistory((h) => undoHistory(h))}
            className="flex h-9 w-9 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-black/5 disabled:opacity-30 dark:hover:bg-white/10"
          >
            <Undo2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            title={`Redo (${modShortcutLabel("Shift+Z")})`}
            aria-label="Redo"
            disabled={history.future.length === 0}
            onClick={() => setHistory((h) => redoHistory(h))}
            className="flex h-9 w-9 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-black/5 disabled:opacity-30 dark:hover:bg-white/10"
          >
            <Redo2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            title="Clear Annotations"
            aria-label="Clear Annotations"
            disabled={history.present.annotations.length === 0 && !history.present.cropRect}
            onClick={() => setHistory((h) => clearAllAnnotations(h))}
            className="flex h-9 w-9 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-black/5 disabled:opacity-30 dark:hover:bg-white/10"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        </aside>

        {/* Center Workspace Column: Contextual Tool Strip + Full-Width HiDPI Stage */}
        <div className="flex min-w-0 flex-1 flex-col">
          {showContextualBar && (
            <div className="flex h-10 shrink-0 items-center gap-4 border-b border-[var(--border-subtle)] bg-[var(--surface-panel)] px-4 text-xs">
              <span
                className={`inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-medium ${
                  editingSelected
                    ? "bg-sky-500/15 text-sky-400"
                    : "bg-black/5 text-[var(--text-muted)] dark:bg-white/10"
                }`}
              >
                {editingSelected ? `Editing ${activeToolLabel}` : activeToolLabel}
              </span>

              {showColorPicker && (
                <div className="flex items-center gap-1.5">
                  {COLOR_SWATCHES.map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      aria-label={`Color ${hex}`}
                      onClick={() => handleColorPick(hex)}
                      style={{ backgroundColor: hex }}
                      className={`h-5 w-5 rounded-full border border-black/25 transition ${
                        displayedColor === hex
                          ? "scale-110 ring-2 ring-rose-500 ring-offset-2 ring-offset-[var(--surface-panel)]"
                          : "hover:scale-105"
                      }`}
                    />
                  ))}
                </div>
              )}

              {showStrokePicker && (
                <div className="flex items-center gap-2 border-l border-[var(--border-subtle)] pl-4">
                  <span className="text-[11px] text-[var(--text-muted)]">Size</span>
                  <input
                    type="range"
                    min={2}
                    max={14}
                    value={displayedStroke}
                    onChange={(e) => handleStrokeChange(Number(e.target.value))}
                    className="w-24"
                  />
                  <span className="w-7 font-mono text-[11px] text-[var(--text-muted)]">
                    {displayedStroke}px
                  </span>
                </div>
              )}

              {editingSelected && (
                <button
                  type="button"
                  onClick={() => setHistory((h) => deleteSelectedAnnotation(h))}
                  className="ml-auto inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] px-2 py-1 text-[11px] text-rose-400 hover:bg-rose-500/10"
                >
                  <Trash2 className="h-3 w-3" />
                  Delete
                </button>
              )}

              {activeTool === "crop" && !cropEditable && (
                <span className="text-[11px] text-[var(--text-muted)]">
                  Drag on the image to select the area to keep
                </span>
              )}

              {activeTool === "crop" && cropEditable && (
                <div className="ml-auto flex items-center gap-2 text-[11px]">
                  <span className="font-mono text-[var(--text-muted)]">
                    {cropEditable.width}×{cropEditable.height}
                  </span>
                  <span className="hidden text-[var(--text-muted)] lg:inline">
                    Drag corners to resize · drag inside to move
                  </span>
                  <button
                    type="button"
                    onClick={cancelCrop}
                    className="rounded-md border border-[var(--border-subtle)] px-2 py-1 font-medium hover:bg-black/5 dark:hover:bg-white/5"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={cropEditable.width < 10 || cropEditable.height < 10}
                    onClick={commitCrop}
                    className="inline-flex items-center gap-1 rounded-md bg-rose-600 px-2.5 py-1 font-medium text-white hover:bg-rose-500 disabled:opacity-40"
                  >
                    <Check className="h-3 w-3" />
                    Apply Crop
                  </button>
                </div>
              )}

              {history.present.cropRect && activeTool !== "crop" && (
                <div
                  className={`flex items-center gap-2 text-[11px] text-[var(--text-muted)] ${
                    editingSelected ? "border-l border-[var(--border-subtle)] pl-3" : "ml-auto"
                  }`}
                >
                  <span className="font-mono">
                    Crop {history.present.cropRect.width}×{history.present.cropRect.height}
                  </span>
                  <button
                    type="button"
                    onClick={() => setHistory((h) => applyCropRect(h, null))}
                    className="font-medium text-rose-500 hover:underline"
                  >
                    Reset
                  </button>
                </div>
              )}
            </div>
          )}

        {/* Center Spacious Canvas Stage (HiDPI Sharp-Bilinear Viewport + Smooth Pan) */}
        <main
          ref={stageRef}
          onPointerDown={handleStagePointerDown}
          onPointerMove={handleStagePointerMove}
          onPointerUp={handleStagePointerUp}
          onContextMenu={(e) => {
            if (!sourceImage || !captureMeta) return;
            e.preventDefault();
            setContextMenu({ x: e.clientX, y: e.clientY, target: captureMeta });
          }}
          style={{ cursor: sourceImage ? (isPanning ? "grabbing" : spacePressed || activeTool === "select" ? "grab" : "default") : "default" }}
          className="relative flex min-w-0 flex-1 select-none items-center justify-center overflow-hidden bg-[var(--surface-stage)]"
        >
          {sourceImage ? (
            <>
              <canvas
                ref={canvasRef}
                onPointerDown={handleCanvasPointerDown}
                onPointerMove={handleCanvasPointerMove}
                onPointerUp={handleCanvasPointerUp}
                style={{ cursor: effectiveCursor }}
                className="absolute inset-0 h-full w-full"
              />

              {textInput && (() => {
                const layout = computeStageLayout(
                  stageSize.width,
                  stageSize.height,
                  sourceImage.naturalWidth,
                  sourceImage.naturalHeight,
                  zoom,
                  pan,
                  window.devicePixelRatio || 1,
                );
                return (
                  <input
                    ref={textInputRef}
                    type="text"
                    autoFocus
                    placeholder="Type callout, Enter to place…"
                    value={textInput.value}
                    onChange={(e) => setTextInput({ ...textInput, value: e.target.value })}
                    onPointerDown={(e) => e.stopPropagation()}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        e.currentTarget.blur();
                      }
                      if (e.key === "Escape") setTextInput(null);
                    }}
                    onBlur={commitTextInput}
                    style={{
                      left: layout.originX + textInput.at.x * zoom,
                      top: layout.originY + textInput.at.y * zoom,
                    }}
                    className="absolute z-10 min-w-44 rounded-md border border-rose-500 bg-slate-950/95 px-2.5 py-1 text-sm text-white shadow-lg"
                  />
                );
              })()}

              {activeTool === "crop" && (
                <div className="absolute left-1/2 top-4 z-20 flex -translate-x-1/2 items-center gap-2 rounded-xl bg-slate-950/92 px-3 py-1.5 text-xs text-slate-100 shadow-xl ring-1 ring-white/15">
                  <Crop className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                  {cropEditable ? (
                    <>
                      <span className="font-mono text-[11px]">
                        {cropEditable.width} × {cropEditable.height}
                      </span>
                      <span className="hidden text-[11px] text-slate-400 sm:inline">
                        Drag corners to resize, drag inside to move
                      </span>
                      <button
                        type="button"
                        onClick={cancelCrop}
                        className="rounded-md border border-white/15 px-2 py-1 text-[11px] font-medium hover:bg-white/10"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={cropEditable.width < 10 || cropEditable.height < 10}
                        onClick={commitCrop}
                        className="inline-flex items-center gap-1 rounded-md bg-rose-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-rose-500 disabled:opacity-40"
                      >
                        <Check className="h-3 w-3" />
                        Apply Crop
                      </button>
                    </>
                  ) : (
                    <span className="text-[11px]">
                      Drag on the image to select a crop area · press Enter to apply
                    </span>
                  )}
                </div>
              )}
            </>
          ) : (
            <div className="flex max-w-md flex-col items-center gap-4 rounded-2xl border border-dashed border-[var(--border-subtle)] bg-[var(--surface-panel)] p-10 text-center shadow-sm">
              <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-rose-600/15 text-rose-500">
                <Scissors className="h-6 w-6" />
              </div>
              <div className="space-y-1">
                <h2 className="text-base font-semibold">Ready for your next snip</h2>
                <p className="text-xs leading-relaxed text-[var(--text-muted)]">
                  Press{" "}
                  <kbd className="rounded border border-[var(--border-subtle)] px-1.5 py-0.5 font-mono text-[11px]">
                    {bootstrap?.settings.snip_hotkey ?? "Cmd+Option+S"}
                  </kbd>{" "}
                  anywhere, click <strong>New Snip</strong>, or open an existing image to start annotating.
                </p>
              </div>
              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleStartRegionSnip}
                  className="rounded-lg bg-rose-600 px-4 py-2 text-xs font-medium text-white hover:bg-rose-500"
                >
                  Snip Region
                </button>
                <button
                  type="button"
                  onClick={() => void handleOpenImage()}
                  className="rounded-lg border border-[var(--border-subtle)] px-4 py-2 text-xs font-medium hover:bg-black/5 dark:hover:bg-white/5"
                >
                  Open Image
                </button>
              </div>
            </div>
          )}

          {/* Bottom-left Compact Capture Info Pill */}
          {sourceImage && (
            <div className="pointer-events-none absolute bottom-4 left-4 flex items-center gap-2 rounded-lg bg-slate-950/85 px-2.5 py-1 font-mono text-[11px] text-slate-300 shadow-lg ring-1 ring-white/10">
              <span>
                {sourceImage.naturalWidth} × {sourceImage.naturalHeight} px
              </span>
              <span className="text-slate-500">·</span>
              <span>{captureMeta?.scale_factor ?? 1}×</span>
              <span className="text-slate-500">·</span>
              <span className="uppercase">{bootstrap?.settings.export_format ?? "png"}</span>
            </div>
          )}

          {/* Bottom-right Zoom & Pan Pill */}
          {sourceImage && (
            <div className="absolute bottom-4 right-4 flex items-center gap-1 rounded-lg bg-slate-950/90 px-2 py-1 text-xs text-slate-200 shadow-lg ring-1 ring-white/15">
              <button
                type="button"
                aria-label="Zoom out"
                onClick={() => {
                  const steps = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6];
                  const prev = [...steps].reverse().find((s) => s < zoom - 0.01) ?? 0.15;
                  setZoom(prev);
                }}
                className="rounded p-1 hover:bg-white/10"
              >
                <ZoomOut className="h-3.5 w-3.5" />
              </button>
              <span className="w-11 text-center font-mono text-[11px]">{Math.round(zoom * 100)}%</span>
              <button
                type="button"
                aria-label="Zoom in"
                onClick={() => {
                  const steps = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6];
                  const next = steps.find((s) => s > zoom + 0.01) ?? 6;
                  setZoom(next);
                }}
                className="rounded p-1 hover:bg-white/10"
              >
                <ZoomIn className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => fitToStage(sourceImage.naturalWidth, sourceImage.naturalHeight)}
                className="ml-1 rounded px-1.5 py-0.5 text-[11px] hover:bg-white/10"
              >
                Fit
              </button>
              <button
                type="button"
                onClick={() => {
                  setZoom(1);
                  setPan({ x: 0, y: 0 });
                }}
                className="rounded px-1.5 py-0.5 text-[11px] hover:bg-white/10"
              >
                100%
              </button>
            </div>
          )}
        </main>
        </div>
      </div>
      </>
      )}

      {/* Recent Captures Strip (Non-Destructive Multi-Snip) */}
      {activeView === "snip" && recentCaptures.length > 0 && (
        <footer className="flex items-center gap-2 overflow-x-auto border-t border-[var(--border-subtle)] bg-[var(--surface-panel)] px-4 py-2">
          <span className="shrink-0 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            Recent ({recentCaptures.length})
          </span>
          <div className="flex items-center gap-2">
            {recentCaptures.map((item) => {
              const active = captureMeta?.id === item.id;
              return (
                <div
                  key={item.id}
                  className="group relative shrink-0"
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setContextMenu({ x: e.clientX, y: e.clientY, target: item });
                  }}
                >
                  <button
                    type="button"
                    onClick={() => selectCapture(item)}
                    className={`flex items-center gap-2 rounded-lg border px-2 py-1 text-left transition ${
                      active
                        ? "border-rose-500 bg-rose-500/10"
                        : "border-[var(--border-subtle)] hover:bg-black/5 dark:hover:bg-white/5"
                    }`}
                  >
                    <img
                      src={captureUrlForId(item.id)}
                      alt=""
                      className="h-7 w-10 rounded object-cover ring-1 ring-black/15"
                    />
                    <div className="max-w-32 truncate">
                      <div className="truncate text-[11px] font-medium">{item.label}</div>
                      <div className="font-mono text-[10px] text-[var(--text-muted)]">
                        {item.width}×{item.height}
                      </div>
                    </div>
                  </button>
                  <button
                    type="button"
                    title="Delete image"
                    aria-label={`Delete ${item.label}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleDeleteCapture(item);
                    }}
                    className="absolute -right-1.5 -top-1.5 hidden h-5 w-5 items-center justify-center rounded-full bg-rose-600 text-white shadow-md hover:bg-rose-500 group-hover:flex"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              );
            })}
          </div>
        </footer>
      )}

      {/* Native OS Drag-and-Drop Overlay */}
      {isDragOver && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 backdrop-blur-xs">
          <div className="rounded-2xl border-2 border-dashed border-rose-500 bg-slate-900/95 px-10 py-8 text-center text-white shadow-2xl">
            <div className="text-base font-semibold">Drop image into Snip</div>
            <div className="mt-1 text-xs text-slate-300">Supports PNG, JPG, and WebP</div>
          </div>
        </div>
      )}

      {contextMenu && (
        <div
          role="menu"
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            left: Math.max(8, Math.min(contextMenu.x, window.innerWidth - 196)),
            top: Math.max(8, Math.min(contextMenu.y, window.innerHeight - 164)),
          }}
          className="fixed z-[60] min-w-[188px] rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-1.5 text-xs shadow-2xl"
        >
          {contextMenu.target.id !== captureMeta?.id && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const target = contextMenu.target;
                setContextMenu(null);
                selectCapture(target);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left font-medium hover:bg-black/5 dark:hover:bg-white/5"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              Open Image
            </button>
          )}
          {contextMenu.target.id === captureMeta?.id && sourceImage && (
            <>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setContextMenu(null);
                  void handleCopyToClipboard();
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left font-medium hover:bg-black/5 dark:hover:bg-white/5"
              >
                <Copy className="h-3.5 w-3.5" />
                Copy Image
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setContextMenu(null);
                  handleSave();
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left font-medium hover:bg-black/5 dark:hover:bg-white/5"
              >
                <Save className="h-3.5 w-3.5" />
                Save
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setContextMenu(null);
                  void handleSaveAs();
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left font-medium hover:bg-black/5 dark:hover:bg-white/5"
              >
                <Download className="h-3.5 w-3.5" />
                Save As…
              </button>
              <div className="my-1 h-px bg-[var(--border-subtle)]" />
            </>
          )}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = contextMenu.target;
              setContextMenu(null);
              void handleDeleteCapture(target);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left font-medium text-rose-500 hover:bg-rose-500/10"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Delete Image
          </button>
        </div>
      )}

      {/* 3s Auto-Dismiss Toast */}
      {toast && (
        <div
          role="status"
          className="fixed bottom-4 left-1/2 z-50 -translate-x-1/2 rounded-lg bg-slate-950 px-4 py-2 text-xs font-medium text-slate-100 shadow-xl ring-1 ring-white/15"
        >
          {toast}
        </div>
      )}

      {savePrompt && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]"
          onPointerDown={(e) => {
            if (e.target === e.currentTarget && !savingImage) setSavePrompt(null);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="save-original-title"
            className="w-full max-w-md overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-panel)] shadow-2xl"
          >
            <div className="flex items-start gap-3 border-b border-[var(--border-subtle)] px-5 py-4">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-rose-600/15 text-rose-500">
                <Save className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <h2 id="save-original-title" className="text-sm font-semibold">
                  Update original image?
                </h2>
                <p className="mt-0.5 truncate font-mono text-[11px] text-[var(--text-muted)]" title={savePrompt.path}>
                  {savePrompt.path}
                </p>
              </div>
            </div>
            <div className="space-y-2 px-5 py-4 text-xs leading-relaxed text-[var(--text-muted)]">
              <p>
                <strong className="text-[var(--text-primary)]">Replace Original</strong> overwrites
                this file with your edited image in its current format (
                {exportFormatFromPath(savePrompt.path).toUpperCase()}). This cannot be undone.
              </p>
              <p>
                <strong className="text-[var(--text-primary)]">Save as New Copy</strong> keeps the
                original untouched and asks where to save a copy.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--surface-bg)] px-5 py-3">
              <button
                type="button"
                autoFocus
                disabled={savingImage}
                onClick={() => setSavePrompt(null)}
                className="rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-xs font-medium hover:bg-black/5 disabled:opacity-50 dark:hover:bg-white/5"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={savingImage}
                onClick={() => {
                  setSavePrompt(null);
                  void handleSaveAs();
                }}
                className="rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-xs font-medium hover:bg-black/5 disabled:opacity-50 dark:hover:bg-white/5"
              >
                Save as New Copy
              </button>
              <button
                type="button"
                disabled={savingImage}
                onClick={() => void handleReplaceOriginal(savePrompt.path)}
                className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
              >
                {savingImage ? "Updating…" : "Replace Original"}
              </button>
            </div>
          </div>
        </div>
      )}

      {bootstrap && (
        <SettingsDialog
          open={settingsOpen}
          initialTab={settingsTab}
          appVersion={bootstrap.app_version}
          settings={bootstrap.settings}
          onClose={() => setSettingsOpen(false)}
          onSave={handleSaveSettings}
        />
      )}
      <McpApprovalDialog onToast={showToast} />
      </div>
    </div>
  );
}
