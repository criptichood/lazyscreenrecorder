import { useCallback, useEffect, useRef, useState } from "react";

import {
  applyCropRect,
  clearAllAnnotations,
  createInitialHistory,
  deleteSelectedAnnotation,
  redoHistory,
  undoHistory,
  updateAnnotation,
} from "../annotationReducer";
import { useCaptureLibrary } from "../hooks/useCaptureLibrary";
import { useMcpRail } from "../hooks/useMcpRail";
import { useSnipCanvas } from "../hooks/useSnipCanvas";
import { useStudioEvents } from "../hooks/useStudioEvents";
import type {
  AnnotationHistoryState,
  BootstrapState,
  CaptureMeta,
  CompletedRecording,
  ToolId,
} from "../types";
import { AppSidebar, type SettingsTab } from "./AppSidebar";
import { ErrorBoundary } from "./ErrorBoundary";
import { HomeWorkspace } from "./HomeWorkspace";
import { LibraryWorkspace, type LibraryTarget } from "./LibraryWorkspace";
import { McpApprovalDialog } from "./McpApprovalDialog";
import { RecorderPanel } from "./RecorderPanel";
import { SettingsView } from "./SettingsView";
import { SnipOverlays } from "./snip/SnipOverlays";
import { SnipStage } from "./snip/SnipStage";
import { SnipToolbar } from "./snip/SnipToolbar";
import { StudioHeader } from "./snip/StudioHeader";
import {
  COLORABLE_TOOLS,
  STROKABLE_TOOLS,
  TOOLS,
  type WorkspaceView,
} from "./snip/constants";

export function AnnotationStudio() {
  const [activeView, setActiveView] = useState<WorkspaceView>("home");
  const [libraryTarget, setLibraryTarget] = useState<LibraryTarget | null>(null);
  const [recordOptionsRequest, setRecordOptionsRequest] = useState(0);
  const [bootstrap, setBootstrap] = useState<BootstrapState | null>(null);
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
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    target: CaptureMeta;
  } | null>(null);

  const historyRef = useRef<AnnotationHistoryState>(history);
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

  const mcpRail = useMcpRail();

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

  const captures = useCaptureLibrary({
    bootstrap,
    sourceImage,
    setSourceImage,
    history,
    historyRef,
    setHistory,
    setActiveView,
    setToolOptionsOpen,
    resetCanvasTransientState: canvas.resetTransientState,
    scheduleFitForImage: canvas.scheduleFitForImage,
    showToast,
  });

  const studio = useStudioEvents({
    bootstrap,
    setBootstrap,
    selectCapture: captures.selectCapture,
    setRecentCaptures: captures.setRecentCaptures,
    setActiveView,
    openSettings,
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

  // Focus-aware keyboard shortcuts + Spacebar pan hold
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditingText =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.isContentEditable;

      if (isEditingText) return;
      if (captures.savePrompt || settingsOpen) return;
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
        void captures.handleCopyToClipboard();
      } else if (mod && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (e.shiftKey) {
          void captures.handleSaveAs();
        } else {
          captures.handleSave();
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
    captures.handleCopyToClipboard,
    captures.handleSave,
    captures.handleSaveAs,
    captures.savePrompt,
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

  const selectedAnnotation =
    activeTool === "select" && history.selectedId
      ? history.present.annotations.find((a) => a.id === history.selectedId) ?? null
      : null;
  const editingSelected = selectedAnnotation !== null;
  const targetToolKind: ToolId = selectedAnnotation ? selectedAnnotation.kind : activeTool;
  const showColorPicker =
    activeView === "snip" && sourceImage !== null && COLORABLE_TOOLS.has(targetToolKind);
  const showStrokePicker =
    activeView === "snip" && sourceImage !== null && STROKABLE_TOOLS.has(targetToolKind);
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
            onRefreshBootstrap={() => void studio.refreshBootstrap()}
            onOpenSettings={openSettings}
          />

          <main className="views">
            <section className={`view home-view ${activeView === "home" ? "is-active" : ""}`}>
              {bootstrap ? (
                <HomeWorkspace
                  active={activeView === "home"}
                  bootstrap={bootstrap}
                  recentCaptures={captures.recentCaptures}
                  onNewSnip={() => void captures.handleStartRegionSnip()}
                  onFullscreenSnip={() => void captures.handleFullscreenSnip()}
                  onOpenImage={() => void captures.handleOpenImage()}
                  onOpenCapture={(meta) => {
                    setActiveView("snip");
                    captures.selectCapture(meta);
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
                    hasSourcePath={captures.hasSourcePath}
                    savingImage={captures.savingImage}
                    onStartRegionSnip={() => void captures.handleStartRegionSnip()}
                    onFullscreenSnip={() => void captures.handleFullscreenSnip()}
                    onOpenImage={() => void captures.handleOpenImage()}
                    onUndo={() => setHistory((h) => undoHistory(h))}
                    onRedo={() => setHistory((h) => redoHistory(h))}
                    onClear={() => setHistory((h) => clearAllAnnotations(h))}
                    onDelete={() => void captures.handleDeleteCapture()}
                    onSaveAs={() => void captures.handleSaveAs()}
                    onSave={captures.handleSave}
                    onCopy={() => void captures.handleCopyToClipboard()}
                  />

                  <SnipStage
                    active={activeView === "snip"}
                    sourceImage={sourceImage}
                    captureMeta={captures.captureMeta}
                    recentCaptures={captures.recentCaptures}
                    exportFormat={bootstrap?.settings.export_format ?? "png"}
                    snipHotkey={bootstrap?.settings.snip_hotkey ?? "Cmd+Option+S"}
                    activeTool={activeTool}
                    activeToolLabel={activeToolLabel}
                    editingSelected={editingSelected}
                    showContextualBar={showContextualBar}
                    showColorPicker={showColorPicker}
                    showStrokePicker={showStrokePicker}
                    displayedColor={displayedColor}
                    displayedStroke={displayedStroke}
                    cropEditable={cropEditable}
                    appliedCropRect={history.present.cropRect}
                    stageRef={canvas.stageRef}
                    canvasRef={canvas.canvasRef}
                    textInputRef={canvas.textInputRef}
                    stageSize={canvas.stageSize}
                    zoom={canvas.zoom}
                    pan={canvas.pan}
                    isPanning={canvas.isPanning}
                    spacePressed={canvas.spacePressed}
                    effectiveCursor={canvas.effectiveCursor}
                    textInput={canvas.textInput}
                    onSetTextInput={canvas.setTextInput}
                    onCommitTextInput={canvas.commitTextInput}
                    onStagePointerDown={canvas.handleStagePointerDown}
                    onStagePointerMove={canvas.handleStagePointerMove}
                    onStagePointerUp={canvas.handleStagePointerUp}
                    onCanvasPointerDown={canvas.handleCanvasPointerDown}
                    onCanvasPointerMove={canvas.handleCanvasPointerMove}
                    onCanvasPointerUp={canvas.handleCanvasPointerUp}
                    onContextMenu={setContextMenu}
                    onFitToStage={canvas.fitToStage}
                    onZoomChange={canvas.setZoom}
                    onActualSize={() => {
                      canvas.setZoom(1);
                      canvas.setPan({ x: 0, y: 0 });
                    }}
                    onOpenImage={() => void captures.handleOpenImage()}
                    onStartRegionSnip={() => void captures.handleStartRegionSnip()}
                    onSelectTool={handleToolSelect}
                    onColorPick={handleColorPick}
                    onStrokeChange={handleStrokeChange}
                    onDeleteSelected={() => setHistory((h) => deleteSelectedAnnotation(h))}
                    onCancelCrop={canvas.cancelCrop}
                    onCommitCrop={canvas.commitCrop}
                    onResetCrop={() => setHistory((h) => applyCropRect(h, null))}
                    onSelectCapture={captures.selectCapture}
                    onDeleteCapture={(item) => void captures.handleDeleteCapture(item)}
                  />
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
                    onUpdateSettings={studio.handleSaveSettings}
                    onToast={showToast}
                    quickRecordRequest={studio.quickRecordRequest}
                    onQuickRecordConsumed={studio.clearQuickRecordRequest}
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
                  onSave={studio.handleSaveSettings}
                  onSaveAppearance={studio.handleSaveAppearance}
                />
              )}
            </section>
          </main>
        </div>
      </div>

      <SnipOverlays
        isDragOver={studio.isDragOver}
        contextMenu={contextMenu}
        activeCaptureId={captures.captureMeta?.id ?? null}
        hasSourceImage={sourceImage !== null}
        toast={toast}
        savePrompt={captures.savePrompt}
        savingImage={captures.savingImage}
        onCloseContextMenu={() => setContextMenu(null)}
        onSelectCapture={captures.selectCapture}
        onCopy={() => void captures.handleCopyToClipboard()}
        onSave={captures.handleSave}
        onSaveAs={() => void captures.handleSaveAs()}
        onDeleteCapture={(target) => void captures.handleDeleteCapture(target)}
        onCloseSavePrompt={() => captures.setSavePrompt(null)}
        onReplaceOriginal={(path) => void captures.handleReplaceOriginal(path)}
      />

      <McpApprovalDialog onToast={showToast} />
    </div>
  );
}
