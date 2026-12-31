import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  Check,
  Crop,
  FolderOpen,
  Image as ImageIcon,
  Maximize2,
  Scissors,
} from "lucide-react";

import {
  applyCropRect,
  clearAllAnnotations,
  createInitialHistory,
  deleteSelectedAnnotation,
  redoHistory,
  undoHistory,
  updateAnnotation,
} from "../annotationReducer";
import { applySettingsAppearance, watchSystemTheme } from "../appearance";
import { formatHotkeyLabel } from "../hotkey";
import { useMcpRail } from "../hooks/useMcpRail";
import { useSnipCanvas } from "../hooks/useSnipCanvas";
import { subscribeTauriEvent } from "../platform";
import {
  computeStageLayout,
  exportFlattenedImageBytes,
  exportFlattenedPngBytes,
} from "../renderExport";
import type {
  AnnotationHistoryState,
  AppSettings,
  BootstrapState,
  CaptureLibraryState,
  CaptureMeta,
  CompletedRecording,
  ImageExportFormat,
  ToolId,
} from "../types";
import { AppSidebar, type SettingsTab } from "./AppSidebar";
import { ErrorBoundary } from "./ErrorBoundary";
import { HomeWorkspace } from "./HomeWorkspace";
import { LibraryWorkspace, type LibraryTarget } from "./LibraryWorkspace";
import { McpApprovalDialog } from "./McpApprovalDialog";
import { RecorderPanel } from "./RecorderPanel";
import { SettingsView } from "./SettingsView";
import { RecentSnipsShelf } from "./snip/RecentSnipsShelf";
import { SnipContextBar } from "./snip/SnipContextBar";
import { SnipOverlays } from "./snip/SnipOverlays";
import { SnipToolDock } from "./snip/SnipToolDock";
import { SnipToolbar } from "./snip/SnipToolbar";
import { SnipZoomPill } from "./snip/SnipZoomPill";
import { StudioHeader } from "./snip/StudioHeader";
import {
  COLORABLE_TOOLS,
  IS_MAC,
  MAX_RECENT_CAPTURES,
  STROKABLE_TOOLS,
  TOOLS,
  captureUrlForId,
  exportFormatFromPath,
  fileNameFromPath,
  formatInvokeError,
  type WorkspaceView,
} from "./snip/constants";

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
  const [activeTool, setActiveTool] = useState<ToolId>("select");
  const [toolOptionsOpen, setToolOptionsOpen] = useState(false);
  const [activeColor, setActiveColor] = useState<string>("#e11d48");
  const [strokeWidth, setStrokeWidth] = useState<number>(4);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("general");
  const settingsOpen = activeView === "settings";
  const openSettings = useCallback((tab: SettingsTab) => {
    setSettingsTab(tab);
    setActiveView("settings");
  }, []);
  const [toast, setToast] = useState<string | null>(null);
  const [savePrompt, setSavePrompt] = useState<{ path: string } | null>(null);
  const [savingImage, setSavingImage] = useState(false);
  const [quickRecordRequest, setQuickRecordRequest] = useState(0);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    target: CaptureMeta;
  } | null>(null);

  const mcpRail = useMcpRail();

  const historiesByIdRef = useRef<Map<string, AnnotationHistoryState>>(new Map());
  const sourcePathsByIdRef = useRef<Map<string, string>>(new Map());
  const historyRef = useRef<AnnotationHistoryState>(history);
  const dropHandlerRef = useRef<(paths: string[]) => void>(() => {});
  const toastTimerRef = useRef<number | null>(null);

  historyRef.current = history;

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

  const canvas = useSnipCanvas({
    active: activeView === "snip",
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
  });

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
        canvas.resetTransientState();
        setToolOptionsOpen(false);
        canvas.scheduleFitForImage(meta.id, img.naturalWidth, img.naturalHeight);
        if (revokeAfterLoad) URL.revokeObjectURL(url);
      };
      img.src = url;
    },
    [canvas.resetTransientState, canvas.scheduleFitForImage],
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
      openSettings("general");
    });

    const unlistenOpenMcpSettings = subscribeTauriEvent("open-mcp-settings-request", () => {
      openSettings("mcp");
    });

    return () => {
      unlistenSnip();
      unlistenToast();
      unlistenQuickRecord();
      unlistenOpenSettings();
      unlistenOpenMcpSettings();
    };
  }, [openSettings, selectCapture, showToast]);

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

  const handleDeleteCapture = useCallback(
    async (target?: CaptureMeta | null) => {
      const meta = target ?? captureMeta;
      if (!meta) return;
      const deletingCurrent = captureMeta?.id === meta.id;
      const clearEditor = () => {
        setSourceImage(null);
        setCaptureMeta(null);
        setHistory(createInitialHistory());
        canvas.resetTransientState();
        setSavePrompt(null);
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
    [canvas.resetTransientState, captureMeta, loadImageFromUrl, showToast],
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
        canvas.setSpacePressed(true);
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
        if (canvas.draftCrop || historyRef.current.present.cropRect) {
          e.preventDefault();
          canvas.commitCrop();
        }
      } else if (e.key === "Escape" && activeTool === "crop") {
        e.preventDefault();
        canvas.cancelCrop();
      } else if (e.key === "Backspace" || e.key === "Delete") {
        setHistory((h) => deleteSelectedAnnotation(h));
      } else if (e.key.toLowerCase() === "v" && !mod) {
        setActiveTool("select");
      } else if (e.key === "0" && mod && sourceImage) {
        e.preventDefault();
        canvas.fitToStage(sourceImage.naturalWidth, sourceImage.naturalHeight);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") {
        canvas.setSpacePressed(false);
      }
    };

    const onBlur = () => {
      canvas.setSpacePressed(false);
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [
    activeTool,
    activeView,
    canvas.cancelCrop,
    canvas.commitCrop,
    canvas.draftCrop,
    canvas.fitToStage,
    canvas.setSpacePressed,
    handleCopyToClipboard,
    handleSave,
    handleSaveAs,
    savePrompt,
    settingsOpen,
    sourceImage,
  ]);

  const handleToolSelect = (id: ToolId) => {
    setActiveTool(id);
    setToolOptionsOpen(true);
    canvas.setHoverCursor(id === "select" ? "grab" : "crosshair");
    if (id !== "crop") {
      canvas.clearDraftCrop();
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

  const handleSaveAppearance = async (next: AppSettings) => {
    applySettingsAppearance(next);
    setBootstrap((b) => (b ? { ...b, settings: next } : b));
    try {
      const saved = await invoke<AppSettings>("save_settings", { settings: next });
      applySettingsAppearance(saved);
      setBootstrap((b) => (b ? { ...b, settings: saved } : b));
    } catch (err) {
      showToast(formatInvokeError(err, "Could not save appearance"));
      await refreshBootstrap();
    }
  };

  useEffect(() => {
    const theme = bootstrap?.settings.theme ?? "dark";
    const accent = bootstrap?.settings.accent ?? "rose";
    applySettingsAppearance({ theme, accent });
    if (theme !== "system") return;
    return watchSystemTheme(() => applySettingsAppearance({ theme, accent }));
  }, [bootstrap?.settings.theme, bootstrap?.settings.accent]);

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
  const cropEditable =
    canvas.draftCrop ?? (activeTool === "crop" ? history.present.cropRect : null);
  const showContextualBar =
    activeView === "snip" &&
    sourceImage !== null &&
    ((toolOptionsOpen && (showColorPicker || showStrokePicker)) ||
      editingSelected ||
      activeTool === "crop" ||
      canvas.draftCrop !== null ||
      history.present.cropRect !== null);
  const displayedColor = selectedAnnotation ? selectedAnnotation.color : activeColor;
  const displayedStroke = selectedAnnotation ? selectedAnnotation.strokeWidth : strokeWidth;
  const activeToolLabel =
    TOOLS.find((t) => t.id === targetToolKind)?.label.split(" (")[0] ?? "Tool";
  const hasSourcePath = Boolean(
    captureMeta?.source_path ||
      (captureMeta && sourcePathsByIdRef.current.get(captureMeta.id)),
  );

  return (
    <div className="lsr-studio">
      <div className="ambient" aria-hidden="true">
        <span className="orb orb-rose" />
        <span className="orb orb-violet" />
        <span className="orb orb-blue" />
        <span className="ambient-grain" />
      </div>

      <div className="app-shell">
        <AppSidebar
          mode={activeView === "settings" ? "settings" : "workspace"}
          activeView={activeView}
          activeSettingsTab={settingsTab}
          mcpRail={mcpRail}
          onSelectView={(view) => setActiveView(view)}
          onOpenSettings={openSettings}
          onSelectSettingsTab={setSettingsTab}
          onHome={() => setActiveView("home")}
        />

        <div className="workspace">
          <StudioHeader
            activeView={activeView}
            settingsTab={settingsTab}
            bootstrap={bootstrap}
            onRefreshBootstrap={() => void refreshBootstrap()}
            onOpenSettings={openSettings}
          />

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
                  onOpenGeneralSettings={() => openSettings("general")}
                />
              ) : (
                <div className="lsr-loading">Loading workspace...</div>
              )}
            </section>

            <section className={`view snip-view ${activeView === "snip" ? "is-active" : ""}`}>
              {activeView === "snip" && (
                <>
                  <SnipToolbar
                    hasImage={sourceImage !== null}
                    canUndo={history.past.length > 0}
                    canRedo={history.future.length > 0}
                    canClear={
                      history.present.annotations.length > 0 || Boolean(history.present.cropRect)
                    }
                    hasSourcePath={hasSourcePath}
                    savingImage={savingImage}
                    onStartRegionSnip={() => void handleStartRegionSnip()}
                    onFullscreenSnip={() => void handleFullscreenSnip()}
                    onOpenImage={() => void handleOpenImage()}
                    onUndo={() => setHistory((h) => undoHistory(h))}
                    onRedo={() => setHistory((h) => redoHistory(h))}
                    onClear={() => setHistory((h) => clearAllAnnotations(h))}
                    onDelete={() => void handleDeleteCapture()}
                    onSaveAs={() => void handleSaveAs()}
                    onSave={handleSave}
                    onCopy={() => void handleCopyToClipboard()}
                  />

                  <main
                    ref={canvas.stageRef}
                    onPointerDown={canvas.handleStagePointerDown}
                    onPointerMove={canvas.handleStagePointerMove}
                    onPointerUp={canvas.handleStagePointerUp}
                    onContextMenu={(e) => {
                      if (!sourceImage || !captureMeta) return;
                      e.preventDefault();
                      setContextMenu({ x: e.clientX, y: e.clientY, target: captureMeta });
                    }}
                    style={{
                      cursor: sourceImage
                        ? canvas.isPanning
                          ? "grabbing"
                          : canvas.spacePressed || activeTool === "select"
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
                            canvas.fitToStage(sourceImage.naturalWidth, sourceImage.naturalHeight)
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
                          ref={canvas.canvasRef}
                          onPointerDown={canvas.handleCanvasPointerDown}
                          onPointerMove={canvas.handleCanvasPointerMove}
                          onPointerUp={canvas.handleCanvasPointerUp}
                          style={{ cursor: canvas.effectiveCursor }}
                          className="absolute inset-0 z-[1] h-full w-full"
                        />

                        {canvas.textInput &&
                          (() => {
                            const layout = computeStageLayout(
                              canvas.stageSize.width,
                              canvas.stageSize.height,
                              sourceImage.naturalWidth,
                              sourceImage.naturalHeight,
                              canvas.zoom,
                              canvas.pan,
                              window.devicePixelRatio || 1,
                            );
                            const currentText = canvas.textInput;
                            return (
                              <input
                                ref={canvas.textInputRef}
                                type="text"
                                autoFocus
                                placeholder="Type callout, Enter to place…"
                                value={currentText.value}
                                onChange={(e) =>
                                  canvas.setTextInput({ ...currentText, value: e.target.value })
                                }
                                onPointerDown={(e) => e.stopPropagation()}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") {
                                    e.preventDefault();
                                    e.currentTarget.blur();
                                  }
                                  if (e.key === "Escape") canvas.setTextInput(null);
                                }}
                                onBlur={canvas.commitTextInput}
                                style={{
                                  left: layout.originX + currentText.at.x * canvas.zoom,
                                  top: layout.originY + currentText.at.y * canvas.zoom,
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
                                  onClick={canvas.cancelCrop}
                                  className="lsr-context-btn"
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  disabled={
                                    cropEditable.width < 10 || cropEditable.height < 10
                                  }
                                  onClick={canvas.commitCrop}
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
                      <SnipContextBar
                        activeTool={activeTool}
                        activeToolLabel={activeToolLabel}
                        editingSelected={editingSelected}
                        showColorPicker={showColorPicker}
                        showStrokePicker={showStrokePicker}
                        displayedColor={displayedColor}
                        displayedStroke={displayedStroke}
                        cropEditable={cropEditable}
                        appliedCropRect={history.present.cropRect}
                        onColorPick={handleColorPick}
                        onStrokeChange={handleStrokeChange}
                        onDeleteSelected={() => setHistory((h) => deleteSelectedAnnotation(h))}
                        onCancelCrop={canvas.cancelCrop}
                        onCommitCrop={canvas.commitCrop}
                        onResetCrop={() => setHistory((h) => applyCropRect(h, null))}
                      />
                    )}

                    <SnipToolDock
                      activeTool={activeTool}
                      onSelectTool={handleToolSelect}
                    />

                    <RecentSnipsShelf
                      active={activeView === "snip"}
                      recentCaptures={recentCaptures}
                      activeCaptureId={captureMeta?.id ?? null}
                      onSelectCapture={selectCapture}
                      onDeleteCapture={(item) => void handleDeleteCapture(item)}
                      onContextMenu={setContextMenu}
                    />

                    {sourceImage && (
                      <SnipZoomPill
                        zoom={canvas.zoom}
                        onZoomChange={canvas.setZoom}
                        onFit={() =>
                          canvas.fitToStage(sourceImage.naturalWidth, sourceImage.naturalHeight)
                        }
                        onActualSize={() => {
                          canvas.setZoom(1);
                          canvas.setPan({ x: 0, y: 0 });
                        }}
                      />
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

            <section
              className={`view settings-view ${activeView === "settings" ? "is-active" : ""}`}
            >
              {bootstrap && (
                <SettingsView
                  tab={settingsTab}
                  appVersion={bootstrap.app_version}
                  settings={bootstrap.settings}
                  onSave={handleSaveSettings}
                  onSaveAppearance={handleSaveAppearance}
                />
              )}
            </section>
          </main>
        </div>
      </div>

      <SnipOverlays
        isDragOver={isDragOver}
        contextMenu={contextMenu}
        activeCaptureId={captureMeta?.id ?? null}
        hasSourceImage={sourceImage !== null}
        toast={toast}
        savePrompt={savePrompt}
        savingImage={savingImage}
        onCloseContextMenu={() => setContextMenu(null)}
        onSelectCapture={selectCapture}
        onCopy={() => void handleCopyToClipboard()}
        onSave={handleSave}
        onSaveAs={() => void handleSaveAs()}
        onDeleteCapture={(target) => void handleDeleteCapture(target)}
        onCloseSavePrompt={() => setSavePrompt(null)}
        onReplaceOriginal={(path) => void handleReplaceOriginal(path)}
      />

      <McpApprovalDialog onToast={showToast} />
    </div>
  );
}
