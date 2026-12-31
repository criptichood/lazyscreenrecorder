import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";

import { applySettingsAppearance, watchSystemTheme } from "../appearance";
import type { SettingsTab } from "../components/AppSidebar";
import { formatInvokeError, type WorkspaceView } from "../components/snip/constants";
import { subscribeTauriEvent } from "../platform";
import type { AppSettings, BootstrapState, CaptureMeta } from "../types";

export interface UseStudioEventsParams {
  bootstrap: BootstrapState | null;
  setBootstrap: React.Dispatch<React.SetStateAction<BootstrapState | null>>;
  selectCapture: (meta: CaptureMeta) => void;
  setRecentCaptures: React.Dispatch<React.SetStateAction<CaptureMeta[]>>;
  setActiveView: React.Dispatch<React.SetStateAction<WorkspaceView>>;
  openSettings: (tab: SettingsTab) => void;
  showToast: (msg: string) => void;
}

export function useStudioEvents({
  bootstrap,
  setBootstrap,
  selectCapture,
  setRecentCaptures,
  setActiveView,
  openSettings,
  showToast,
}: UseStudioEventsParams) {
  const [isDragOver, setIsDragOver] = useState(false);
  const [quickRecordRequest, setQuickRecordRequest] = useState(0);

  const dropHandlerRef = useRef<(paths: string[]) => void>(() => {});
  const didBootstrapRef = useRef(false);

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
  }, [selectCapture, setBootstrap, setRecentCaptures, showToast]);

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
  }, [openSettings, selectCapture, setActiveView, showToast]);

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
  }, [selectCapture, setActiveView, showToast]);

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
    const theme = bootstrap?.settings.theme ?? "dark";
    const accent = bootstrap?.settings.accent ?? "rose";
    applySettingsAppearance({ theme, accent });
    if (theme !== "system") return;
    return watchSystemTheme(() => applySettingsAppearance({ theme, accent }));
  }, [bootstrap?.settings.theme, bootstrap?.settings.accent]);

  const handleSaveSettings = useCallback(
    async (next: AppSettings) => {
      const saved = await invoke<AppSettings>("save_settings", { settings: next });
      const warning = await invoke<string | null>("get_hotkey_warning").catch(() => null);
      setBootstrap((b) => (b ? { ...b, settings: saved, hotkey_warning: warning } : b));
      showToast(
        warning
          ? "Settings saved · Some shortcuts could not be registered"
          : "Settings saved",
      );
    },
    [setBootstrap, showToast],
  );

  const handleSaveAppearance = useCallback(
    async (next: AppSettings) => {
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
    },
    [refreshBootstrap, setBootstrap, showToast],
  );

  const clearQuickRecordRequest = useCallback(() => {
    setQuickRecordRequest(0);
  }, []);

  return {
    isDragOver,
    quickRecordRequest,
    clearQuickRecordRequest,
    refreshBootstrap,
    handleSaveSettings,
    handleSaveAppearance,
  };
}
