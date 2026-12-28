import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { formatHotkeyLabel } from "../hotkey";
import { lsrframeUrl, subscribeTauriEvent, systemAudioDescription } from "../platform";
import {
  Crop,
  Eye,
  FileAudio,
  Lock,
  Mic,
  Monitor,
  MousePointer2,
  Pause,
  Play,
  RefreshCw,
  Square,
  Volume2,
} from "lucide-react";

import type {
  AppSettings,
  AudioInputDevice,
  CompletedRecording,
  DisplayInfo,
  EncoderCapability,
  FramingMode,
  MicMonitorSample,
  QualityPreset,
  RecordingConfig,
  RecordingTelemetry,
  Rect,
  ServiceStatus,
  VideoCompressionTier,
} from "../types";
import { CustomSelect } from "./CustomSelect";
import { RecordOptionsModal } from "./RecordOptionsModal";
import { ToggleSwitch } from "./ToggleSwitch";

const IS_MAC = navigator.userAgent.includes("Mac");

const COMPRESSION_TIERS: Record<
  VideoCompressionTier,
  { label: string; factor: number; rateLabel: string }
> = {
  compact: { label: "Compact", factor: 0.5, rateLabel: "~3–6 MB/min" },
  balanced: { label: "Balanced", factor: 1.0, rateLabel: "~6–14 MB/min" },
  high: { label: "High", factor: 1.6, rateLabel: "~14–28 MB/min" },
};

const FRAMING_LABELS: Record<FramingMode, string> = {
  desktop16x9: "Desktop 16:9",
  portrait9x16: "Portrait 9:16",
  custom_region: "Custom region",
  dual_mode: "Dual Mode · 16:9 + 9:16",
};

interface RecorderPanelProps {
  visible?: boolean;
  displays: DisplayInfo[];
  encoders: EncoderCapability[];
  settings: AppSettings;
  onUpdateSettings: (next: AppSettings) => Promise<void>;
  onToast: (msg: string) => void;
  quickRecordRequest?: number;
  onQuickRecordConsumed?: () => void;
  openOptionsRequest?: number;
  onRecordingCompleted?: (completed: CompletedRecording) => void;
}

function formatDuration(ms: number): string {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

export function RecorderPanel({
  visible = true,
  displays,
  encoders,
  settings,
  onUpdateSettings,
  onToast,
  quickRecordRequest = 0,
  onQuickRecordConsumed,
  openOptionsRequest = 0,
  onRecordingCompleted,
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
  const [busy, setBusy] = useState(false);
  const [finalizing, setFinalizing] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const [mobileOffsetRatio, setMobileOffsetRatio] = useState<number>(0);
  const [customRegion, setCustomRegion] = useState<Rect | null>(null);
  const [autoStartTrigger, setAutoStartTrigger] = useState(0);
  const pendingAutoStartRef = useRef<{ rect: Rect; offsetRatio?: number } | null>(null);
  const [compressionTier, setCompressionTier] = useState<VideoCompressionTier>("balanced");
  const [recordOptionsOpen, setRecordOptionsOpen] = useState<boolean>(false);
  const [previewNonce, setPreviewNonce] = useState(0);
  const [previewRefresh, setPreviewRefresh] = useState(0);
  const [previewError, setPreviewError] = useState(false);
  const [agentRecording, setAgentRecording] = useState<boolean>(false);
  const quickRecordHandledRef = useRef(0);
  const openOptionsHandledRef = useRef(0);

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

  useEffect(() => {
    void refreshMics();
  }, [refreshMics]);

  useEffect(() => {
    if (!openOptionsRequest || openOptionsHandledRef.current === openOptionsRequest) return;
    openOptionsHandledRef.current = openOptionsRequest;
    setRecordOptionsOpen(true);
  }, [openOptionsRequest]);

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
    const unTel = subscribeTauriEvent<RecordingTelemetry>("recording-telemetry", (e) => {
      setTelemetry(e.payload);
    });

    const unMic = subscribeTauriEvent<MicMonitorSample>("mic-monitor-level", (e) => {
      setMicMonitorSample(e.payload);
    });

    const unRegion = subscribeTauriEvent<{
      rect: Rect;
      auto_start?: boolean;
      offset_ratio?: number;
    }>("recording-region-selected", (e) => {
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
    });

    const unFin = subscribeTauriEvent("recording-finalizing", () => {
      setFinalizing(true);
    });

    const unFail = subscribeTauriEvent<string>("recording-failed", (e) => {
      setFinalizing(false);
      setTelemetry(null);
      setShowGuide(false);
      onToast(e.payload || "Recording stopped with an error");
    });

    const unDone = subscribeTauriEvent<CompletedRecording>("recording-completed", (e) => {
      setFinalizing(false);
      setTelemetry(null);
      setShowGuide(false);
      onToast(
        e.payload.is_dual_mode
          ? "Dual Mode master ready - review & export Desktop + Mobile"
          : "Recording ready to save",
      );
      onRecordingCompleted?.(e.payload);
    });

    return () => {
      unTel();
      unFin();
      unFail();
      unMic();
      unRegion();
      unDone();
    };
  }, [onToast, onRecordingCompleted]);

  // Pre-record live microphone tester: automatically monitors the selected mic BEFORE recording starts
  useEffect(() => {
    if (visible && captureMic && telemetry === null) {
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
  }, [visible, captureMic, selectedMicId, telemetry === null]);

  useEffect(() => {
    if (visible && captureMic && telemetry === null) {
      void invoke("update_mic_monitor_gain", { gain: micGain }).catch(() => {});
    }
  }, [visible, micGain, captureMic, telemetry]);

  // Only show the passive click-through live guide while configuring if the user explicitly
  // toggles "Show Live Guides" ON. (When clicking Resize Frame or Start Recording, the
  // interactive draggable RegionPickerView opens so you can drag/resize every edge!)
  useEffect(() => {
    if (telemetry !== null) return; // Recording-in-progress owns the live guide
    const disp = displays.find((d) => d.id === selectedDisplayId) ?? displays[0];
    if (!visible || !disp || !showGuide) {
      void invoke("hide_portrait_guide").catch(() => {});
      return;
    }

    if (framingMode === "dual_mode") {
      void invoke("show_portrait_guide", {
        displayId: disp.id,
        offsetRatio: mobileOffsetRatio,
        outerRect: customRegion,
        recording: false,
      }).catch(() => {});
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
        recording: false,
      }).catch(() => {});
    } else if (framingMode === "custom_region" && customRegion) {
      void invoke("show_recording_frame", {
        displayId: disp.id,
        rect: customRegion,
        label: `Custom Region (${customRegion.width}×${customRegion.height})`,
        recording: false,
      }).catch(() => {});
    } else {
      void invoke("hide_portrait_guide").catch(() => {});
    }
  }, [visible, framingMode, showGuide, selectedDisplayId, mobileOffsetRatio, customRegion, displays, telemetry]);

  const countdownTimerRef = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (countdownTimerRef.current) {
        window.clearInterval(countdownTimerRef.current);
        countdownTimerRef.current = null;
      }
      void invoke("hide_portrait_guide").catch(() => {});
    };
  }, []);

  useEffect(() => {
    if (quickRecordRequest === 0) {
      quickRecordHandledRef.current = 0;
      return;
    }
    if (quickRecordHandledRef.current === quickRecordRequest) return;
    quickRecordHandledRef.current = quickRecordRequest;
    onQuickRecordConsumed?.();
    const disp =
      displays.find((d) => d.id === selectedDisplayId) ??
      displays.find((d) => d.is_primary) ??
      displays[0];
    if (!disp) {
      onToast("Select a display first");
      return;
    }
    if (telemetry !== null || busy) {
      onToast("A recording is already in progress.");
      return;
    }
    void invoke("open_region_picker", {
      displayId: disp.id,
      framingMode,
      autoStart: true,
      offsetRatio: mobileOffsetRatio,
    }).catch((err) => {
      onToast(typeof err === "string" ? err : "Could not open recording frame setup");
    });
  }, [
    quickRecordRequest,
    onQuickRecordConsumed,
    displays,
    selectedDisplayId,
    telemetry,
    busy,
    framingMode,
    mobileOffsetRatio,
    onToast,
  ]);

  const isRecording = telemetry !== null;

  useEffect(() => {
    if (!visible || isRecording || !selectedDisplayId) return;
    let cancelled = false;
    setPreviewError(false);
    setPreviewNonce(0);
    const capturePreview = async () => {
      try {
        const nonce = await invoke<number>("refresh_record_preview", {
          displayId: selectedDisplayId,
        });
        if (!cancelled) {
          setPreviewError(false);
          setPreviewNonce(Number(nonce) || Date.now());
        }
      } catch {
        if (!cancelled) setPreviewError(true);
      }
    };
    void capturePreview();
    return () => {
      cancelled = true;
    };
  }, [visible, isRecording, selectedDisplayId, previewRefresh]);

  useEffect(() => {
    if (!isRecording) {
      setAgentRecording(false);
      return;
    }
    let active = true;
    invoke<ServiceStatus>("get_service_status")
      .then((status) => {
        if (active) setAgentRecording(status.recording_origin?.kind === "agent");
      })
      .catch(() => {
        if (active) setAgentRecording(false);
      });
    const unMcp = subscribeTauriEvent("mcp-state-changed", () => {
      void invoke<ServiceStatus>("get_service_status")
        .then((status) => {
          if (active) setAgentRecording(status.recording_origin?.kind === "agent");
        })
        .catch(() => {});
    });
    return () => {
      active = false;
      unMcp();
    };
  }, [isRecording]);

  const activePreset = presets.find((p) => p.id === selectedPresetId) ?? presets[0];
  const activeDisplay = displays.find((d) => d.id === selectedDisplayId) ?? displays[0];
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
    try {
      // Show capture-excluded recording boundary indicator on ALL modes while recording!
      if (framingMode === "dual_mode") {
        await invoke("show_portrait_guide", {
          displayId: activeDisplay.id,
          offsetRatio: effectiveOffset,
          outerRect: cropRect,
          recording: true,
        });
      } else {
        await invoke("show_recording_frame", {
          displayId: activeDisplay.id,
          rect: cropRect,
          label: frameLabel,
          recording: true,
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
    if (countdownTimerRef.current) {
      window.clearInterval(countdownTimerRef.current);
    }
    let count = 3;
    setCountdownLeft(count);
    void invoke("show_countdown_overlay", { displayId: activeDisplay.id, value: count }).catch(() => {});
    countdownTimerRef.current = window.setInterval(() => {
      count -= 1;
      if (count <= 0) {
        if (countdownTimerRef.current) {
          window.clearInterval(countdownTimerRef.current);
          countdownTimerRef.current = null;
        }
        setCountdownLeft(null);
        void invoke("hide_countdown_overlay")
          .catch(() => {})
          .then(() => beginCaptureNow(overrideRect, overrideOffset));
      } else {
        setCountdownLeft(count);
        void invoke("show_countdown_overlay", { displayId: activeDisplay.id, value: count }).catch(() => {});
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

  const handleStartFromOptions = () => {
    setRecordOptionsOpen(false);
    void handleStartClick();
  };

  const visiblePresets = presets.filter((p) =>
    framingMode === "portrait9x16" ? p.is_portrait : !p.is_portrait,
  );
  const dualPortraitCropH = activeDisplay?.physical_height ?? 1080;
  const dualWillUpscaleMobile = dualPortraitCropH < 1920;
  const previewFraming =
    framingMode === "desktop16x9"
      ? "desktop"
      : framingMode === "portrait9x16"
        ? "portrait"
        : framingMode === "custom_region"
          ? "custom"
          : "dual";
  const selectedPreset = presets.find((p) => p.id === selectedPresetId) ?? presets[0];
  const frameInfo =
    framingMode === "custom_region"
      ? customRegion
        ? `${customRegion.width}×${customRegion.height} · ${fps} fps`
        : "Draw a region before starting"
      : framingMode === "dual_mode"
        ? `16:9 + 9:16 · ${fps} fps`
        : `${selectedPreset?.width ?? (framingMode === "portrait9x16" ? 1080 : 1920)}×${
            selectedPreset?.height ?? (framingMode === "portrait9x16" ? 1920 : 1080)
          } · ${fps} fps`;
  const liveLevel = isRecording ? (telemetry?.mic_level ?? 0) : micMonitorSample.level;
  const livePct = Math.min(100, Math.round(liveLevel * 100));
  const meterBars = Array.from({ length: 14 }, (_, index) => {
    const lit = Math.round((livePct / 100) * 14);
    const active = index < lit;
    const cls = !active ? "" : index >= 12 ? "is-hot" : index >= 10 ? "is-warm" : "is-lit";
    return <i key={index} className={cls} />;
  });
  const recordHotkey = formatHotkeyLabel(settings.record_hotkey, IS_MAC);

  const handleStopRecording = () => {
    if (finalizing) return;
    setFinalizing(true);
    void invoke("stop_recording").catch((err) => {
      setFinalizing(false);
      setTelemetry(null);
      onToast(typeof err === "string" ? err : "Failed to stop recording");
    });
  };

  const handleFrameAction = () => {
    if (framingMode === "dual_mode") {
      void invoke("open_region_picker", {
        displayId: selectedDisplayId,
        framingMode: "dual_mode",
        autoStart: false,
        offsetRatio: mobileOffsetRatio,
      }).catch((err) =>
        onToast(typeof err === "string" ? err : "Could not open recording frame setup"),
      );
    } else {
      void invoke("open_region_picker", { displayId: selectedDisplayId }).catch((err) =>
        onToast(typeof err === "string" ? err : "Could not open recording frame setup"),
      );
    }
  };

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <div className="record-grid">
        <section className="record-stage glass-panel lsr-record-stage">
          <span className="stage-ambient stage-ambient-violet" aria-hidden="true" />

          <header className="record-header">
            <div>
              <span className="eyebrow">
                <span className={`pulse-dot ${isRecording ? "" : "is-muted"}`} />
                {isRecording ? (isPaused ? "Paused" : "Recording") : "Framing preview"}
              </span>
              <h2>{FRAMING_LABELS[framingMode]}</h2>
            </div>
            <div className="flex items-center gap-1.5">
              <div className="segmented" role="tablist" aria-label="Framing mode">
                {(
                  [
                    ["desktop16x9", "Desktop"],
                    ["portrait9x16", "Portrait"],
                    ["custom_region", "Custom"],
                    ["dual_mode", "Dual"],
                  ] as Array<[FramingMode, string]>
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    role="tab"
                    aria-selected={framingMode === mode}
                    disabled={isRecording}
                    onClick={() => setFramingMode(mode)}
                    className={framingMode === mode ? "is-active" : ""}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                className="icon-button"
                title="Refresh preview"
                aria-label="Refresh preview"
                disabled={isRecording || previewNonce === 0 && !previewError}
                onClick={() => setPreviewRefresh((value) => value + 1)}
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${previewNonce === 0 && !previewError ? "animate-spin" : ""}`}
                />
              </button>
            </div>
          </header>

          <div className="record-preview lsr-record-preview" data-framing={previewFraming}>
            <div className="record-frame-wrap">
              <div className="record-frame">
                {previewNonce > 0 ? (
                  <img
                    key={previewNonce}
                    src={lsrframeUrl(`/record-preview/${selectedDisplayId}`, previewNonce)}
                    alt=""
                    draggable={false}
                    className="record-live-preview-img"
                    onError={() => {
                      setPreviewNonce(0);
                      setPreviewError(true);
                    }}
                  />
                ) : (
                  <div className="record-live-preview-empty">
                    <Monitor className="h-5 w-5" />
                    <span>
                      {previewError
                        ? "Screen preview unavailable. Check Screen Recording permission."
                        : "Loading live desktop preview…"}
                    </span>
                  </div>
                )}
                <span className="frame-vignette" />
              </div>
              <span className="frame-corner corner-tl" />
              <span className="frame-corner corner-tr" />
              <span className="frame-corner corner-bl" />
              <span className="frame-corner corner-br" />
              <span className="frame-portrait-guide">
                <span>9:16 crop · follows cursor</span>
              </span>
              <span className="frame-label frame-label-top">
                {activeDisplay?.name ?? "Display"}
              </span>
              <span className="frame-label frame-label-bottom">{frameInfo}</span>
            </div>
          </div>

          {isRecording && telemetry && (
            <div className="lsr-record-live-panel glass-float">
              <div className="lsr-record-live-main">
                <span className={`lsr-record-live-dot ${isPaused ? "is-paused" : ""}`} />
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="lsr-record-live-time">
                      {formatDuration(telemetry.elapsed_ms)}
                    </span>
                    <span className="pill-tiny">
                      {isPaused ? "Paused" : "Recording"} · {telemetry.active_encoder}
                    </span>
                    {agentRecording && <span className="pill-tiny">Agent controlled</span>}
                  </div>
                  <div className="lsr-record-live-meta">
                    <span>Dropped {telemetry.dropped_frames}</span>
                    <span>Mic {Math.round(telemetry.mic_level * 100)}%</span>
                    <span>System {Math.round(telemetry.system_level * 100)}%</span>
                  </div>
                </div>
              </div>
              <div className="lsr-record-live-actions">
                {telemetry.mouse_follow && (
                  <button
                    type="button"
                    onClick={() =>
                      void invoke("set_mouse_follow_paused", {
                        paused: !telemetry.mouse_follow_paused,
                      }).catch((err) =>
                        onToast(typeof err === "string" ? err : "Could not update 9:16 follow"),
                      )
                    }
                    title={
                      telemetry.mouse_follow_paused
                        ? "Resume 9:16 mouse-follow"
                        : "Lock portrait position while explaining"
                    }
                    className="button button-glass button-small"
                  >
                    {telemetry.mouse_follow_paused ? (
                      <Lock className="h-3.5 w-3.5" />
                    ) : (
                      <MousePointer2 className="h-3.5 w-3.5" />
                    )}
                    {telemetry.mouse_follow_paused ? "Resume follow" : "Lock 9:16"}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void invoke(isPaused ? "resume_recording" : "pause_recording")}
                  className="button button-glass button-small"
                >
                  {isPaused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
                  {isPaused ? "Resume" : "Pause"}
                </button>
                <button
                  type="button"
                  disabled={finalizing}
                  onClick={handleStopRecording}
                  className="button button-primary button-small"
                >
                  <Square className="h-3 w-3 fill-current" />
                  {finalizing ? "Finalizing…" : "Stop"}
                </button>
              </div>
            </div>
          )}

          <div className="record-controls glass-float">
            <div className="audio-monitor">
              <span className="audio-icon">
                <Mic className="h-3.5 w-3.5" />
              </span>
              <div className="audio-monitor-copy">
                <div className="audio-labels">
                  <span>{captureMic ? (isRecording ? "Mic level" : "Mic test") : "Mic off"}</span>
                  <span className="mono">
                    {captureMic
                      ? isRecording
                        ? `${livePct}%`
                        : `${Math.round(micMonitorSample.db)} dB`
                      : "-"}
                  </span>
                </div>
                <div className="level-meter" aria-hidden="true">
                  {captureMic ? meterBars : Array.from({ length: 14 }, (_, i) => <i key={i} />)}
                </div>
              </div>
            </div>

            <button
              className={`record-button ${isRecording ? "is-recording" : ""}`}
              type="button"
              disabled={
                isRecording
                  ? finalizing
                  : busy || countdownLeft !== null || !activePreset?.selectable
              }
              onClick={() => {
                if (isRecording) {
                  handleStopRecording();
                } else {
                  void handleStartClick();
                }
              }}
            >
              <span className="record-dot" />
              <span>
                {isRecording
                  ? finalizing
                    ? "Finalizing video…"
                    : "Stop recording"
                  : countdownLeft !== null
                    ? `Starting in ${countdownLeft}…`
                    : finalizing
                      ? "Finalizing video…"
                      : busy
                        ? "Opening frame…"
                        : "Start recording"}
              </span>
              <kbd>
                {isRecording && telemetry ? formatDuration(telemetry.elapsed_ms) : recordHotkey}
              </kbd>
            </button>

            <div className="record-mini-actions">
              <button
                type="button"
                title={`System audio ${captureSystemAudio ? "on" : "off"}`}
                aria-label="Toggle system audio"
                aria-pressed={captureSystemAudio}
                disabled={isRecording}
                onClick={() => setCaptureSystemAudio((value) => !value)}
                className={`icon-button ${captureSystemAudio ? "is-on" : ""}`}
              >
                <Volume2 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                title={`Cursor ${showCursor ? "visible" : "hidden"}`}
                aria-label="Toggle cursor capture"
                aria-pressed={showCursor}
                disabled={isRecording}
                onClick={() => setShowCursor((value) => !value)}
                className={`icon-button ${showCursor ? "is-on" : ""}`}
              >
                <MousePointer2 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                title={`Countdown ${useCountdown ? "on" : "off"}`}
                aria-label="Toggle countdown"
                aria-pressed={useCountdown}
                disabled={isRecording}
                onClick={() => setUseCountdown((value) => !value)}
                className={`icon-button ${useCountdown ? "is-on" : ""}`}
              >
                <span className="countdown-glyph">3·2·1</span>
              </button>
            </div>
          </div>
        </section>

        <aside className="record-inspector">
          <section className="inspector-card glass-panel">
            <div className="inspector-head">
              <div>
                <span className="eyebrow">Source</span>
                <h3>Capture setup</h3>
              </div>
              <span className="pill-tiny">
                {encoders[0]?.hardware_accelerated === false ? "Software" : "Hardware"}
              </span>
            </div>

            <label className="lsr-select-field">
              <span className="lsr-field-label">Display</span>
              <CustomSelect
                ariaLabel="Display"
                disabled={isRecording}
                value={String(selectedDisplayId)}
                onChange={(value) => {
                  const nextId = Number(value);
                  setSelectedDisplayId(nextId);
                  setCustomRegion(null);
                  void onUpdateSettings({ ...settings, selected_display_id: nextId });
                }}
                options={displays.map((display) => ({
                  value: String(display.id),
                  label: display.name,
                  description: `${display.physical_width}×${display.physical_height} (${display.scale_factor}×)`,
                }))}
              />
            </label>

            <div className="summary-chips">
              <span>
                {activePreset?.width ?? "?"}×{activePreset?.height ?? "?"}
              </span>
              <span>{fps} fps</span>
              <span>{encoders[0]?.hardware_accelerated === false ? "CPU" : "H.264"}</span>
            </div>

            <div className="lsr-inspector-actions">
              <div>
                <strong className="block text-[12.5px] font-semibold text-[#e7e9ef]">
                  Recording area
                </strong>
                <span className="lsr-inspector-muted">
                  {framingMode === "custom_region"
                    ? customRegion
                      ? `${customRegion.width}×${customRegion.height} at ${customRegion.x}, ${customRegion.y}`
                      : "No region selected"
                    : framingMode === "dual_mode"
                      ? customRegion
                        ? `Frame ${customRegion.width}×${customRegion.height}`
                        : "Full display"
                      : framingMode === "portrait9x16"
                        ? "Centered portrait crop"
                        : "Full display"}
                </span>
              </div>
              {(framingMode === "custom_region" || framingMode === "dual_mode") && (
                <button
                  type="button"
                  disabled={isRecording}
                  onClick={handleFrameAction}
                  className="button button-glass button-small"
                >
                  <Crop className="h-3.5 w-3.5" />
                  {framingMode === "dual_mode"
                    ? "Resize frame"
                    : customRegion
                      ? "Adjust region"
                      : "Select region"}
                </button>
              )}
            </div>

            {framingMode === "dual_mode" && (
              <>
                <div className="lsr-inline-toggle-row">
                  <span className="inline-flex items-center gap-1.5">
                    <Eye className="h-3.5 w-3.5 text-rose-300" />
                    Show 16:9 + 9:16 live guides
                  </span>
                  <ToggleSwitch
                    ariaLabel="Show 16:9 + 9:16 live guides"
                    checked={showGuide}
                    onChange={(checked) => setShowGuide(checked)}
                  />
                </div>
                <div className="lsr-inspector-note is-rose">
                  <strong>Mouse-follow 9:16:</strong> the desktop frame stays the recording
                  container while the mobile crop pans smoothly with a cursor dead zone. Use{" "}
                  <strong>Lock 9:16</strong> on the recording pill to pause panning while
                  explaining.
                </div>
                <div
                  className={`lsr-inspector-note ${dualWillUpscaleMobile ? "is-amber" : ""}`}
                >
                  {dualWillUpscaleMobile
                    ? `Display height (${dualPortraitCropH}px) is under 1920px, so mobile export targets crisp 720×1280 instead of upscaling.`
                    : `Hi-res Retina master: crisp 1080×1920 mobile crop with no upscaling.`}
                </div>
              </>
            )}

            {framingMode === "custom_region" && (
              <div className="lsr-inspector-note">
                Drag to draw on the capture frame, then drag corners or the box itself to adjust
                before recording.
              </div>
            )}
          </section>

          <section className="inspector-card glass-panel">
            <div className="inspector-head">
              <div>
                <span className="eyebrow">Audio</span>
                <h3>Voice and system</h3>
              </div>
              <span className="pill-tiny">
                {(captureMic ? 1 : 0) + (captureSystemAudio ? 1 : 0)} on
              </span>
            </div>

            <div className="toggle-row">
              <span className="row-icon is-rose">
                <Mic className="h-3.5 w-3.5" />
              </span>
              <div className="row-copy">
                <strong>Microphone</strong>
                <small>{captureMic ? "Live input enabled" : "Microphone is off"}</small>
              </div>
              <ToggleSwitch
                ariaLabel="Microphone Input"
                disabled={isRecording}
                checked={captureMic}
                onChange={(checked) => setCaptureMic(checked)}
              />
            </div>

            {captureMic && (
              <>
                <div className="lsr-select-field">
                  <div className="flex items-center justify-between gap-2">
                    <span className="lsr-field-label">Input device</span>
                    <button
                      type="button"
                      onClick={() => void refreshMics()}
                      title="Refresh microphones"
                      aria-label="Refresh microphones"
                      className="text-[var(--muted)] hover:text-[var(--text)]"
                    >
                      <RefreshCw className="h-3 w-3" />
                    </button>
                  </div>
                  <CustomSelect
                    ariaLabel="Microphone Input"
                    disabled={isRecording}
                    value={selectedMicId}
                    onChange={(nextId) => {
                      setSelectedMicId(nextId);
                      void onUpdateSettings({
                        ...settings,
                        selected_mic_device_id: nextId || null,
                      });
                    }}
                    options={
                      mics.length === 0
                        ? [{ value: "", label: "System Default Microphone" }]
                        : mics.map((mic) => ({
                            value: mic.id,
                            label: mic.name,
                            description: mic.is_default
                              ? `${mic.manufacturer} · System Default`
                              : mic.manufacturer,
                          }))
                    }
                  />
                </div>

                <div className="lsr-range-row">
                  <div className="lsr-range-head">
                    <span>{isRecording ? "Live recording level" : "Live mic test"}</span>
                    <span className="mono">
                      {isRecording
                        ? `${livePct}%`
                        : `${Math.round(micMonitorSample.db)} dB`}
                    </span>
                  </div>
                  <div className="level-meter" aria-hidden="true">
                    {meterBars}
                  </div>
                </div>

                <div className="lsr-range-row">
                  <div className="lsr-range-head">
                    <span>Mic input gain</span>
                    <span className="mono">{Math.round(micGain * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={2}
                    step={0.05}
                    disabled={isRecording}
                    value={micGain}
                    onChange={(e) => setMicGain(Number(e.target.value))}
                  />
                </div>

                <div className="lsr-inline-toggle-row">
                  <span>Voice limiter (anti-clipping)</span>
                  <ToggleSwitch
                    ariaLabel="Voice Limiter"
                    disabled={isRecording}
                    checked={voiceLimiter}
                    onChange={(checked) => setVoiceLimiter(checked)}
                  />
                </div>
              </>
            )}

            <div className="toggle-row">
              <span className="row-icon is-sky">
                <Volume2 className="h-3.5 w-3.5" />
              </span>
              <div className="row-copy">
                <strong>System audio</strong>
                <small title={systemAudioDescription()}>{systemAudioDescription()}</small>
              </div>
              <ToggleSwitch
                ariaLabel="System Audio"
                disabled={isRecording}
                checked={captureSystemAudio}
                onChange={(checked) => setCaptureSystemAudio(checked)}
              />
            </div>

            <div className="toggle-row">
              <span className="row-icon is-violet">
                <FileAudio className="h-3.5 w-3.5" />
              </span>
              <div className="row-copy">
                <strong>Separate audio file</strong>
                <small>Standalone .{settings.separate_audio_format} for transcription</small>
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

            <div className="mt-1.5 grid grid-cols-2 gap-2">
              <div className="lsr-inline-toggle-row !mt-0 !border-t-0 !pt-0">
                <span>Cursor</span>
                <ToggleSwitch
                  ariaLabel="Show Cursor"
                  disabled={isRecording}
                  checked={showCursor}
                  onChange={(checked) => setShowCursor(checked)}
                />
              </div>
              <div className="lsr-inline-toggle-row !mt-0 !border-t-0 !pt-0">
                <span>3·2·1 countdown</span>
                <ToggleSwitch
                  ariaLabel="3-2-1 Countdown"
                  disabled={isRecording}
                  checked={useCountdown}
                  onChange={(checked) => setUseCountdown(checked)}
                />
              </div>
            </div>
          </section>

          <section className="inspector-card glass-panel">
            <div className="inspector-head">
              <div>
                <span className="eyebrow">Output</span>
                <h3>Quality</h3>
              </div>
              <span className="pill-tiny">
                {activePreset ? `${activePreset.width}×${activePreset.height}` : "No preset"}
              </span>
            </div>

            <label className="lsr-select-field">
              <span className="lsr-field-label">Quality preset (no upscaling)</span>
              <CustomSelect
                ariaLabel="Quality Preset"
                disabled={isRecording}
                value={selectedPresetId}
                onChange={(value) => setSelectedPresetId(value as QualityPreset["id"])}
                options={visiblePresets.map((preset) => ({
                  value: preset.id,
                  label: preset.label,
                  description: `${preset.width}×${preset.height}${
                    preset.selectable ? "" : " · unavailable"
                  }${preset.warning ? ` · ${preset.warning}` : ""}`,
                }))}
              />
            </label>

            {activePreset?.warning && (
              <div className="lsr-inspector-note is-amber">{activePreset.warning}</div>
            )}

            <div className="lsr-segmented-row mt-2.5">
              <span className="lsr-field-label">Frame rate</span>
              <div className="segmented segmented-small">
                {[30, 60].map((rate) => (
                  <button
                    key={rate}
                    type="button"
                    disabled={isRecording}
                    onClick={() => setFps(rate)}
                    className={fps === rate ? "is-active" : ""}
                  >
                    {rate} fps
                  </button>
                ))}
              </div>
            </div>

            <div className="lsr-segmented-row mt-2.5">
              <span className="lsr-field-label">Compression</span>
              <div className="segmented segmented-small">
                {(["compact", "balanced", "high"] as const).map((tier) => (
                  <button
                    key={tier}
                    type="button"
                    disabled={isRecording}
                    onClick={() => setCompressionTier(tier)}
                    className={compressionTier === tier ? "is-active" : ""}
                  >
                    {COMPRESSION_TIERS[tier].label}
                  </button>
                ))}
              </div>
            </div>

            <div className="estimate-row">
              <span>Estimated size</span>
              <span className="mono">{COMPRESSION_TIERS[compressionTier].rateLabel}</span>
            </div>
            <div className="estimate-row !mt-0 !border-t-0 !pt-1">
              <span>Active encoder</span>
              <span className="mono truncate pl-2 text-right">
                {encoders[0]?.display_name ?? "VideoToolbox HW"}
              </span>
            </div>
          </section>
        </aside>
      </div>

      {recordOptionsOpen && (
        <RecordOptionsModal
          displays={displays}
          selectedDisplayId={selectedDisplayId}
          onSelectDisplay={(nextId) => {
            setSelectedDisplayId(nextId);
            setCustomRegion(null);
            void onUpdateSettings({ ...settings, selected_display_id: nextId });
          }}
          framingMode={framingMode}
          onFramingModeChange={setFramingMode}
          presets={visiblePresets}
          selectedPresetId={selectedPresetId}
          onSelectPreset={setSelectedPresetId}
          fps={fps}
          onFpsChange={setFps}
          compressionTier={compressionTier}
          onCompressionTierChange={setCompressionTier}
          captureMic={captureMic}
          onCaptureMicChange={setCaptureMic}
          mics={mics}
          selectedMicId={selectedMicId}
          onSelectMic={(nextId) => {
            setSelectedMicId(nextId);
            void onUpdateSettings({ ...settings, selected_mic_device_id: nextId || null });
          }}
          captureSystemAudio={captureSystemAudio}
          onCaptureSystemAudioChange={setCaptureSystemAudio}
          saveSeparateAudio={settings.save_separate_audio}
          onSaveSeparateAudioChange={(checked) =>
            void onUpdateSettings({ ...settings, save_separate_audio: checked })
          }
          separateAudioFormat={settings.separate_audio_format}
          showCursor={showCursor}
          onShowCursorChange={setShowCursor}
          useCountdown={useCountdown}
          onUseCountdownChange={setUseCountdown}
          activeDisplay={activeDisplay}
          activePreset={activePreset}
          onClose={() => setRecordOptionsOpen(false)}
          onStart={handleStartFromOptions}
        />
      )}
    </div>
  );
}
