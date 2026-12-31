import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { formatHotkeyLabel } from "../hotkey";
import { lsrframeUrl, modShortcutLabel, subscribeTauriEvent } from "../platform";
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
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
  Image as ImageIcon,
  Library,
  Lock,
  Maximize2,
  Monitor,
  MousePointer2,
  Pencil,
  Redo2,
  RefreshCw,
  Save,
  Scissors,
  Settings,
  ShieldAlert,
  ShieldCheck,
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
  McpPendingApproval,
  McpServerStatus,
  McpStateSnapshot,
  Point,
  Rect,
  ServiceStatus,
  ToolId,
} from "../types";
import { ErrorBoundary } from "./ErrorBoundary";
import { HomeWorkspace } from "./HomeWorkspace";
import { LibraryWorkspace, type LibraryTarget } from "./LibraryWorkspace";
import { McpApprovalDialog } from "./McpApprovalDialog";
import { RecorderPanel } from "./RecorderPanel";
import { SettingsDialog, type SettingsTab } from "./SettingsDialog";

type WorkspaceView = "home" | "snip" | "record" | "library";

const VIEW_META: Record<WorkspaceView, { kicker: string; label: string; subtitle: string }> = {
  home: {
    kicker: "STUDIO OVERVIEW",
    label: "Home",
    subtitle: "Everything local, ready to capture",
  },
  snip: {
    kicker: "ANNOTATION STUDIO",
    label: "Snip",
    subtitle: "Capture, mark up, and export with precision",
  },
  record: {
    kicker: "RECORDING CONSOLE",
    label: "Record",
    subtitle: "Frame the screen and monitor every detail",
  },
  library: {
    kicker: "CLIP LIBRARY",
    label: "Library",
    subtitle: "Review, save, and export recordings",
  },
};

const IS_MAC = navigator.userAgent.includes("Mac");
const MAX_RECENT_CAPTURES = 30;

const PENCIL_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24"><path d="M2 22l1.2-4.8L16.8 3.6a2 2 0 0 1 2.8 0l.8.8a2 2 0 0 1 0 2.8L6.8 20.8 2 22z" fill="#ffffff" stroke="#111318" stroke-width="1.6" stroke-linejoin="round"/><path d="M15.4 5.2l3.4 3.4" fill="none" stroke="#111318" stroke-width="1.4"/></svg>`,
)}") 2 18, crosshair`;

const BRUSH_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24"><path d="M20.6 3.4a2 2 0 0 0-2.8 0L9.6 11.6l2.8 2.8 8.2-8.2a2 2 0 0 0 0-2.8z" fill="#ffffff" stroke="#111318" stroke-width="1.6" stroke-linejoin="round"/><path d="M4 20c.2-4.4 1.8-7.2 4.4-7.6 2.2-.3 3.6 1.2 3.8 3 0 1.4-.8 2.4-2 3-1.8.8-3.8 1.4-6.2 1.6z" fill="#fde047" stroke="#111318" stroke-width="1.6" stroke-linejoin="round"/></svg>`,
)}") 3 17, crosshair`;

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
  const [recentScroll, setRecentScroll] = useState({ left: false, right: false });
  const recentScrollerRef = useRef<HTMLDivElement | null>(null);
  const recentDragRef = useRef<{
    pointerId: number;
    startX: number;
    scrollLeft: number;
    moved: boolean;
  } | null>(null);
  const suppressRecentClickRef = useRef(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const [sourceImage, setSourceImage] = useState<HTMLImageElement | null>(null);
  const [history, setHistory] = useState<AnnotationHistoryState>(createInitialHistory);
  const [activeTool, setActiveTool] = useState<ToolId>("select");
  const [toolOptionsOpen, setToolOptionsOpen] = useState(false);
  const [activeColor, setActiveColor] = useState<string>("#e11d48");
  const [strokeWidth, setStrokeWidth] = useState<number>(4);
  const [zoom, setZoom] = useState<number>(1);
  const [pan, setPan] = useState<Point>({ x: 0, y: 0 });
  const [spacePressed, setSpacePressed] = useState(false);
  const [isPanning, setIsPanning] = useState(false);
  const [hoverCursor, setHoverCursor] = useState<string>("grab");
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
  const [mcpRail, setMcpRail] = useState({
    enabled: false,
    pending: false,
    live: false,
  });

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
    const availW = Math.max(200, stage.clientWidth - 128);
    const availH = Math.max(200, stage.clientHeight - 176);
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
        setToolOptionsOpen(false);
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
        const next = exists ? prev : [meta, ...prev].slice(0, MAX_RECENT_CAPTURES);
        // Evict annotation histories and source paths for captures that aged out of the recent ring buffer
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
    const active = el.querySelector<HTMLElement>(".recent-mini.is-active");
    if (!active) return;
    const activeRect = active.getBoundingClientRect();
    const rect = el.getBoundingClientRect();
    if (activeRect.left < rect.left || activeRect.right > rect.right) {
      el.scrollBy({ left: activeRect.left - rect.left - 8, behavior: "smooth" });
    }
  }, [captureMeta?.id, recentCaptures]);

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
  }, [recentCaptures.length, activeView, syncRecentScroll]);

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

  const refreshMcpRail = useCallback(async () => {
    const [state, server, pending, service] = await Promise.all([
      invoke<McpStateSnapshot>("get_mcp_state").catch(() => null),
      invoke<McpServerStatus>("get_mcp_server_status").catch(() => null),
      invoke<McpPendingApproval[]>("get_mcp_pending_approvals").catch(() => []),
      invoke<ServiceStatus>("get_service_status").catch(() => null),
    ]);
    const enabled = state?.enabled ?? false;
    const agentRecording = Boolean(
      service?.recording_active && service.recording_origin?.kind === "agent",
    );
    const pendingApprovals =
      (pending?.length ?? 0) > 0 || (server?.pending_approvals ?? 0) > 0;
    const connected = (server?.connected_labels?.length ?? 0) > 0;
    setMcpRail({
      enabled,
      pending: enabled && pendingApprovals,
      live: agentRecording || (enabled && connected),
    });
  }, []);

  useEffect(() => {
    void refreshMcpRail();
    const interval = window.setInterval(() => void refreshMcpRail(), 3500);
    const unMcp = subscribeTauriEvent("mcp-state-changed", () => void refreshMcpRail());
    const unStarted = subscribeTauriEvent("recording-started", () => void refreshMcpRail());
    const unCompleted = subscribeTauriEvent("recording-completed", () => void refreshMcpRail());
    const unFailed = subscribeTauriEvent("recording-failed", () => void refreshMcpRail());
    return () => {
      window.clearInterval(interval);
      unMcp();
      unStarted();
      unCompleted();
      unFailed();
    };
  }, [refreshMcpRail]);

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

  const handleToolSelect = (id: ToolId) => {
    setActiveTool(id);
    setToolOptionsOpen(true);
    setHoverCursor(id === "select" ? "grab" : "crosshair");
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
    ((toolOptionsOpen && (showColorPicker || showStrokePicker)) ||
      editingSelected ||
      activeTool === "crop" ||
      draftCrop !== null ||
      history.present.cropRect !== null);
  const displayedColor = selectedAnnotation ? selectedAnnotation.color : activeColor;
  const displayedStroke = selectedAnnotation ? selectedAnnotation.strokeWidth : strokeWidth;
  const activeToolLabel = TOOLS.find((t) => t.id === targetToolKind)?.label.split(" (")[0] ?? "Tool";

  return (
    <div className="lsr-studio">
      <div className="ambient" aria-hidden="true">
        <span className="orb orb-rose" />
        <span className="orb orb-violet" />
        <span className="orb orb-blue" />
        <span className="ambient-grain" />
      </div>

      <div className="app-shell">
        <aside className="nav-rail glass-panel" aria-label="Primary navigation">
          <button
            className="brand-mark"
            type="button"
            onClick={() => setActiveView("home")}
            aria-label="LazyScreenRecorder home"
          >
            <span className="brand-lens" />
          </button>

          <nav className="nav-items">
            {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
              const active = activeView === id;
              return (
                <button
                  key={id}
                  type="button"
                  className={`nav-item ${active ? "is-active" : ""}`}
                  aria-current={active ? "page" : undefined}
                  onClick={() => setActiveView(id)}
                >
                  <Icon className="nav-icon h-4 w-4" />
                  <span>{label}</span>
                </button>
              );
            })}
          </nav>

          <div className="rail-footer">
            <button
              className={`rail-chip lsr-rail-mcp ${
                mcpRail.live ? "is-live" : mcpRail.pending ? "is-pending" : ""
              }`}
              type="button"
              onClick={() => {
                setSettingsTab("mcp");
                setSettingsOpen(true);
              }}
              title={
                mcpRail.live
                  ? "Local MCP active"
                  : mcpRail.pending
                    ? "Local MCP approval pending"
                    : mcpRail.enabled
                      ? "Local MCP enabled"
                      : "Local MCP off"
              }
            >
              <span className="rail-chip-dot" />
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>MCP</span>
            </button>
            <button
              className="rail-button"
              type="button"
              onClick={() => {
                setSettingsTab("general");
                setSettingsOpen(true);
              }}
              aria-label="Open Settings"
              title="Settings"
            >
              <Settings className="h-4 w-4" />
            </button>
          </div>
        </aside>

        <div className="workspace">
          <header className="topbar">
            <div className="topbar-copy">
              <span className="topbar-kicker">{VIEW_META[activeView].kicker}</span>
              <div className="topbar-title-line">
                <h1>{VIEW_META[activeView].label}</h1>
                <span className="topbar-subtitle">{VIEW_META[activeView].subtitle}</span>
              </div>
            </div>
            <div className="topbar-tools">
              <span className="trust-pill">
                <Lock className="h-3 w-3" />
                Local only
              </span>
              {bootstrap && <span className="version-pill">v{bootstrap.app_version}</span>}
            </div>
          </header>

          {needsScreenPermission && bootstrap && (
            <div className="lsr-banner">
              <div className="lsr-banner-copy">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>
                  <strong>Screen Recording permission required:</strong> {bootstrap.permissions.note}
                </span>
              </div>
              <div className="lsr-banner-actions">
                <button
                  type="button"
                  onClick={() => void invoke("open_permission_settings", { kind: "screen" })}
                  className="lsr-banner-btn"
                >
                  Open System Settings
                </button>
                <button
                  type="button"
                  onClick={() => void refreshBootstrap()}
                  className="lsr-banner-btn"
                >
                  <RefreshCw className="h-3 w-3" />
                  Re-check
                </button>
              </div>
            </div>
          )}

          {bootstrap?.hotkey_warning && (
            <div className="lsr-banner is-rose">
              <div className="lsr-banner-copy">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>{bootstrap.hotkey_warning}</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setSettingsTab("shortcuts");
                  setSettingsOpen(true);
                }}
                className="lsr-banner-link"
              >
                Remap in Settings
              </button>
            </div>
          )}

          <main className="views">
            <section className={`view home-view ${activeView === "home" ? "is-active" : ""}`}>
              {bootstrap ? (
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
                  onOpenGeneralSettings={() => {
                    setSettingsTab("general");
                    setSettingsOpen(true);
                  }}
                />
              ) : (
                <div className="lsr-loading">Loading workspace...</div>
              )}
            </section>

            <section className={`view snip-view ${activeView === "snip" ? "is-active" : ""}`}>
              {activeView === "snip" && (
                <>
                  <div className="snip-toolbar glass-panel">
                    <div className="toolbar-group">
                      <button
                        type="button"
                        onClick={() => void handleStartRegionSnip()}
                        title="Select a region of the screen to capture"
                        className="button button-primary"
                      >
                        <Scissors className="h-3.5 w-3.5" />
                        New snip
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleFullscreenSnip()}
                        title="Immediately capture the entire primary display"
                        className="button button-glass"
                      >
                        <Monitor className="h-3.5 w-3.5" />
                        Full screen
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleOpenImage()}
                        title="Open an image file from disk"
                        className="button button-glass"
                      >
                        <FolderOpen className="h-3.5 w-3.5" />
                        Open image
                      </button>
                    </div>

                    <div className="toolbar-group">
                      <button
                        type="button"
                        title={`Undo (${modShortcutLabel("Z")})`}
                        aria-label="Undo"
                        disabled={history.past.length === 0}
                        onClick={() => setHistory((h) => undoHistory(h))}
                        className="icon-button"
                      >
                        <Undo2 className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        title={`Redo (${modShortcutLabel("Shift+Z")})`}
                        aria-label="Redo"
                        disabled={history.future.length === 0}
                        onClick={() => setHistory((h) => redoHistory(h))}
                        className="icon-button"
                      >
                        <Redo2 className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        title="Clear annotations"
                        aria-label="Clear annotations"
                        disabled={
                          history.present.annotations.length === 0 && !history.present.cropRect
                        }
                        onClick={() => setHistory((h) => clearAllAnnotations(h))}
                        className="icon-button"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>

                      {sourceImage && (
                        <>
                          <span className="toolbar-divider" />
                          <button
                            type="button"
                            onClick={() => void handleDeleteCapture()}
                            title="Delete this image"
                            className="button button-glass is-danger button-small"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            Delete
                          </button>
                          <button
                            type="button"
                            onClick={handleSaveAs}
                            title="Save as a new image file"
                            className="button button-glass button-small"
                          >
                            <Download className="h-3.5 w-3.5" />
                            Save as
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
                            className="button button-glass button-small"
                          >
                            <Save className="h-3.5 w-3.5" />
                            Save
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleCopyToClipboard()}
                            className="button button-primary button-small"
                          >
                            <Copy className="h-3.5 w-3.5" />
                            Copy
                          </button>
                        </>
                      )}
                    </div>
                  </div>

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
                    style={{
                      cursor: sourceImage
                        ? isPanning
                          ? "grabbing"
                          : spacePressed || activeTool === "select"
                            ? "grab"
                            : "default"
                        : "default",
                    }}
                    className="snip-stage glass-panel lsr-snip-stage"
                  >
                    <span className="stage-ambient stage-ambient-rose" aria-hidden="true" />
                    <span className="stage-ambient stage-ambient-violet" aria-hidden="true" />

                    <div
                      className="stage-topbar"
                      onPointerDown={(e) => e.stopPropagation()}
                    >
                      <div className="document-chip glass-chip">
                        <span className="document-icon">
                          <ImageIcon className="h-4 w-4" />
                        </span>
                        <span className="document-copy">
                          <strong>
                            {sourceImage ? captureMeta?.label ?? "Untitled snip" : "No image open"}
                          </strong>
                          <small>
                            {sourceImage
                              ? `${sourceImage.naturalWidth}×${sourceImage.naturalHeight} · ${
                                  captureMeta?.scale_factor ?? 1
                                }×`
                              : "Snip, open, or drop an image"}
                          </small>
                        </span>
                        {sourceImage && (
                          <span className="pill-tiny">
                            {(bootstrap?.settings.export_format ?? "png").toUpperCase()}
                          </span>
                        )}
                      </div>
                      <div className="stage-top-actions">
                        <button
                          type="button"
                          className="icon-button"
                          title="Fit to stage"
                          aria-label="Fit to stage"
                          disabled={!sourceImage}
                          onClick={() =>
                            sourceImage &&
                            fitToStage(sourceImage.naturalWidth, sourceImage.naturalHeight)
                          }
                        >
                          <Maximize2 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          className="icon-button"
                          title="Open image"
                          aria-label="Open image"
                          onClick={() => void handleOpenImage()}
                        >
                          <FolderOpen className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    {sourceImage ? (
                      <>
                        <canvas
                          ref={canvasRef}
                          onPointerDown={handleCanvasPointerDown}
                          onPointerMove={handleCanvasPointerMove}
                          onPointerUp={handleCanvasPointerUp}
                          style={{ cursor: effectiveCursor }}
                          className="absolute inset-0 z-[1] h-full w-full"
                        />

                        {textInput &&
                          (() => {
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
                                onChange={(e) =>
                                  setTextInput({ ...textInput, value: e.target.value })
                                }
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
                                className="lsr-snip-text-input"
                              />
                            );
                          })()}

                        {activeTool === "crop" && (
                          <div
                            className="lsr-snip-crop-float"
                            onPointerDown={(e) => e.stopPropagation()}
                          >
                            <Crop className="h-3.5 w-3.5" />
                            {cropEditable ? (
                              <>
                                <span className="font-mono">
                                  {cropEditable.width} × {cropEditable.height}
                                </span>
                                <span className="hidden text-slate-400 sm:inline">
                                  Drag corners to resize, drag inside to move
                                </span>
                                <button
                                  type="button"
                                  onClick={cancelCrop}
                                  className="lsr-context-btn"
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  disabled={
                                    cropEditable.width < 10 || cropEditable.height < 10
                                  }
                                  onClick={commitCrop}
                                  className="lsr-context-btn is-primary"
                                >
                                  <Check className="h-3 w-3" />
                                  Apply crop
                                </button>
                              </>
                            ) : (
                              <span>Drag on the image to select a crop area · Enter to apply</span>
                            )}
                          </div>
                        )}
                      </>
                    ) : (
                      <div className="lsr-snip-canvas-holder">
                        <div
                          className="lsr-snip-empty"
                          onPointerDown={(e) => e.stopPropagation()}
                        >
                          <span className="lsr-snip-empty-icon">
                            <Scissors className="h-5 w-5" />
                          </span>
                          <div>
                            <h2>Ready for your next snip</h2>
                            <p className="mt-1.5">
                              Press{" "}
                              <kbd>
                                {formatHotkeyLabel(
                                  bootstrap?.settings.snip_hotkey ?? "Cmd+Option+S",
                                  IS_MAC,
                                )}
                              </kbd>{" "}
                              anywhere, click <strong>New snip</strong>, or open an existing image
                              to start annotating.
                            </p>
                          </div>
                          <div className="lsr-snip-empty-actions">
                            <button
                              type="button"
                              onClick={() => void handleStartRegionSnip()}
                              className="button button-primary"
                            >
                              Snip region
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleOpenImage()}
                              className="button button-glass"
                            >
                              Open image
                            </button>
                          </div>
                        </div>
                      </div>
                    )}

                    {showContextualBar && (
                      <div
                        className="snip-context lsr-snip-context glass-float"
                        onPointerDown={(e) => e.stopPropagation()}
                      >
                        <span className={`lsr-context-label ${editingSelected ? "is-editing" : ""}`}>
                          {editingSelected ? `Editing ${activeToolLabel}` : activeToolLabel}
                        </span>

                        {showColorPicker && (
                          <div className="swatch-row">
                            {COLOR_SWATCHES.map((hex) => (
                              <button
                                key={hex}
                                type="button"
                                aria-label={`Color ${hex}`}
                                onClick={() => handleColorPick(hex)}
                                style={{ "--swatch": hex } as React.CSSProperties}
                                className={`swatch ${displayedColor === hex ? "is-active" : ""}`}
                              />
                            ))}
                          </div>
                        )}

                        {showStrokePicker && (
                          <>
                            <span className="context-divider" />
                            <label className="lsr-context-range">
                              <span>Size</span>
                              <input
                                type="range"
                                min={2}
                                max={14}
                                value={displayedStroke}
                                onChange={(e) => handleStrokeChange(Number(e.target.value))}
                              />
                              <span className="font-mono w-7 text-right">{displayedStroke}px</span>
                            </label>
                          </>
                        )}

                        {editingSelected && (
                          <button
                            type="button"
                            onClick={() => setHistory((h) => deleteSelectedAnnotation(h))}
                            className="lsr-context-btn is-danger"
                          >
                            <Trash2 className="h-3 w-3" />
                            Delete
                          </button>
                        )}

                        {activeTool === "crop" && !cropEditable && (
                          <span className="lsr-context-hint">
                            Drag on the image to select the area to keep
                          </span>
                        )}

                        {activeTool === "crop" && cropEditable && (
                          <>
                            <span className="lsr-context-hint font-mono">
                              {cropEditable.width}×{cropEditable.height}
                            </span>
                            <span className="lsr-context-hint hidden lg:inline">
                              Drag corners to resize · drag inside to move
                            </span>
                            <button
                              type="button"
                              onClick={cancelCrop}
                              className="lsr-context-btn"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              disabled={cropEditable.width < 10 || cropEditable.height < 10}
                              onClick={commitCrop}
                              className="lsr-context-btn is-primary"
                            >
                              <Check className="h-3 w-3" />
                              Apply crop
                            </button>
                          </>
                        )}

                        {history.present.cropRect && activeTool !== "crop" && (
                          <>
                            <span className="context-divider" />
                            <span className="lsr-context-hint font-mono">
                              Crop {history.present.cropRect.width}×
                              {history.present.cropRect.height}
                            </span>
                            <button
                              type="button"
                              onClick={() => setHistory((h) => applyCropRect(h, null))}
                              className="lsr-context-btn"
                            >
                              Reset
                            </button>
                          </>
                        )}
                      </div>
                    )}

                    <div
                      className="snip-dock lsr-snip-dock glass-float"
                      onPointerDown={(e) => e.stopPropagation()}
                    >
                      {TOOLS.map(({ id, label, icon: Icon }, index) => {
                        const active = activeTool === id;
                        const shortLabel = label.split(" (")[0];
                        return (
                          <Fragment key={id}>
                            {(index === 8 || index === 11) && <span className="tool-divider" />}
                            <button
                              type="button"
                              title={label}
                              aria-label={label}
                              aria-pressed={active}
                              data-tooltip={shortLabel}
                              onClick={() => handleToolSelect(id)}
                              className={`tool-button ${active ? "is-active" : ""}`}
                            >
                              <Icon className="h-4 w-4" />
                            </button>
                          </Fragment>
                        );
                      })}
                    </div>

                    {recentCaptures.length > 0 && (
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
                          onClickCapture={(e) => {
                            if (suppressRecentClickRef.current) {
                              e.preventDefault();
                              e.stopPropagation();
                            }
                          }}
                        >
                          {recentCaptures.map((item) => {
                            const active = captureMeta?.id === item.id;
                            return (
                              <div
                                key={item.id}
                                className="lsr-recent-mini-wrap"
                                onContextMenu={(e) => {
                                  e.preventDefault();
                                  setContextMenu({ x: e.clientX, y: e.clientY, target: item });
                                }}
                              >
                                <button
                                  type="button"
                                  title={`${item.label} · ${item.width}×${item.height}`}
                                  onClick={() => selectCapture(item)}
                                  className={`recent-mini ${active ? "is-active" : ""}`}
                                >
                                  <img src={captureUrlForId(item.id)} alt="" />
                                </button>
                                <button
                                  type="button"
                                  title="Delete image"
                                  aria-label={`Delete ${item.label}`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void handleDeleteCapture(item);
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
                    )}

                    {sourceImage && (
                      <div
                        className="zoom-pill lsr-snip-zoom glass-float"
                        onPointerDown={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          aria-label="Zoom out"
                          onClick={() => {
                            const steps = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6];
                            const prev = [...steps].reverse().find((s) => s < zoom - 0.01) ?? 0.15;
                            setZoom(prev);
                          }}
                        >
                          <ZoomOut className="h-3.5 w-3.5" />
                        </button>
                        <span>{Math.round(zoom * 100)}%</span>
                        <button
                          type="button"
                          aria-label="Zoom in"
                          onClick={() => {
                            const steps = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6];
                            const next = steps.find((s) => s > zoom + 0.01) ?? 6;
                            setZoom(next);
                          }}
                        >
                          <ZoomIn className="h-3.5 w-3.5" />
                        </button>
                        <span className="zoom-divider" />
                        <button
                          type="button"
                          className="zoom-fit"
                          onClick={() =>
                            fitToStage(sourceImage.naturalWidth, sourceImage.naturalHeight)
                          }
                        >
                          Fit
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setZoom(1);
                            setPan({ x: 0, y: 0 });
                          }}
                        >
                          100%
                        </button>
                      </div>
                    )}
                  </main>
                </>
              )}
            </section>

            <section className={`view record-view ${activeView === "record" ? "is-active" : ""}`}>
              {bootstrap && (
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
              )}
            </section>

            <section className={`view library-view ${activeView === "library" ? "is-active" : ""}`}>
              {bootstrap && (
                <LibraryWorkspace
                  active={activeView === "library"}
                  settings={bootstrap.settings}
                  displays={bootstrap.displays}
                  encoders={bootstrap.encoders}
                  target={libraryTarget}
                  onToast={showToast}
                  onNewRecording={openNewRecording}
                />
              )}
            </section>
          </main>
        </div>
      </div>

      {isDragOver && (
        <div className="lsr-drop-overlay">
          <div className="lsr-drop-card">
            <strong>Drop image into Snip</strong>
            <span>Supports PNG, JPG, and WebP</span>
          </div>
        </div>
      )}

      {contextMenu && (
        <div
          role="menu"
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            left: Math.max(8, Math.min(contextMenu.x, window.innerWidth - 210)),
            top: Math.max(8, Math.min(contextMenu.y, window.innerHeight - 180)),
          }}
          className="lsr-context-menu"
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
            >
              <FolderOpen className="h-3.5 w-3.5" />
              Open image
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
              >
                <Copy className="h-3.5 w-3.5" />
                Copy image
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setContextMenu(null);
                  handleSave();
                }}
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
              >
                <Download className="h-3.5 w-3.5" />
                Save as…
              </button>
              <div className="lsr-menu-sep" />
            </>
          )}
          <button
            type="button"
            role="menuitem"
            className="is-danger"
            onClick={() => {
              const target = contextMenu.target;
              setContextMenu(null);
              void handleDeleteCapture(target);
            }}
          >
            <Trash2 className="h-3.5 w-3.5" />
            Delete image
          </button>
        </div>
      )}

      <div role="status" className={`lsr-toast ${toast ? "is-visible" : ""}`}>
        {toast}
      </div>

      {savePrompt && (
        <div
          className="lsr-modal-backdrop"
          onPointerDown={(e) => {
            if (e.target === e.currentTarget && !savingImage) setSavePrompt(null);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="save-original-title"
            className="lsr-modal lsr-save-dialog"
          >
            <div className="lsr-modal-header">
              <div className="lsr-modal-heading">
                <span className="lsr-modal-icon">
                  <Save className="h-4 w-4" />
                </span>
                <div>
                  <h2 id="save-original-title">Update original image?</h2>
                  <p className="truncate font-mono" title={savePrompt.path}>
                    {savePrompt.path}
                  </p>
                </div>
              </div>
              <button
                type="button"
                className="lsr-icon-close"
                aria-label="Close"
                disabled={savingImage}
                onClick={() => setSavePrompt(null)}
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="lsr-modal-body">
              <p>
                <strong>Replace original</strong> overwrites this file with your edited image in
                its current format ({exportFormatFromPath(savePrompt.path).toUpperCase()}). This
                cannot be undone.
              </p>
              <p>
                <strong>Save as new copy</strong> keeps the original untouched and asks where to
                save a copy.
              </p>
            </div>
            <div className="lsr-modal-footer">
              <button
                type="button"
                disabled={savingImage}
                onClick={() => setSavePrompt(null)}
                className="button button-glass button-small"
              >
                Cancel
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={savingImage}
                  onClick={() => {
                    setSavePrompt(null);
                    void handleSaveAs();
                  }}
                  className="button button-glass button-small"
                >
                  Save as new copy
                </button>
                <button
                  type="button"
                  disabled={savingImage}
                  onClick={() => void handleReplaceOriginal(savePrompt.path)}
                  className="button button-primary button-small"
                >
                  {savingImage ? "Updating…" : "Replace original"}
                </button>
              </div>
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
  );
}
