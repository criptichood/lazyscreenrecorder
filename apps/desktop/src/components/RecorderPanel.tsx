import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  AlertTriangle,
  Columns2,
  Cpu,
  Eye,
  FileAudio,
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
  OrphanedRecording,
  QualityPreset,
  RecordingConfig,
  RecordingTelemetry,
} from "../types";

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
  const [selectedDisplayId, setSelectedDisplayId] = useState<number>(
    () => displays.find((d) => d.is_primary)?.id ?? displays[0]?.id ?? 0,
  );
  const [framingMode, setFramingMode] = useState<FramingMode>("desktop16x9");
  const [presets, setPresets] = useState<QualityPreset[]>([]);
  const [selectedPresetId, setSelectedPresetId] = useState<QualityPreset["id"]>("you_tube1080p");
  const [fps, setFps] = useState<number>(60);
  const [mics, setMics] = useState<AudioInputDevice[]>([]);
  const [captureMic, setCaptureMic] = useState<boolean>(true);
  const [selectedMicId, setSelectedMicId] = useState<string>(
    settings.selected_mic_device_id ?? "",
  );
  const [captureSystemAudio, setCaptureSystemAudio] = useState<boolean>(true);
  const [showCursor, setShowCursor] = useState<boolean>(settings.show_cursor);
  const [useCountdown, setUseCountdown] = useState<boolean>(settings.countdown_seconds > 0);
  const [countdownLeft, setCountdownLeft] = useState<number | null>(null);
  const [telemetry, setTelemetry] = useState<RecordingTelemetry | null>(null);
  const [completed, setCompleted] = useState<CompletedRecording | null>(null);
  const [orphans, setOrphans] = useState<OrphanedRecording[]>([]);
  const [busy, setBusy] = useState(false);
  const [exportingDual, setExportingDual] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const [mobileOffsetRatio, setMobileOffsetRatio] = useState<number>(0);
  const [previewNonce, setPreviewNonce] = useState<number>(0);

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
      const list = await invoke<OrphanedRecording[]>("list_orphaned_recordings");
      setOrphans(list);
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

    listen<RecordingTelemetry>("recording-telemetry", (e) => {
      setTelemetry(e.payload);
    }).then((fn) => {
      unTel = fn;
    });

    listen<CompletedRecording>("recording-completed", (e) => {
      setTelemetry(null);
      setCompleted(e.payload);
      setShowGuide(false);
      setPreviewNonce(Date.now());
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
      if (unDone) unDone();
    };
  }, [onToast]);

  // Sync click-through 9:16 Safe-Zone Guide overlay when Dual Mode guide is toggled or nudged
  useEffect(() => {
    if (framingMode === "dual_mode" && showGuide && selectedDisplayId) {
      void invoke("show_portrait_guide", {
        displayId: selectedDisplayId,
        offsetRatio: mobileOffsetRatio,
      });
    } else {
      void invoke("hide_portrait_guide");
    }
  }, [framingMode, showGuide, selectedDisplayId, mobileOffsetRatio]);

  useEffect(() => {
    return () => {
      void invoke("hide_portrait_guide");
    };
  }, []);

  const activePreset = presets.find((p) => p.id === selectedPresetId) ?? presets[0];
  const activeDisplay = displays.find((d) => d.id === selectedDisplayId) ?? displays[0];
  const isRecording = telemetry !== null;
  const isPaused = telemetry?.phase === "paused";

  const beginCaptureNow = async () => {
    if (!activeDisplay || !activePreset) {
      onToast("Select a display and quality preset first");
      return;
    }

    // Compute logical crop rect & output dimensions
    let cropRect = null;
    let outW = activePreset.width;
    let outH = activePreset.height;
    let bitrateMbps =
      fps >= 60 ? activePreset.bitrate_60fps_mbps : activePreset.bitrate_30fps_mbps;

    const lw = activeDisplay.logical_bounds.width;
    const lh = activeDisplay.logical_bounds.height;
    if (framingMode === "dual_mode") {
      // Single Hi-Res Master capture (native physical display pixels, capped cleanly at 3840x2160)
      outW = Math.min(3840, activeDisplay.physical_width) & ~1;
      outH = Math.min(2160, activeDisplay.physical_height) & ~1;
      bitrateMbps = Math.max(20, bitrateMbps);
    } else if (framingMode === "portrait9x16") {
      const cropW = Math.min(lw, Math.round((lh * 9) / 16)) & ~1;
      const cropX = Math.floor((lw - cropW) / 2);
      cropRect = { x: cropX, y: 0, width: cropW, height: lh & ~1 };
    } else if (framingMode === "desktop16x9" && lw / lh < 1.7) {
      const cropH = Math.min(lh, Math.round((lw * 9) / 16)) & ~1;
      const cropY = Math.floor((lh - cropH) / 2);
      cropRect = { x: 0, y: cropY, width: lw & ~1, height: cropH };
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
      capture_system_audio: captureSystemAudio,
      show_cursor: showCursor,
      encoder_preference: settings.encoder_preference,
      save_separate_audio: settings.save_separate_audio,
      separate_audio_format: settings.separate_audio_format,
    };

    setBusy(true);
    setCompleted(null);
    try {
      await invoke("start_recording", { config });
    } catch (err) {
      onToast(typeof err === "string" ? err : "Failed to start recording");
    } finally {
      setBusy(false);
    }
  };

  const handleStartClick = () => {
    if (!useCountdown) {
      void beginCaptureNow();
      return;
    }
    let count = 3;
    setCountdownLeft(count);
    const timer = window.setInterval(() => {
      count -= 1;
      if (count <= 0) {
        window.clearInterval(timer);
        setCountdownLeft(null);
        void beginCaptureNow();
      } else {
        setCountdownLeft(count);
      }
    }, 1000);
  };

  const handleSaveRecording = async (videoPath: string, separateAudioPath: string | null) => {
    try {
      const res = await invoke<{ video_path: string; audio_path: string | null } | null>(
        "save_recording_dialog",
        { videoPath, separateAudioPath },
      );
      if (res) {
        const extra = res.audio_path ? " + separate audio file" : "";
        onToast(`Saved recording${extra}`);
        setCompleted(null);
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

  const visiblePresets = presets.filter((p) =>
    framingMode === "portrait9x16" ? p.is_portrait : !p.is_portrait,
  );
  const dualPortraitCropH = activeDisplay?.physical_height ?? 1080;
  const dualWillUpscaleMobile = dualPortraitCropH < 1920;

  return (
    <div className="flex min-h-0 flex-1 overflow-auto bg-[var(--surface-bg)] p-6">
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-5">
        {/* Crash Recovery Banner */}
        {orphans.length > 0 && !completed && !isRecording && (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs">
            <div className="flex items-center gap-2.5">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" />
              <div>
                <strong>Recovered {orphans.length} staged recording(s):</strong>{" "}
                {orphans[0].filename} ({formatBytes(orphans[0].size_bytes)})
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleSaveRecording(orphans[0].path, null)}
                className="rounded-md bg-amber-600 px-3 py-1 font-medium text-white hover:bg-amber-500"
              >
                Recover & Save
              </button>
              <button
                type="button"
                onClick={() => void handleDiscard(orphans[0].path)}
                className="rounded-md border border-amber-500/40 px-2.5 py-1 hover:bg-amber-500/15"
              >
                Discard
              </button>
            </div>
          </div>
        )}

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
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={exportingDual}
                  onClick={() => void handleExportDual()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  <Save className="h-3.5 w-3.5" />
                  {exportingDual
                    ? "Exporting on GPU…"
                    : `Export & Save Both${completed.separate_audio_path ? " + Audio" : ""}`}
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

            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <div className="flex flex-col gap-1.5 md:col-span-2">
                <span className="text-[11px] font-medium text-[var(--text-muted)]">
                  Desktop Output (16:9 — {activePreset?.width ?? 1920}×{activePreset?.height ?? 1080})
                </span>
                <video
                  src={previewUrl}
                  controls
                  muted
                  className="aspect-video w-full rounded-xl bg-black object-cover ring-1 ring-white/10"
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="text-[11px] font-medium text-[var(--text-muted)]">
                  Mobile Output (9:16 — {completed.height >= 1920 ? "1080×1920 Sharp" : "720×1280"})
                </span>
                <div className="mx-auto aspect-[9/16] h-56 overflow-hidden rounded-xl bg-black ring-2 ring-rose-500/70">
                  <video
                    src={previewUrl}
                    controls
                    muted
                    style={{
                      objectPosition: `${Math.round(((mobileOffsetRatio + 1) / 2) * 100)}% 50%`,
                    }}
                    className="h-full w-full object-cover"
                  />
                </div>
              </div>
            </div>

            <div className="flex flex-col gap-1.5 rounded-xl border border-[var(--border-subtle)] p-3 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-medium">Reframe Mobile 9:16 Horizontal Crop Before Export</span>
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
          </div>
        )}

        {completed && !completed.is_dual_mode && (
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-emerald-500/35 bg-emerald-500/10 p-5">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-sm font-semibold text-emerald-500">
                <Video className="h-4 w-4" />
                Recording Finished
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
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  void handleSaveRecording(completed.video_path, completed.separate_audio_path)
                }
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-500"
              >
                <Save className="h-3.5 w-3.5" />
                Save Recording{completed.separate_audio_path ? " + Audio" : ""}
              </button>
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
                onClick={() => void invoke("stop_recording")}
                className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-4 py-2 text-xs font-medium text-white hover:bg-rose-500"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
                Stop Recording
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

            <label className="flex flex-col gap-1.5 text-xs">
              <span className="font-medium text-[var(--text-muted)]">Display</span>
              <select
                disabled={isRecording}
                value={selectedDisplayId}
                onChange={(e) => setSelectedDisplayId(Number(e.target.value))}
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-3 py-2 text-xs"
              >
                {displays.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} — {d.physical_width}×{d.physical_height} ({d.scale_factor}×)
                  </option>
                ))}
              </select>
            </label>

            <div className="space-y-1.5">
              <div className="text-xs font-medium text-[var(--text-muted)]">Framing Mode</div>
              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  disabled={isRecording}
                  onClick={() => setFramingMode("desktop16x9")}
                  className={`flex flex-col gap-1 rounded-xl border px-3 py-2.5 text-left text-xs font-medium transition ${
                    framingMode === "desktop16x9"
                      ? "border-rose-500 bg-rose-500/10 text-rose-500"
                      : "border-[var(--border-subtle)] hover:bg-black/5 dark:hover:bg-white/5"
                  }`}
                >
                  <Monitor className="h-4 w-4 shrink-0" />
                  <div>Desktop 16:9</div>
                  <div className="text-[10px] opacity-70">YouTube</div>
                </button>
                <button
                  type="button"
                  disabled={isRecording}
                  onClick={() => setFramingMode("portrait9x16")}
                  className={`flex flex-col gap-1 rounded-xl border px-3 py-2.5 text-left text-xs font-medium transition ${
                    framingMode === "portrait9x16"
                      ? "border-rose-500 bg-rose-500/10 text-rose-500"
                      : "border-[var(--border-subtle)] hover:bg-black/5 dark:hover:bg-white/5"
                  }`}
                >
                  <Smartphone className="h-4 w-4 shrink-0" />
                  <div>Portrait 9:16</div>
                  <div className="text-[10px] opacity-70">Shorts / Reels</div>
                </button>
                <button
                  type="button"
                  disabled={isRecording}
                  onClick={() => setFramingMode("dual_mode")}
                  className={`flex flex-col gap-1 rounded-xl border px-3 py-2.5 text-left text-xs font-medium transition ${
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

            {/* Dual Mode Guide Controls & Upscale Warning */}
            {framingMode === "dual_mode" && (
              <div className="space-y-2.5 rounded-xl border border-rose-500/30 bg-rose-500/5 p-3 text-xs">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 font-medium">
                    <Eye className="h-3.5 w-3.5 text-rose-500" />
                    Show Click-Through 9:16 Safe-Zone Guide
                  </span>
                  <input
                    type="checkbox"
                    checked={showGuide}
                    onChange={(e) => setShowGuide(e.target.checked)}
                    className="h-4 w-4"
                  />
                </div>
                <div className="space-y-1">
                  <div className="flex justify-between text-[11px] text-[var(--text-muted)]">
                    <span>Guide Horizontal Position</span>
                    <span className="font-mono">
                      {mobileOffsetRatio === 0
                        ? "Center"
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
                  <input
                    type="checkbox"
                    disabled={isRecording}
                    checked={captureMic}
                    onChange={(e) => setCaptureMic(e.target.checked)}
                    className="h-4 w-4"
                  />
                </div>
              </div>

              {captureMic && (
                <>
                  <select
                    disabled={isRecording}
                    value={selectedMicId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setSelectedMicId(nextId);
                      void onUpdateSettings({ ...settings, selected_mic_device_id: nextId || null });
                    }}
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-2.5 py-2 text-xs"
                  >
                    {mics.length === 0 ? (
                      <option value="">System Default Microphone</option>
                    ) : (
                      mics.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name}
                          {m.is_default ? " (System Default)" : ""}
                        </option>
                      ))
                    )}
                  </select>
                  <div className="space-y-1">
                    <div className="flex justify-between text-[10px] text-[var(--text-muted)]">
                      <span>Live Mic Level</span>
                      <span>{Math.round((telemetry?.mic_level ?? 0) * 100)}%</span>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-black/15 dark:bg-white/10">
                      <div
                        className="h-full bg-emerald-500 transition-all duration-75"
                        style={{
                          width: `${Math.min(100, Math.round((telemetry?.mic_level ?? 0) * 100))}%`,
                        }}
                      />
                    </div>
                  </div>
                </>
              )}
            </div>

            {/* System Audio Toggle */}
            <label className="flex items-center justify-between rounded-xl border border-[var(--border-subtle)] p-3.5 text-xs">
              <div className="flex items-center gap-2.5">
                <Volume2 className="h-4 w-4 text-sky-500" />
                <div>
                  <div className="font-medium">System Audio (macOS 13+)</div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    Captures app/browser audio via ScreenCaptureKit
                  </div>
                </div>
              </div>
              <input
                type="checkbox"
                disabled={isRecording}
                checked={captureSystemAudio}
                onChange={(e) => setCaptureSystemAudio(e.target.checked)}
                className="h-4 w-4"
              />
            </label>

            {/* Separate Audio Export Toggle (Synced with Settings) */}
            <label className="flex items-center justify-between rounded-xl border border-[var(--border-subtle)] p-3.5 text-xs">
              <div className="flex items-center gap-2.5">
                <FileAudio className="h-4 w-4 text-violet-500" />
                <div>
                  <div className="font-medium">Also Save Separate Audio File</div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    Saves standalone .{settings.separate_audio_format} for fast transcription / Whisper
                  </div>
                </div>
              </div>
              <input
                type="checkbox"
                disabled={isRecording}
                checked={settings.save_separate_audio}
                onChange={(e) =>
                  void onUpdateSettings({ ...settings, save_separate_audio: e.target.checked })
                }
                className="h-4 w-4"
              />
            </label>

            {/* Cursor & Countdown */}
            <div className="grid grid-cols-2 gap-2.5 text-xs">
              <label className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] px-3 py-2">
                <span>Show Cursor</span>
                <input
                  type="checkbox"
                  disabled={isRecording}
                  checked={showCursor}
                  onChange={(e) => setShowCursor(e.target.checked)}
                />
              </label>
              <label className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] px-3 py-2">
                <span>3-2-1 Countdown</span>
                <input
                  type="checkbox"
                  disabled={isRecording}
                  checked={useCountdown}
                  onChange={(e) => setUseCountdown(e.target.checked)}
                />
              </label>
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
                  : isRecording
                    ? "Recording in Progress…"
                    : "Start Screen Recording"}
              </button>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
