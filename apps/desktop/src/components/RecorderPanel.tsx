import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  Columns2,
  Cpu,
  Crop,
  Eye,
  FileAudio,
  FolderOpen,
  Mic,
  Monitor,
  Pause,
  Play,
  RefreshCw,
  Save,
  Smartphone,
  Square,
  Trash2,
  Video,
  Volume2,
} from "lucide-react";

import type {
  AppSettings,
  AudioInputDevice,
  CompletedRecording,
  DisplayInfo,
  DualExportResult,
  EncoderCapability,
  FramingMode,
  MicMonitorSample,
  OrphanedRecording,
  QualityPreset,
  RecordingConfig,
  RecordingTelemetry,
  Rect,
  VideoCompressionTier,
} from "../types";
import type { VideoMotion } from "../videoMotion";
import { CustomSelect } from "./CustomSelect";
import { ToggleSwitch } from "./ToggleSwitch";
import { VideoPlayer } from "./VideoPlayer";

function modeBadgeForFilename(name: string): { label: string; cls: string } {
  if (name.includes("portrait") || name.includes("mobile")) {
    return { label: "Portrait", cls: "bg-rose-500/15 text-rose-400" };
  }
  if (name.includes("dual")) {
    return { label: "Dual", cls: "bg-violet-500/15 text-violet-400" };
  }
  if (name.includes("region")) {
    return { label: "Region", cls: "bg-sky-500/15 text-sky-400" };
  }
  if (name.includes("landscape") || name.includes("desktop")) {
    return { label: "Landscape", cls: "bg-emerald-500/15 text-emerald-400" };
  }
  return { label: "Video", cls: "bg-slate-500/15 text-slate-400" };
}

const COMPRESSION_TIERS: Record<
  VideoCompressionTier,
  { label: string; factor: number; rateLabel: string }
> = {
  compact: { label: "Compact", factor: 0.5, rateLabel: "~3–6 MB/min" },
  balanced: { label: "Balanced", factor: 1.0, rateLabel: "~6–14 MB/min" },
  high: { label: "High", factor: 1.6, rateLabel: "~14–28 MB/min" },
};

interface RecorderPanelProps {
  displays: DisplayInfo[];
  encoders: EncoderCapability[];
  settings: AppSettings;
  onUpdateSettings: (next: AppSettings) => Promise<void>;
  onToast: (msg: string) => void;
}

function formatDuration(ms: number): string {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function RecorderPanel({
  displays,
  encoders,
  settings,
  onUpdateSettings,
  onToast,
}: RecorderPanelProps) {
  const [selectedDisplayId, setSelectedDisplayId] = useState<number>(() => {
    if (
      settings.selected_display_id &&
      displays.some((d) => d.id === settings.selected_display_id)
    ) {
      return settings.selected_display_id;
    }
    return displays.find((d) => d.is_primary)?.id ?? displays[0]?.id ?? 0;
  });
  const [framingMode, setFramingMode] = useState<FramingMode>("desktop16x9");
  const [presets, setPresets] = useState<QualityPreset[]>([]);
  const [selectedPresetId, setSelectedPresetId] = useState<QualityPreset["id"]>("you_tube1080p");
  const [fps, setFps] = useState<number>(60);
  const [mics, setMics] = useState<AudioInputDevice[]>([]);
  const [captureMic, setCaptureMic] = useState<boolean>(true);
  const [selectedMicId, setSelectedMicId] = useState<string>(
    settings.selected_mic_device_id ?? "",
  );
  const [micGain, setMicGain] = useState<number>(1.0);
  const [voiceLimiter, setVoiceLimiter] = useState<boolean>(true);
  const [micMonitorSample, setMicMonitorSample] = useState<MicMonitorSample>({
    level: 0,
    db: -60,
  });
  const [captureSystemAudio, setCaptureSystemAudio] = useState<boolean>(true);
  const [showCursor, setShowCursor] = useState<boolean>(settings.show_cursor);
  const [useCountdown, setUseCountdown] = useState<boolean>(settings.countdown_seconds > 0);
  const [countdownLeft, setCountdownLeft] = useState<number | null>(null);
  const [telemetry, setTelemetry] = useState<RecordingTelemetry | null>(null);
  const [completed, setCompleted] = useState<CompletedRecording | null>(null);
  const [orphans, setOrphans] = useState<OrphanedRecording[]>([]);
  const [savedRecordings, setSavedRecordings] = useState<OrphanedRecording[]>([]);
  const [libraryTab, setLibraryTab] = useState<"staged" | "saved">("staged");
  const [previewingItem, setPreviewingItem] = useState<{
    filename: string;
    path: string;
    size_bytes: number;
    isStaged: boolean;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [finalizing, setFinalizing] = useState(false);
  const [exportingDual, setExportingDual] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const [mobileOffsetRatio, setMobileOffsetRatio] = useState<number>(0);
  const [customRegion, setCustomRegion] = useState<Rect | null>(null);
  const [autoStartTrigger, setAutoStartTrigger] = useState(0);
  const pendingAutoStartRef = useRef<{ rect: Rect; offsetRatio?: number } | null>(null);
  const [compressionTier, setCompressionTier] = useState<VideoCompressionTier>("balanced");
  const [previewNonce, setPreviewNonce] = useState<number>(0);
  const [previewMotion, setPreviewMotion] = useState<VideoMotion | null>(null);

  const refreshMics = useCallback(async () => {
    try {
      const list = await invoke<AudioInputDevice[]>("list_audio_inputs");
      setMics(list);
      if (!selectedMicId && list.length > 0) {
        const def = list.find((m) => m.is_default) ?? list[0];
        setSelectedMicId(def.id);
      }
    } catch {
      setMics([]);
    }
  }, [selectedMicId]);

  const refreshOrphans = useCallback(async () => {
    try {
      const [staged, saved] = await Promise.all([
        invoke<OrphanedRecording[]>("list_orphaned_recordings").catch(() => []),
        invoke<OrphanedRecording[]>("list_saved_recordings").catch(() => []),
      ]);
      setOrphans(staged);
      setSavedRecordings(saved);
      if (staged.length === 0 && saved.length > 0) {
        setLibraryTab("saved");
      }
    } catch {
      setOrphans([]);
    }
  }, []);

  useEffect(() => {
    void refreshMics();
    void refreshOrphans();
  }, [refreshMics, refreshOrphans]);

  useEffect(() => {
    if (!selectedDisplayId && displays.length > 0) {
      setSelectedDisplayId(displays.find((d) => d.is_primary)?.id ?? displays[0].id);
    }
  }, [displays, selectedDisplayId]);

  useEffect(() => {
    if (!selectedDisplayId) return;
    invoke<QualityPreset[]>("get_presets_for_display", { displayId: selectedDisplayId })
      .then((list) => {
        setPresets(list);
        const wantPortrait = framingMode === "portrait9x16";
        const currentOk = list.find(
          (p) => p.id === selectedPresetId && p.selectable && p.is_portrait === wantPortrait,
        );
        if (!currentOk) {
          const fallback =
            list.find((p) => p.selectable && p.is_portrait === wantPortrait) ??
            list.find((p) => p.selectable);
          if (fallback) setSelectedPresetId(fallback.id);
        }
      })
      .catch(() => setPresets([]));
  }, [selectedDisplayId, framingMode, selectedPresetId]);

  useEffect(() => {
    let unTel: (() => void) | null = null;
    let unDone: (() => void) | null = null;
    let unFin: (() => void) | null = null;
    let unFail: (() => void) | null = null;
    let unMic: (() => void) | null = null;
    let unRegion: (() => void) | null = null;

    listen<RecordingTelemetry>("recording-telemetry", (e) => {
      setTelemetry(e.payload);
    }).then((fn) => {
      unTel = fn;
    });

    listen<MicMonitorSample>("mic-monitor-level", (e) => {
      setMicMonitorSample(e.payload);
    }).then((fn) => {
      unMic = fn;
    });

    listen<{ rect: Rect; auto_start?: boolean; offset_ratio?: number }>(
      "recording-region-selected",
      (e) => {
        const { rect, auto_start, offset_ratio } = e.payload;
        if (typeof offset_ratio === "number") {
          setMobileOffsetRatio(offset_ratio);
        }
        setCustomRegion(rect);
        if (auto_start) {
          pendingAutoStartRef.current = { rect, offsetRatio: offset_ratio };
          setAutoStartTrigger((n) => n + 1);
        } else {
          onToast(`Region ready: ${rect.width}×${rect.height}`);
        }
      },
    ).then((fn) => {
      unRegion = fn;
    });

    listen("recording-finalizing", () => {
      setFinalizing(true);
    }).then((fn) => {
      unFin = fn;
    });

    listen<string>("recording-failed", (e) => {
      setFinalizing(false);
      setTelemetry(null);
      setShowGuide(false);
      void refreshOrphans();
      onToast(e.payload || "Recording stopped with an error");
    }).then((fn) => {
      unFail = fn;
    });

    listen<CompletedRecording>("recording-completed", (e) => {
      setFinalizing(false);
      setTelemetry(null);
      setCompleted(e.payload);
      setShowGuide(false);
      setPreviewNonce(Date.now());
      void refreshOrphans();
      onToast(
        e.payload.is_dual_mode
          ? "Dual Mode master ready — review & export Desktop + Mobile"
          : "Recording ready to save",
      );
    }).then((fn) => {
      unDone = fn;
    });

    return () => {
      if (unTel) unTel();
      if (unFin) unFin();
      if (unFail) unFail();
      if (unMic) unMic();
      if (unRegion) unRegion();
      if (unDone) unDone();
    };
  }, [onToast, refreshOrphans]);

  // Pre-record live microphone tester: automatically monitors the selected mic BEFORE recording starts
  useEffect(() => {
    if (captureMic && telemetry === null) {
      void invoke("start_mic_monitor", {
        deviceId: selectedMicId || null,
        gain: micGain,
      }).catch(() => {});
    } else {
      void invoke("stop_mic_monitor").catch(() => {});
    }
    return () => {
      void invoke("stop_mic_monitor").catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [captureMic, selectedMicId, telemetry === null]);

  useEffect(() => {
    if (captureMic && telemetry === null) {
      void invoke("update_mic_monitor_gain", { gain: micGain }).catch(() => {});
    }
  }, [micGain, captureMic, telemetry]);

  // Only show the passive click-through live guide while configuring if the user explicitly
  // toggles "Show Live Guides" ON. (When clicking Resize Frame or Start Recording, the
  // interactive draggable RegionPickerView opens so you can drag/resize every edge!)
  useEffect(() => {
    if (telemetry !== null) return; // Recording-in-progress owns the live guide
    const disp = displays.find((d) => d.id === selectedDisplayId) ?? displays[0];
    if (!disp || !showGuide) {
      void invoke("hide_portrait_guide");
      return;
    }

    if (framingMode === "dual_mode") {
      void invoke("show_portrait_guide", {
        displayId: disp.id,
        offsetRatio: mobileOffsetRatio,
        outerRect: customRegion,
      });
    } else if (framingMode === "portrait9x16") {
      const lw = disp.logical_bounds.width;
      const lh = disp.logical_bounds.height;
      const rect = customRegion ?? {
        x: Math.floor((lw - Math.round((Math.round(lh * 0.82) * 9) / 16)) / 2) & ~1,
        y: Math.floor((lh - Math.round(lh * 0.82)) / 2) & ~1,
        width: Math.min(lw, Math.round((Math.round(lh * 0.82) * 9) / 16)) & ~1,
        height: Math.round(lh * 0.82) & ~1,
      };
      void invoke("show_recording_frame", {
        displayId: disp.id,
        rect,
        label: "Portrait 9:16 Recording Area",
      });
    } else if (framingMode === "custom_region" && customRegion) {
      void invoke("show_recording_frame", {
        displayId: disp.id,
        rect: customRegion,
        label: `Custom Region (${customRegion.width}×${customRegion.height})`,
      });
    } else {
      void invoke("hide_portrait_guide");
    }
  }, [framingMode, showGuide, selectedDisplayId, mobileOffsetRatio, customRegion, displays, telemetry]);

  useEffect(() => {
    return () => {
      void invoke("hide_portrait_guide");
    };
  }, []);

  const activePreset = presets.find((p) => p.id === selectedPresetId) ?? presets[0];
  const activeDisplay = displays.find((d) => d.id === selectedDisplayId) ?? displays[0];
  const isRecording = telemetry !== null;
  const isPaused = telemetry?.phase === "paused";

  const beginCaptureNow = async (overrideRect?: Rect, overrideOffset?: number) => {
    if (!activeDisplay || !activePreset) {
      onToast("Select a display and quality preset first");
      return;
    }

    // Compute logical crop rect & output dimensions
    const chosenRect = overrideRect ?? customRegion;
    const effectiveOffset = overrideOffset ?? mobileOffsetRatio;
    let cropRect: Rect | null = null;
    let outW = activePreset.width;
    let outH = activePreset.height;
    const baseBitrate =
      fps >= 60 ? activePreset.bitrate_60fps_mbps : activePreset.bitrate_30fps_mbps;
    let bitrateMbps = Math.max(
      2,
      Math.round(baseBitrate * COMPRESSION_TIERS[compressionTier].factor),
    );
    let frameLabel = "Recording Desktop 16:9";

    const lw = activeDisplay.logical_bounds.width;
    const lh = activeDisplay.logical_bounds.height;
    if (framingMode === "dual_mode") {
      // Preserve exact display/region aspect ratio while staying safely inside VideoToolbox H.264
      // hardware macroblock limits (<= 1440p @ 60fps or <= 1920p @ 30fps).
      const maxMasterH = fps >= 60 ? 1440 : 1920;
      const srcW = chosenRect
        ? Math.round(chosenRect.width * activeDisplay.scale_factor)
        : activeDisplay.physical_width;
      const srcH = chosenRect
        ? Math.round(chosenRect.height * activeDisplay.scale_factor)
        : activeDisplay.physical_height;
      cropRect = chosenRect ?? null;
      const scaleDown = srcH > maxMasterH ? maxMasterH / srcH : 1;
      outW = Math.max(640, Math.round(srcW * scaleDown) & ~1);
      outH = Math.max(480, Math.round(srcH * scaleDown) & ~1);
      bitrateMbps = Math.max(14, bitrateMbps);
      frameLabel = "Dual Mode · 16:9 + 9:16";
    } else if (framingMode === "custom_region") {
      if (!chosenRect) {
        onToast("Select a recording region first");
        return;
      }
      cropRect = chosenRect;
      outW = Math.max(64, Math.round(chosenRect.width * activeDisplay.scale_factor) & ~1);
      outH = Math.max(64, Math.round(chosenRect.height * activeDisplay.scale_factor) & ~1);
      frameLabel = `Recording Region ${outW}×${outH}`;
    } else if (framingMode === "portrait9x16") {
      if (chosenRect) {
        cropRect = chosenRect;
      } else {
        const cropH = Math.round(lh * 0.82) & ~1;
        const cropW = Math.min(lw, Math.round((cropH * 9) / 16)) & ~1;
        cropRect = {
          x: Math.floor((lw - cropW) / 2) & ~1,
          y: Math.floor((lh - cropH) / 2) & ~1,
          width: cropW,
          height: cropH,
        };
      }
      frameLabel = `Recording Portrait 9:16 (${outW}×${outH})`;
    } else if (framingMode === "desktop16x9") {
      if (chosenRect) {
        cropRect = chosenRect;
      } else if (lw / lh < 1.7) {
        const cropH = Math.min(lh, Math.round((lw * 9) / 16)) & ~1;
        const cropY = Math.floor((lh - cropH) / 2);
        cropRect = { x: 0, y: cropY, width: lw & ~1, height: cropH };
      }
      frameLabel = `Recording Desktop 16:9 (${outW}×${outH})`;
    }

    const config: RecordingConfig = {
      display_id: activeDisplay.id,
      framing_mode: framingMode,
      crop_rect: cropRect,
      preset_id: activePreset.id,
      output_width: outW,
      output_height: outH,
      fps,
      bitrate_mbps: bitrateMbps,
      capture_mic: captureMic,
      mic_device_id: captureMic && selectedMicId ? selectedMicId : null,
      mic_gain: micGain,
      voice_limiter: voiceLimiter,
      capture_system_audio: captureSystemAudio,
      show_cursor: showCursor,
      encoder_preference: settings.encoder_preference,
      save_separate_audio: settings.save_separate_audio,
      separate_audio_format: settings.separate_audio_format,
      mouse_follow: framingMode === "dual_mode",
    };

    setBusy(true);
    setCompleted(null);
    try {
      // Show capture-excluded recording boundary indicator on ALL modes while recording!
      if (framingMode === "dual_mode") {
        await invoke("show_portrait_guide", {
          displayId: activeDisplay.id,
          offsetRatio: effectiveOffset,
          outerRect: cropRect,
        });
      } else {
        await invoke("show_recording_frame", {
          displayId: activeDisplay.id,
          rect: cropRect,
          label: frameLabel,
        });
      }
      await invoke("start_recording", { config });
    } catch (err) {
      await invoke("hide_portrait_guide").catch(() => {});
      onToast(typeof err === "string" ? err : "Failed to start recording");
    } finally {
      setBusy(false);
    }
  };

  const launchCountdownThenCapture = (overrideRect?: Rect, overrideOffset?: number) => {
    if (!useCountdown || !activeDisplay) {
      void beginCaptureNow(overrideRect, overrideOffset);
      return;
    }
    let count = 3;
    setCountdownLeft(count);
    void invoke("show_countdown_overlay", { displayId: activeDisplay.id, value: count });
    const timer = window.setInterval(() => {
      count -= 1;
      if (count <= 0) {
        window.clearInterval(timer);
        setCountdownLeft(null);
        void invoke("hide_countdown_overlay").then(() =>
          beginCaptureNow(overrideRect, overrideOffset),
        );
      } else {
        setCountdownLeft(count);
        void invoke("show_countdown_overlay", { displayId: activeDisplay.id, value: count });
      }
    }, 1000);
  };

  useEffect(() => {
    if (autoStartTrigger === 0 || !pendingAutoStartRef.current) return;
    const { rect, offsetRatio } = pendingAutoStartRef.current;
    pendingAutoStartRef.current = null;
    launchCountdownThenCapture(rect, offsetRatio);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoStartTrigger]);

  const handleStartClick = async () => {
    if (!activeDisplay) {
      onToast("Select a display first");
      return;
    }
    // Open interactive movable & resizable recording frame setup so the user can adjust
    // edges/position on the target screen BEFORE recording starts!
    try {
      await invoke("open_region_picker", {
        displayId: activeDisplay.id,
        framingMode,
        autoStart: true,
        offsetRatio: mobileOffsetRatio,
      });
    } catch (err) {
      onToast(typeof err === "string" ? err : "Could not open recording frame setup");
    }
  };

  const handlePreviewLibraryItem = async (item: OrphanedRecording, isStaged: boolean) => {
    try {
      await invoke("load_preview_video", { path: item.path });
      setPreviewNonce(Date.now());
      // If this is a staged Dual Mode master, open it directly in Dual Mode Review & Save
      // so both Landscape (16:9) + Mobile (9:16) previews and exports are immediately available!
      if (isStaged && item.filename.includes("rec_dual_")) {
        setPreviewingItem(null);
        setCompleted({
          video_path: item.path,
          separate_audio_path: null,
          duration_ms: 0,
          width: activeDisplay?.physical_width ?? 1920,
          height: activeDisplay?.physical_height ?? 1080,
          fps,
          size_bytes: item.size_bytes,
          active_encoder: encoders[0]?.display_name ?? "VideoToolbox H.264 (Hardware)",
          is_dual_mode: true,
          follow_mouse: item.has_motion ?? false,
        });
        return;
      }
      setPreviewingItem({
        filename: item.filename,
        path: item.path,
        size_bytes: item.size_bytes,
        isStaged,
      });
    } catch (err) {
      onToast(typeof err === "string" ? err : "Could not load video preview");
    }
  };

  const handleSaveRecording = async (
    videoPath: string,
    separateAudioPath: string | null,
    forceDialog = false,
  ) => {
    try {
      const cmd =
        !forceDialog && settings.default_save_dir
          ? "quick_save_recording"
          : "save_recording_dialog";
      const res = await invoke<{ video_path: string; audio_path: string | null } | null>(cmd, {
        videoPath,
        separateAudioPath,
      });
      if (res) {
        const extra = res.audio_path ? " + separate audio" : "";
        const shortName = res.video_path.split(/[\\/]/).pop() ?? res.video_path;
        onToast(`Saved ${shortName}${extra}`);
        setCompleted(null);
        setPreviewingItem(null);
        void refreshOrphans();
      }
    } catch (err) {
      onToast(typeof err === "string" ? err : "Failed to save recording");
    }
  };

  const handleDiscard = async (path: string) => {
    try {
      await invoke("discard_staged_recording", { path });
      setCompleted(null);
      void refreshOrphans();
      onToast("Staged recording discarded");
    } catch (err) {
      onToast(typeof err === "string" ? err : "Failed to discard recording");
    }
  };

  const handleExportSingleVariant = async (variant: "desktop" | "mobile") => {
    if (!completed) return;
    setExportingDual(true);
    try {
      const mobileSharp = completed.height >= 1920;
      const mobileW = mobileSharp ? 1080 : 720;
      const mobileH = mobileSharp ? 1920 : 1280;
      const res = await invoke<DualExportResult | null>("export_single_variant_dialog", {
        variant,
        masterPath: completed.video_path,
        masterWidth: completed.width,
        masterHeight: completed.height,
        fps: completed.fps,
        desktopWidth: activePreset?.width ?? 1920,
        desktopHeight: activePreset?.height ?? 1080,
        mobileWidth: mobileW,
        mobileHeight: mobileH,
        mobileOffsetRatio,
      });
      if (res) {
        const secs = (res.elapsed_ms / 1000).toFixed(1);
        onToast(
          variant === "desktop"
            ? `Saved Desktop 16:9 video in ${secs}s`
            : `Saved Mobile 9:16 video in ${secs}s`,
        );
      }
    } catch (err) {
      onToast(typeof err === "string" ? err : `Failed to export ${variant} video`);
    } finally {
      setExportingDual(false);
    }
  };

  const handleExportDual = async () => {
    if (!completed) return;
    setExportingDual(true);
    try {
      const mobileSharp = completed.height >= 1920;
      const mobileW = mobileSharp ? 1080 : 720;
      const mobileH = mobileSharp ? 1920 : 1280;
      const res = await invoke<DualExportResult | null>("export_dual_dialog", {
        masterPath: completed.video_path,
        separateAudioPath: completed.separate_audio_path,
        masterWidth: completed.width,
        masterHeight: completed.height,
        fps: completed.fps,
        desktopWidth: activePreset?.width ?? 1920,
        desktopHeight: activePreset?.height ?? 1080,
        mobileWidth: mobileW,
        mobileHeight: mobileH,
        mobileOffsetRatio,
      });
      if (res) {
        const secs = (res.elapsed_ms / 1000).toFixed(1);
        const extra = res.audio_path ? " + audio" : "";
        onToast(`Exported Desktop + Mobile${extra} in ${secs}s`);
        setCompleted(null);
        void refreshOrphans();
      }
    } catch (err) {
      onToast(typeof err === "string" ? err : "Dual export failed");
    } finally {
      setExportingDual(false);
    }
  };

  const previewUrl =
    navigator.userAgent.includes("Windows")
      ? `http://lsrframe.localhost/staging-video?t=${previewNonce}`
      : `lsrframe://localhost/staging-video?t=${previewNonce}`;

  // Load the mouse-follow motion timeline for the staged preview so the 9:16 player
  // animates the crop exactly like the GPU export will.
  useEffect(() => {
    let cancelled = false;
    setPreviewMotion(null);
    invoke<VideoMotion | null>("get_preview_motion")
      .then((motion) => {
        if (!cancelled) setPreviewMotion(motion);
      })
      .catch(() => {
        if (!cancelled) setPreviewMotion(null);
      });
    return () => {
      cancelled = true;
    };
  }, [previewNonce, completed?.video_path, previewingItem?.path]);

  const openDetachedPlayer = async (
    crop: "none" | "portrait",
    title: string,
    path?: string,
  ) => {
    const targetPath = path ?? completed?.video_path ?? previewingItem?.path;
    if (!targetPath) return;
    try {
      await invoke("open_player_window", {
        path: targetPath,
        title,
        crop,
        offset: mobileOffsetRatio,
      });
    } catch (err) {
      onToast(typeof err === "string" ? err : "Could not open player window");
    }
  };

  const visiblePresets = presets.filter((p) =>
    framingMode === "portrait9x16" ? p.is_portrait : !p.is_portrait,
  );
  const dualPortraitCropH = activeDisplay?.physical_height ?? 1080;
  const dualWillUpscaleMobile = dualPortraitCropH < 1920;

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden bg-[var(--surface-bg)]">
      <div className="min-h-0 flex-1 overflow-auto p-6">
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-5">

        {/* Completed Recording Save Card (Dual Mode Review & Save vs Single Save) */}
        {completed && completed.is_dual_mode && (
          <div className="flex flex-col gap-4 rounded-2xl border border-emerald-500/35 bg-[var(--surface-panel)] p-5 shadow-lg">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2 text-sm font-semibold text-emerald-500">
                  <Columns2 className="h-4 w-4" />
                  Dual Mode Review & Save (Desktop 16:9 + Mobile 9:16)
                </div>
                <div className="font-mono text-xs text-[var(--text-muted)]">
                  Master {completed.width}×{completed.height} @ {completed.fps}fps ·{" "}
                  {formatDuration(completed.duration_ms)} · {formatBytes(completed.size_bytes)}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={exportingDual}
                  onClick={() => void handleExportSingleVariant("desktop")}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-400 hover:bg-emerald-500/20 disabled:opacity-50"
                >
                  <Save className="h-3.5 w-3.5" />
                  Save Desktop (16:9)
                </button>
                <button
                  type="button"
                  disabled={exportingDual}
                  onClick={() => void handleExportSingleVariant("mobile")}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs font-medium text-rose-400 hover:bg-rose-500/20 disabled:opacity-50"
                >
                  <Save className="h-3.5 w-3.5" />
                  Save Mobile (9:16)
                </button>
                <button
                  type="button"
                  disabled={exportingDual}
                  onClick={() => void handleExportDual()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  <Save className="h-3.5 w-3.5" />
                  {exportingDual
                    ? "Exporting on GPU…"
                    : `Export Both${completed.separate_audio_path ? " + Audio" : ""}`}
                </button>
                <button
                  type="button"
                  disabled={exportingDual}
                  onClick={() => void handleDiscard(completed.video_path)}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-3 py-2 text-xs hover:bg-black/5 dark:hover:bg-white/5"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Discard
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-[minmax(0,1fr)_230px]">
              <div className="flex min-w-0 flex-col gap-1.5">
                <span className="text-[11px] font-medium text-[var(--text-muted)]">
                  Desktop Output (16:9 — {activePreset?.width ?? 1920}×{activePreset?.height ?? 1080})
                  <span className="ml-1.5 opacity-75">· fullscreen or pop out to inspect</span>
                </span>
                <VideoPlayer
                  src={previewUrl}
                  title="Desktop Output (16:9)"
                  badge="16:9"
                  crop="none"
                  initialMuted
                  onDetach={() =>
                    void openDetachedPlayer("none", "Desktop Output (16:9)", completed.video_path)
                  }
                />
              </div>

              <div className="flex min-w-0 flex-col gap-1.5">
                <span className="text-[11px] font-medium text-[var(--text-muted)]">
                  Mobile Output (9:16 — {completed.height >= 1920 ? "1080×1920 Sharp" : "720×1280"})
                </span>
                <VideoPlayer
                  src={previewUrl}
                  title="Mobile Output (9:16)"
                  badge="9:16"
                  crop="portrait"
                  motion={completed.follow_mouse ? previewMotion : null}
                  staticCropPos={
                    completed.follow_mouse ? 0.5 : (mobileOffsetRatio + 1) / 2
                  }
                  initialMuted
                  className="ring-2 ring-rose-500/70"
                  onDetach={() =>
                    void openDetachedPlayer("portrait", "Mobile Output (9:16)", completed.video_path)
                  }
                />
              </div>
            </div>

            {completed.follow_mouse ? (
              <div className="flex flex-col gap-1 rounded-xl border border-rose-500/30 bg-rose-500/5 p-3 text-xs">
                <span className="font-medium text-rose-400">
                  Mobile 9:16 follows your mouse
                </span>
                <span className="text-[11px] text-[var(--text-muted)]">
                  Cursor motion was recorded across the desktop frame — the 9:16 crop pans
                  smoothly with your pointer automatically when you export the Mobile video.
                </span>
              </div>
            ) : (
              <div className="flex flex-col gap-1.5 rounded-xl border border-[var(--border-subtle)] p-3 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-medium">
                    Reframe Mobile 9:16 Horizontal Crop Before Export
                  </span>
                  <span className="font-mono text-[11px] text-[var(--text-muted)]">
                    {mobileOffsetRatio === 0
                      ? "Center (0%)"
                      : `${mobileOffsetRatio > 0 ? "+" : ""}${Math.round(mobileOffsetRatio * 100)}%`}
                  </span>
                </div>
                <input
                  type="range"
                  min={-1}
                  max={1}
                  step={0.02}
                  value={mobileOffsetRatio}
                  onChange={(e) => setMobileOffsetRatio(Number(e.target.value))}
                  className="w-full"
                />
              </div>
            )}
          </div>
        )}

        {completed && !completed.is_dual_mode && (
          <div className="flex flex-col gap-4 rounded-2xl border border-emerald-500/35 bg-[var(--surface-panel)] p-5 shadow-lg">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-sm font-semibold text-emerald-500">
                  <Video className="h-4 w-4" />
                  Recording Review &amp; Save
                </div>
                <div className="font-mono text-xs text-[var(--text-muted)]">
                  {completed.width}×{completed.height} @ {completed.fps}fps ·{" "}
                  {formatDuration(completed.duration_ms)} · {formatBytes(completed.size_bytes)} ·{" "}
                  {completed.active_encoder}
                </div>
                {completed.separate_audio_path && (
                  <div className="inline-flex items-center gap-1.5 text-xs text-emerald-400">
                    <FileAudio className="h-3.5 w-3.5" />
                    Standalone audio file ready alongside video (for transcription)
                  </div>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    void handleSaveRecording(completed.video_path, completed.separate_audio_path, false)
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-500"
                >
                  <Save className="h-3.5 w-3.5" />
                  {settings.default_save_dir ? "Save to Folder" : "Save Recording"}
                  {completed.separate_audio_path ? " + Audio" : ""}
                </button>
                {settings.default_save_dir && (
                  <button
                    type="button"
                    onClick={() =>
                      void handleSaveRecording(completed.video_path, completed.separate_audio_path, true)
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] px-3 py-2 text-xs font-medium hover:bg-black/5 dark:hover:bg-white/5"
                  >
                    Save As…
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleDiscard(completed.video_path)}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-3 py-2 text-xs hover:bg-black/5 dark:hover:bg-white/5"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Discard
                </button>
              </div>
            </div>

            <VideoPlayer
              src={previewUrl}
              title="Recording Review"
              badge={`${completed.width}×${completed.height}`}
              crop="none"
              initialMuted={false}
              onDetach={() =>
                void openDetachedPlayer("none", "Recording Review", completed.video_path)
              }
            />
          </div>
        )}

        {/* Library Item Preview Player (when user clicks Preview on any Staged or Saved clip) */}
        {!completed && previewingItem && (
          <div className="flex flex-col gap-3 rounded-2xl border border-sky-500/35 bg-[var(--surface-panel)] p-5 shadow-lg">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="truncate font-mono text-xs font-semibold">
                  {previewingItem.filename}
                </div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  {formatBytes(previewingItem.size_bytes)} ·{" "}
                  {previewingItem.isStaged ? "Staged (Unsaved)" : "Saved on Disk"}
                </div>
              </div>
              <div className="flex items-center gap-2">
                {previewingItem.isStaged ? (
                  <button
                    type="button"
                    onClick={() => void handleSaveRecording(previewingItem.path, null, false)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
                  >
                    <Save className="h-3.5 w-3.5" />
                    {settings.default_save_dir ? "Save to Folder" : "Save"}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() =>
                      void invoke("reveal_in_finder", { path: previewingItem.path }).catch((err) =>
                        onToast(typeof err === "string" ? err : "Could not open folder"),
                      )
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-xs font-medium hover:bg-black/5 dark:hover:bg-white/5"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    Show in Finder
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setPreviewingItem(null)}
                  className="rounded-lg border border-[var(--border-subtle)] px-2.5 py-1.5 text-xs hover:bg-black/5 dark:hover:bg-white/5"
                >
                  Close
                </button>
              </div>
            </div>
            <VideoPlayer
              src={previewUrl}
              title={previewingItem.filename}
              crop="none"
              initialMuted={false}
              onDetach={() =>
                void openDetachedPlayer("none", previewingItem.filename, previewingItem.path)
              }
            />
          </div>
        )}

        {/* Active Recording Live Banner */}
        {isRecording && telemetry && (
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-rose-500/40 bg-rose-500/10 p-5">
            <div className="flex items-center gap-4">
              <span
                className={`h-3.5 w-3.5 rounded-full ${
                  isPaused ? "bg-amber-400" : "animate-pulse bg-rose-500"
                }`}
              />
              <div>
                <div className="flex items-center gap-3">
                  <span className="font-mono text-2xl font-bold tabular-nums">
                    {formatDuration(telemetry.elapsed_ms)}
                  </span>
                  <span className="rounded-md bg-black/20 px-2 py-0.5 text-[11px] font-medium">
                    {isPaused ? "Paused" : "Recording"} · {telemetry.active_encoder}
                  </span>
                </div>
                <div className="mt-1 flex items-center gap-4 text-xs text-[var(--text-muted)]">
                  <span>Dropped frames: {telemetry.dropped_frames}</span>
                  <span>Mic: {Math.round(telemetry.mic_level * 100)}%</span>
                  <span>System: {Math.round(telemetry.system_level * 100)}%</span>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void invoke(isPaused ? "resume_recording" : "pause_recording")}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-3.5 py-2 text-xs font-medium hover:bg-black/5 dark:hover:bg-white/5"
              >
                {isPaused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
                {isPaused ? "Resume" : "Pause"}
              </button>
              <button
                type="button"
                disabled={finalizing}
                onClick={() => {
                  setFinalizing(true);
                  void invoke("stop_recording").catch((err) => {
                    setFinalizing(false);
                    setTelemetry(null);
                    void refreshOrphans();
                    onToast(typeof err === "string" ? err : "Failed to stop recording");
                  });
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-4 py-2 text-xs font-medium text-white hover:bg-rose-500 disabled:opacity-60"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
                {finalizing ? "Finalizing Video…" : "Stop Recording"}
              </button>
            </div>
          </div>
        )}

        {/* Main Configuration Grid */}
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
          {/* Left: Display, Framing & Quality Presets */}
          <section className="flex flex-col gap-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-5">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold">Source & Framing</h2>
              <span className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
                <Cpu className="h-3.5 w-3.5 text-emerald-500" />
                {encoders[0]?.display_name ?? "VideoToolbox HW"}
              </span>
            </div>

            <div className="flex flex-col gap-1.5 text-xs">
              <span className="font-medium text-[var(--text-muted)]">Display</span>
              <CustomSelect
                ariaLabel="Display"
                disabled={isRecording}
                value={String(selectedDisplayId)}
                onChange={(v) => {
                  const nextId = Number(v);
                  setSelectedDisplayId(nextId);
                  setCustomRegion(null);
                  void onUpdateSettings({ ...settings, selected_display_id: nextId });
                }}
                options={displays.map((d) => ({
                  value: String(d.id),
                  label: d.name,
                  description: `${d.physical_width}×${d.physical_height} (${d.scale_factor}×)`,
                }))}
              />
            </div>

            <div className="space-y-1.5">
              <div className="text-xs font-medium text-[var(--text-muted)]">Framing Mode</div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <button
                  type="button"
                  disabled={isRecording}
                  onClick={() => setFramingMode("desktop16x9")}
                  className={`flex flex-col gap-1 rounded-xl border px-2.5 py-2 text-left text-xs font-medium transition ${
                    framingMode === "desktop16x9"
                      ? "border-rose-500 bg-rose-500/10 text-rose-500"
                      : "border-[var(--border-subtle)] hover:bg-black/5 dark:hover:bg-white/5"
                  }`}
                >
                  <Monitor className="h-4 w-4 shrink-0" />
                  <div>Desktop</div>
                  <div className="text-[10px] opacity-70">16:9</div>
                </button>
                <button
                  type="button"
                  disabled={isRecording}
                  onClick={() => setFramingMode("portrait9x16")}
                  className={`flex flex-col gap-1 rounded-xl border px-2.5 py-2 text-left text-xs font-medium transition ${
                    framingMode === "portrait9x16"
                      ? "border-rose-500 bg-rose-500/10 text-rose-500"
                      : "border-[var(--border-subtle)] hover:bg-black/5 dark:hover:bg-white/5"
                  }`}
                >
                  <Smartphone className="h-4 w-4 shrink-0" />
                  <div>Portrait</div>
                  <div className="text-[10px] opacity-70">9:16</div>
                </button>
                <button
                  type="button"
                  disabled={isRecording}
                  onClick={() => setFramingMode("custom_region")}
                  className={`flex flex-col gap-1 rounded-xl border px-2.5 py-2 text-left text-xs font-medium transition ${
                    framingMode === "custom_region"
                      ? "border-rose-500 bg-rose-500/10 text-rose-500"
                      : "border-[var(--border-subtle)] hover:bg-black/5 dark:hover:bg-white/5"
                  }`}
                >
                  <Crop className="h-4 w-4 shrink-0" />
                  <div>Custom</div>
                  <div className="text-[10px] opacity-70">Adjustable</div>
                </button>
                <button
                  type="button"
                  disabled={isRecording}
                  onClick={() => setFramingMode("dual_mode")}
                  className={`flex flex-col gap-1 rounded-xl border px-2.5 py-2 text-left text-xs font-medium transition ${
                    framingMode === "dual_mode"
                      ? "border-rose-500 bg-rose-500/10 text-rose-500"
                      : "border-[var(--border-subtle)] hover:bg-black/5 dark:hover:bg-white/5"
                  }`}
                >
                  <Columns2 className="h-4 w-4 shrink-0" />
                  <div>Dual Mode</div>
                  <div className="text-[10px] opacity-70">16:9 + 9:16</div>
                </button>
              </div>
            </div>

            {/* Custom Region Picker & Readjust Control */}
            {framingMode === "custom_region" && (
              <div className="flex items-center justify-between gap-2 rounded-xl border border-rose-500/30 bg-rose-500/5 p-3 text-xs">
                <div>
                  <div className="font-medium">
                    {customRegion
                      ? `Region: ${customRegion.width} × ${customRegion.height} (at ${customRegion.x}, ${customRegion.y})`
                      : "No custom region selected yet"}
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    Drag to draw, then drag corners or box to readjust.
                  </div>
                </div>
                <button
                  type="button"
                  disabled={isRecording}
                  onClick={() =>
                    void invoke("open_region_picker", { displayId: selectedDisplayId })
                  }
                  className="shrink-0 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-500"
                >
                  {customRegion ? "Adjust Region" : "Select Region"}
                </button>
              </div>
            )}

            {/* Dual Mode Guide Controls, Resizable Frame Button & Upscale Warning */}
            {framingMode === "dual_mode" && (
              <div className="space-y-2.5 rounded-xl border border-rose-500/30 bg-rose-500/5 p-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-medium">
                    <Eye className="h-3.5 w-3.5 text-rose-500" />
                    Show 16:9 + 9:16 Live Guides
                  </span>
                  <ToggleSwitch
                    ariaLabel="Show 16:9 + 9:16 Live Guides"
                    checked={showGuide}
                    onChange={(checked) => setShowGuide(checked)}
                  />
                </div>
                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <span className="text-[11px] text-[var(--text-muted)]">
                    {customRegion
                      ? `Frame: ${customRegion.width}×${customRegion.height} (at ${customRegion.x}, ${customRegion.y})`
                      : "Full display (click Resize to record a split-screen window)"}
                  </span>
                  <button
                    type="button"
                    disabled={isRecording}
                    onClick={() =>
                      void invoke("open_region_picker", {
                        displayId: selectedDisplayId,
                        framingMode: "dual_mode",
                        autoStart: false,
                        offsetRatio: mobileOffsetRatio,
                      })
                    }
                    className="shrink-0 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-[11px] font-medium text-rose-400 hover:bg-rose-500/20"
                  >
                    Resize / Position Frame
                  </button>
                </div>
                <div className="rounded-lg border border-rose-500/25 bg-rose-500/5 px-2.5 py-2 text-[11px] leading-relaxed text-[var(--text-muted)]">
                  <span className="font-medium text-rose-400">Mouse-follow 9:16 portrait:</span>{" "}
                  the desktop frame stays the recording container while the mobile 9:16 crop
                  smoothly tracks your cursor across it, both in the live guide and in the
                  exported mobile video.
                </div>
                {dualWillUpscaleMobile ? (
                  <div className="text-[11px] text-amber-500">
                    Note: Selected display height ({dualPortraitCropH}px) is under 1920px — Dual Export will target sharp 720×1280 mobile to avoid blurry upscaling.
                  </div>
                ) : (
                  <div className="text-[11px] text-emerald-500">
                    Hi-res Retina master ({activeDisplay?.physical_width}×{activeDisplay?.physical_height}) → crisp 1080×1920 mobile crop with zero upscaling!
                  </div>
                )}
              </div>
            )}

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-[var(--text-muted)]">
                  Quality Preset (No Upscaling)
                </span>
                <div className="inline-flex rounded-lg border border-[var(--border-subtle)] p-0.5 text-[11px]">
                  {[30, 60].map((rate) => (
                    <button
                      key={rate}
                      type="button"
                      disabled={isRecording}
                      onClick={() => setFps(rate)}
                      className={`rounded-md px-2 py-0.5 font-medium ${
                        fps === rate ? "bg-rose-600 text-white" : "text-[var(--text-muted)]"
                      }`}
                    >
                      {rate} fps
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-1.5">
                {visiblePresets.map((p) => {
                  const active = selectedPresetId === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      disabled={isRecording || !p.selectable}
                      onClick={() => setSelectedPresetId(p.id)}
                      title={p.warning ?? undefined}
                      className={`flex items-center justify-between rounded-lg border px-3 py-2 text-left text-xs transition ${
                        active
                          ? "border-rose-500 bg-rose-500/10"
                          : "border-[var(--border-subtle)] hover:bg-black/5 dark:hover:bg-white/5"
                      } disabled:cursor-not-allowed disabled:opacity-45`}
                    >
                      <div>
                        <div className="font-medium">{p.label}</div>
                        {p.warning && (
                          <div className="text-[10px] text-amber-500">{p.warning}</div>
                        )}
                      </div>
                      <span className="font-mono text-[11px] text-[var(--text-muted)]">
                        {p.width}×{p.height}
                      </span>
                    </button>
                  );
                })}
              </div>
              {/* Video Compression / Bitrate Tier (Compact / Balanced / High) */}
              <div className="space-y-1.5 pt-2">
                <div className="text-xs font-medium text-[var(--text-muted)]">
                  Compression &amp; File Size
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  {(["compact", "balanced", "high"] as const).map((tier) => {
                    const meta = COMPRESSION_TIERS[tier];
                    const active = compressionTier === tier;
                    return (
                      <button
                        key={tier}
                        type="button"
                        disabled={isRecording}
                        onClick={() => setCompressionTier(tier)}
                        className={`rounded-lg border px-2 py-1.5 text-center text-xs transition ${
                          active
                            ? "border-rose-500 bg-rose-500/10 text-rose-500"
                            : "border-[var(--border-subtle)] hover:bg-black/5 dark:hover:bg-white/5"
                        }`}
                      >
                        <div className="font-semibold">{meta.label}</div>
                        <div className="font-mono text-[10px] opacity-75">{meta.rateLabel}</div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </section>

          {/* Right: Multi-Mic Selector, System Audio, Separate Audio Export & Controls */}
          <section className="flex flex-col gap-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-5">
            <h2 className="text-sm font-semibold">Audio & Recording Controls</h2>

            {/* Microphone Device Selector (Independent of OS default) */}
            <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] p-3.5">
              <div className="flex items-center justify-between">
                <label className="flex items-center gap-2 text-xs font-medium">
                  <Mic className="h-4 w-4 text-rose-500" />
                  Microphone Input
                </label>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void refreshMics()}
                    title="Refresh microphones"
                    className="rounded p-1 text-[var(--text-muted)] hover:bg-black/5 dark:hover:bg-white/10"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                  </button>
                  <ToggleSwitch
                    ariaLabel="Microphone Input"
                    disabled={isRecording}
                    checked={captureMic}
                    onChange={(checked) => setCaptureMic(checked)}
                  />
                </div>
              </div>

              {captureMic && (
                <>
                  <CustomSelect
                    ariaLabel="Microphone Input"
                    disabled={isRecording}
                    value={selectedMicId}
                    onChange={(nextId) => {
                      setSelectedMicId(nextId);
                      void onUpdateSettings({ ...settings, selected_mic_device_id: nextId || null });
                    }}
                    options={
                      mics.length === 0
                        ? [{ value: "", label: "System Default Microphone" }]
                        : mics.map((m) => ({
                            value: m.id,
                            label: m.name,
                            description: m.is_default
                              ? `${m.manufacturer} · System Default`
                              : m.manufacturer,
                          }))
                    }
                  />

                  {/* Live Pre-Record & Recording Segmented dBFS Audio Meter */}
                  {(() => {
                    const liveLvl = isRecording
                      ? (telemetry?.mic_level ?? 0)
                      : micMonitorSample.level;
                    const pct = Math.min(100, Math.round(liveLvl * 100));
                    const dbText = isRecording
                      ? `${pct}%`
                      : `${Math.round(micMonitorSample.db)} dB`;
                    const bars = 20;
                    const lit = Math.round((pct / 100) * bars);
                    return (
                      <div className="space-y-1.5 pt-0.5">
                        <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)]">
                          <span className="inline-flex items-center gap-1.5">
                            <span
                              className={`h-1.5 w-1.5 rounded-full ${
                                pct > 3 ? "bg-emerald-500" : "bg-slate-500"
                              }`}
                            />
                            {isRecording ? "Live Recording Level" : "Live Mic Test (Speak to check)"}
                          </span>
                          <span className="font-mono">{dbText}</span>
                        </div>
                        <div className="flex h-2.5 w-full gap-0.5">
                          {Array.from({ length: bars }, (_, idx) => {
                            const active = idx < lit;
                            const color =
                              idx >= 17
                                ? "bg-rose-500"
                                : idx >= 13
                                  ? "bg-amber-400"
                                  : "bg-emerald-500";
                            return (
                              <span
                                key={idx}
                                className={`flex-1 rounded-xs transition-colors duration-75 ${
                                  active ? color : "bg-black/15 dark:bg-white/10"
                                }`}
                              />
                            );
                          })}
                        </div>
                      </div>
                    );
                  })()}

                  {/* Mic Gain Slider & Voice Limiter */}
                  <div className="space-y-1.5 pt-1">
                    <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                      <span>Mic Input Gain</span>
                      <span className="font-mono">{Math.round(micGain * 100)}%</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={2}
                      step={0.05}
                      disabled={isRecording}
                      value={micGain}
                      onChange={(e) => setMicGain(Number(e.target.value))}
                      className="w-full"
                    />
                    <div className="flex items-center justify-between pt-0.5 text-[11px]">
                      <span className="text-[var(--text-muted)]">Voice Limiter (anti-clipping)</span>
                      <ToggleSwitch
                        ariaLabel="Voice Limiter"
                        disabled={isRecording}
                        checked={voiceLimiter}
                        onChange={(checked) => setVoiceLimiter(checked)}
                      />
                    </div>
                  </div>
                </>
              )}
            </div>

            {/* System Audio Toggle */}
            <div className="flex items-center justify-between rounded-xl border border-[var(--border-subtle)] p-3.5 text-xs">
              <div className="flex items-center gap-2.5">
                <Volume2 className="h-4 w-4 text-sky-500" />
                <div>
                  <div className="font-medium">System Audio (macOS 13+)</div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    Captures app/browser audio via ScreenCaptureKit
                  </div>
                </div>
              </div>
              <ToggleSwitch
                ariaLabel="System Audio"
                disabled={isRecording}
                checked={captureSystemAudio}
                onChange={(checked) => setCaptureSystemAudio(checked)}
              />
            </div>

            {/* Separate Audio Export Toggle (Synced with Settings) */}
            <div className="flex items-center justify-between rounded-xl border border-[var(--border-subtle)] p-3.5 text-xs">
              <div className="flex items-center gap-2.5">
                <FileAudio className="h-4 w-4 text-violet-500" />
                <div>
                  <div className="font-medium">Also Save Separate Audio File</div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    Saves standalone .{settings.separate_audio_format} for fast transcription / Whisper
                  </div>
                </div>
              </div>
              <ToggleSwitch
                ariaLabel="Also Save Separate Audio File"
                disabled={isRecording}
                checked={settings.save_separate_audio}
                onChange={(checked) =>
                  void onUpdateSettings({ ...settings, save_separate_audio: checked })
                }
              />
            </div>

            {/* Cursor & Countdown */}
            <div className="grid grid-cols-2 gap-2.5 text-xs">
              <div className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] px-3 py-2">
                <span>Show Cursor</span>
                <ToggleSwitch
                  ariaLabel="Show Cursor"
                  disabled={isRecording}
                  checked={showCursor}
                  onChange={(checked) => setShowCursor(checked)}
                />
              </div>
              <div className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] px-3 py-2">
                <span>3-2-1 Countdown</span>
                <ToggleSwitch
                  ariaLabel="3-2-1 Countdown"
                  disabled={isRecording}
                  checked={useCountdown}
                  onChange={(checked) => setUseCountdown(checked)}
                />
              </div>
            </div>

            {/* Start Recording CTA */}
            <div className="mt-auto pt-2">
              <button
                type="button"
                disabled={busy || isRecording || countdownLeft !== null || !activePreset?.selectable}
                onClick={handleStartClick}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-rose-600 px-5 py-3 text-sm font-semibold text-white shadow-lg transition hover:bg-rose-500 disabled:opacity-50"
              >
                <span className="h-2.5 w-2.5 rounded-full bg-white" />
                {countdownLeft !== null
                  ? `Starting in ${countdownLeft}…`
                  : finalizing
                    ? "Finalizing Video File…"
                    : isRecording
                      ? "Recording in Progress…"
                      : "Start Screen Recording"}
              </button>
            </div>
          </section>
        </div>
        </div>
      </div>

      {/* Dedicated Right Sidebar: Staged Clips & Saved Recordings Gallery */}
      {(orphans.length > 0 || savedRecordings.length > 0) && (
        <aside className="flex w-72 shrink-0 flex-col border-l border-[var(--border-subtle)] bg-[var(--surface-panel)]">
          <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-3 py-2.5 text-xs">
            <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-bg)] p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setLibraryTab("staged")}
                className={`rounded-md px-2.5 py-1 font-medium transition ${
                  libraryTab === "staged"
                    ? "bg-[var(--surface-panel)] text-[var(--text-primary)] shadow-xs"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
              >
                Staged ({orphans.length})
              </button>
              <button
                type="button"
                onClick={() => setLibraryTab("saved")}
                className={`rounded-md px-2.5 py-1 font-medium transition ${
                  libraryTab === "saved"
                    ? "bg-[var(--surface-panel)] text-[var(--text-primary)] shadow-xs"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
              >
                Saved ({savedRecordings.length})
              </button>
            </div>
            {libraryTab === "staged" && orphans.length > 0 && (
              <button
                type="button"
                onClick={async () => {
                  for (const o of orphans) {
                    await invoke("discard_staged_recording", { path: o.path }).catch(() => {});
                  }
                  void refreshOrphans();
                  onToast("Cleared all staged recordings");
                }}
                className="text-[11px] text-rose-400 hover:underline"
              >
                Clear All
              </button>
            )}
          </div>

          <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3 text-xs">
            {libraryTab === "staged" ? (
              orphans.length === 0 ? (
                <div className="py-6 text-center text-[11px] text-[var(--text-muted)]">
                  No unsaved staged recordings
                </div>
              ) : (
                orphans.map((o) => {
                  const badge = modeBadgeForFilename(o.filename);
                  return (
                    <div
                      key={o.path}
                      className="flex flex-col gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-bg)] p-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${badge.cls}`}>
                          {badge.label}
                        </span>
                        <span className="font-mono text-[10px] text-[var(--text-muted)]">
                          {formatBytes(o.size_bytes)}
                        </span>
                      </div>
                      <div className="truncate font-mono text-[11px]" title={o.filename}>
                        {o.filename}
                      </div>
                      <div className="flex items-center gap-1.5 pt-0.5">
                        <button
                          type="button"
                          onClick={() => void handlePreviewLibraryItem(o, true)}
                          className="inline-flex items-center justify-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2 py-1.5 text-[11px] font-medium hover:bg-black/5 dark:hover:bg-white/5"
                          title="Preview video"
                        >
                          <Play className="h-3 w-3" />
                          Play
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            o.filename.includes("rec_dual_")
                              ? void handlePreviewLibraryItem(o, true)
                              : void handleSaveRecording(o.path, null, false)
                          }
                          className="flex-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-emerald-500"
                        >
                          {o.filename.includes("rec_dual_")
                            ? "Review & Export"
                            : settings.default_save_dir
                              ? "Save"
                              : "Save As"}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDiscard(o.path)}
                          className="rounded-lg border border-[var(--border-subtle)] p-1.5 text-[var(--text-muted)] hover:text-rose-500"
                          title="Delete staged file"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })
              )
            ) : savedRecordings.length === 0 ? (
              <div className="py-6 text-center text-[11px] text-[var(--text-muted)]">
                Saved recordings in your Save Folder will appear here
              </div>
            ) : (
              savedRecordings.map((item) => {
                const badge = modeBadgeForFilename(item.filename);
                return (
                  <div
                    key={item.path}
                    className="flex flex-col gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-bg)] p-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${badge.cls}`}>
                        {badge.label}
                      </span>
                      <span className="font-mono text-[10px] text-[var(--text-muted)]">
                        {formatBytes(item.size_bytes)}
                      </span>
                    </div>
                    <div className="truncate font-mono text-[11px]" title={item.filename}>
                      {item.filename}
                    </div>
                    <div className="flex items-center gap-1.5 pt-0.5">
                      <button
                        type="button"
                        onClick={() => void handlePreviewLibraryItem(item, false)}
                        className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2 py-1.5 text-[11px] font-medium hover:bg-black/5 dark:hover:bg-white/5"
                      >
                        <Play className="h-3 w-3" />
                        Preview
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void invoke("reveal_in_finder", { path: item.path }).catch((err) =>
                            onToast(typeof err === "string" ? err : "Could not open folder"),
                          )
                        }
                        className="inline-flex items-center justify-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1.5 text-[11px] font-medium hover:bg-black/5 dark:hover:bg-white/5"
                        title="Show in Finder"
                      >
                        <FolderOpen className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </aside>
      )}
    </div>
  );
}
