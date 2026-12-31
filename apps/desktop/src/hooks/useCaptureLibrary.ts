import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

import { createInitialHistory } from "../annotationReducer";
import {
  MAX_RECENT_CAPTURES,
  captureUrlForId,
  exportFormatFromPath,
  fileNameFromPath,
  formatInvokeError,
  type WorkspaceView,
} from "../components/snip/constants";
import {
  exportFlattenedImageBytes,
  exportFlattenedPngBytes,
} from "../renderExport";
import type {
  AnnotationHistoryState,
  BootstrapState,
  CaptureLibraryState,
  CaptureMeta,
  ImageExportFormat,
} from "../types";

export interface UseCaptureLibraryParams {
  bootstrap: BootstrapState | null;
  sourceImage: HTMLImageElement | null;
  setSourceImage: React.Dispatch<React.SetStateAction<HTMLImageElement | null>>;
  history: AnnotationHistoryState;
  historyRef: React.MutableRefObject<AnnotationHistoryState>;
  setHistory: React.Dispatch<React.SetStateAction<AnnotationHistoryState>>;
  setActiveView: React.Dispatch<React.SetStateAction<WorkspaceView>>;
  setToolOptionsOpen: React.Dispatch<React.SetStateAction<boolean>>;
  resetCanvasTransientState: () => void;
  scheduleFitForImage: (captureId: string, imgW: number, imgH: number) => void;
  showToast: (msg: string) => void;
}

export function useCaptureLibrary({
  bootstrap,
  sourceImage,
  setSourceImage,
  history,
  historyRef,
  setHistory,
  setActiveView,
  setToolOptionsOpen,
  resetCanvasTransientState,
  scheduleFitForImage,
  showToast,
}: UseCaptureLibraryParams) {
  const [captureMeta, setCaptureMeta] = useState<CaptureMeta | null>(null);
  const [recentCaptures, setRecentCaptures] = useState<CaptureMeta[]>([]);
  const [savePrompt, setSavePrompt] = useState<{ path: string } | null>(null);
  const [savingImage, setSavingImage] = useState(false);

  const historiesByIdRef = useRef<Map<string, AnnotationHistoryState>>(new Map());
  const sourcePathsByIdRef = useRef<Map<string, string>>(new Map());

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
        resetCanvasTransientState();
        setToolOptionsOpen(false);
        scheduleFitForImage(meta.id, img.naturalWidth, img.naturalHeight);
        if (revokeAfterLoad) URL.revokeObjectURL(url);
      };
      img.src = url;
    },
    [
      historyRef,
      resetCanvasTransientState,
      scheduleFitForImage,
      setHistory,
      setSourceImage,
      setToolOptionsOpen,
    ],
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
        resetCanvasTransientState();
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
    [captureMeta, loadImageFromUrl, resetCanvasTransientState, setHistory, setSourceImage, showToast],
  );

  const handleOpenImage = useCallback(async () => {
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
  }, [selectCapture, setActiveView, showToast]);

  const handleStartRegionSnip = useCallback(async () => {
    try {
      await invoke("start_region_snip");
    } catch (err) {
      showToast(formatInvokeError(err, "Region snip failed"));
    }
  }, [showToast]);

  const handleFullscreenSnip = useCallback(async () => {
    try {
      await invoke("capture_fullscreen_snip", { displayId: null });
    } catch (err) {
      showToast(formatInvokeError(err, "Fullscreen snip failed"));
    }
  }, [showToast]);

  const hasSourcePath = Boolean(
    captureMeta?.source_path ||
      (captureMeta && sourcePathsByIdRef.current.get(captureMeta.id)),
  );

  return {
    captureMeta,
    recentCaptures,
    setRecentCaptures,
    savePrompt,
    setSavePrompt,
    savingImage,
    hasSourcePath,
    selectCapture,
    handleCopyToClipboard,
    handleSaveAs,
    handleReplaceOriginal,
    handleSave,
    handleDeleteCapture,
    handleOpenImage,
    handleStartRegionSnip,
    handleFullscreenSnip,
  };
}
