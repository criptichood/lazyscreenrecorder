import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

import { formatHotkeyLabel } from "../hotkey";
import { subscribeTauriEvent } from "../platform";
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
import { RecordOptionsModal } from "./RecordOptionsModal";
import { RecordInspector } from "./recorder/RecordInspector";
import { RecordStage } from "./recorder/RecordStage";
import { IS_MAC, computeRecordingGeometry } from "./recorder/constants";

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

    const geometry = computeRecordingGeometry({
      activeDisplay,
      activePreset,
      framingMode,
      chosenRect: overrideRect ?? customRegion,
      fps,
      compressionTier,
    });
    if ("error" in geometry) {
      onToast(geometry.error);
      return;
    }

    const effectiveOffset = overrideOffset ?? mobileOffsetRatio;
    const { cropRect, outW, outH, bitrateMbps, frameLabel } = geometry;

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

  const handleSelectDisplay = (nextId: number) => {
    setSelectedDisplayId(nextId);
    setCustomRegion(null);
    void onUpdateSettings({ ...settings, selected_display_id: nextId });
  };

  const handleSelectMic = (nextId: string) => {
    setSelectedMicId(nextId);
    void onUpdateSettings({ ...settings, selected_mic_device_id: nextId || null });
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
        <RecordStage
          framingMode={framingMode}
          onFramingModeChange={setFramingMode}
          selectedDisplayId={selectedDisplayId}
          activeDisplay={activeDisplay}
          previewFraming={previewFraming}
          previewNonce={previewNonce}
          previewError={previewError}
          onRefreshPreview={() => setPreviewRefresh((value) => value + 1)}
          onPreviewError={() => {
            setPreviewNonce(0);
            setPreviewError(true);
          }}
          frameInfo={frameInfo}
          isRecording={isRecording}
          isPaused={isPaused}
          telemetry={telemetry}
          agentRecording={agentRecording}
          finalizing={finalizing}
          busy={busy}
          countdownLeft={countdownLeft}
          presetSelectable={Boolean(activePreset?.selectable)}
          captureMic={captureMic}
          livePct={livePct}
          micMonitorSample={micMonitorSample}
          meterBars={meterBars}
          recordHotkey={recordHotkey}
          captureSystemAudio={captureSystemAudio}
          onToggleSystemAudio={() => setCaptureSystemAudio((value) => !value)}
          showCursor={showCursor}
          onToggleCursor={() => setShowCursor((value) => !value)}
          useCountdown={useCountdown}
          onToggleCountdown={() => setUseCountdown((value) => !value)}
          onStartRecording={() => void handleStartClick()}
          onStopRecording={handleStopRecording}
          onToast={onToast}
        />

        <RecordInspector
          displays={displays}
          encoders={encoders}
          settings={settings}
          isRecording={isRecording}
          selectedDisplayId={selectedDisplayId}
          onSelectDisplay={handleSelectDisplay}
          framingMode={framingMode}
          customRegion={customRegion}
          onFrameAction={handleFrameAction}
          showGuide={showGuide}
          onShowGuideChange={setShowGuide}
          dualPortraitCropH={dualPortraitCropH}
          dualWillUpscaleMobile={dualWillUpscaleMobile}
          captureMic={captureMic}
          onCaptureMicChange={setCaptureMic}
          mics={mics}
          selectedMicId={selectedMicId}
          onSelectMic={handleSelectMic}
          onRefreshMics={() => void refreshMics()}
          livePct={livePct}
          micMonitorSample={micMonitorSample}
          meterBars={meterBars}
          micGain={micGain}
          onMicGainChange={setMicGain}
          voiceLimiter={voiceLimiter}
          onVoiceLimiterChange={setVoiceLimiter}
          captureSystemAudio={captureSystemAudio}
          onCaptureSystemAudioChange={setCaptureSystemAudio}
          onSaveSeparateAudioChange={(checked) =>
            void onUpdateSettings({ ...settings, save_separate_audio: checked })
          }
          showCursor={showCursor}
          onShowCursorChange={setShowCursor}
          useCountdown={useCountdown}
          onUseCountdownChange={setUseCountdown}
          visiblePresets={visiblePresets}
          selectedPresetId={selectedPresetId}
          activePreset={activePreset}
          onSelectPreset={setSelectedPresetId}
          fps={fps}
          onFpsChange={setFps}
          compressionTier={compressionTier}
          onCompressionTierChange={setCompressionTier}
        />
      </div>

      {recordOptionsOpen && (
        <RecordOptionsModal
          displays={displays}
          selectedDisplayId={selectedDisplayId}
          onSelectDisplay={handleSelectDisplay}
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
          onSelectMic={handleSelectMic}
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
