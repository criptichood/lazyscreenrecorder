import { useEffect } from "react";
import {
  Clapperboard,
  Columns2,
  Crop,
  FileAudio,
  Mic,
  Monitor,
  Smartphone,
  Volume2,
  X,
} from "lucide-react";

import type {
  AudioInputDevice,
  DisplayInfo,
  FramingMode,
  QualityPreset,
  VideoCompressionTier,
} from "../types";
import { CustomSelect } from "./CustomSelect";
import { ToggleSwitch } from "./ToggleSwitch";
import { systemAudioDescription } from "../platform";

const FRAMING_OPTIONS: Array<{
  id: FramingMode;
  label: string;
  sub: string;
  icon: typeof Monitor;
}> = [
  { id: "desktop16x9", label: "Desktop", sub: "16:9", icon: Monitor },
  { id: "portrait9x16", label: "Portrait", sub: "9:16", icon: Smartphone },
  { id: "custom_region", label: "Custom", sub: "Adjustable", icon: Crop },
  { id: "dual_mode", label: "Dual Mode", sub: "16:9 + 9:16", icon: Columns2 },
];

const COMPRESSION_TIERS: Array<{
  id: VideoCompressionTier;
  label: string;
  rate: string;
}> = [
  { id: "compact", label: "Compact", rate: "~3–6 MB/min" },
  { id: "balanced", label: "Balanced", rate: "~6–14 MB/min" },
  { id: "high", label: "High", rate: "~14–28 MB/min" },
];

interface RecordOptionsModalProps {
  displays: DisplayInfo[];
  selectedDisplayId: number;
  onSelectDisplay: (id: number) => void;
  framingMode: FramingMode;
  onFramingModeChange: (mode: FramingMode) => void;
  presets: QualityPreset[];
  selectedPresetId: QualityPreset["id"];
  onSelectPreset: (id: QualityPreset["id"]) => void;
  fps: number;
  onFpsChange: (fps: number) => void;
  compressionTier: VideoCompressionTier;
  onCompressionTierChange: (tier: VideoCompressionTier) => void;
  captureMic: boolean;
  onCaptureMicChange: (value: boolean) => void;
  mics: AudioInputDevice[];
  selectedMicId: string;
  onSelectMic: (id: string) => void;
  captureSystemAudio: boolean;
  onCaptureSystemAudioChange: (value: boolean) => void;
  saveSeparateAudio: boolean;
  onSaveSeparateAudioChange: (value: boolean) => void;
  separateAudioFormat: string;
  showCursor: boolean;
  onShowCursorChange: (value: boolean) => void;
  useCountdown: boolean;
  onUseCountdownChange: (value: boolean) => void;
  activeDisplay?: DisplayInfo;
  activePreset?: QualityPreset;
  onClose: () => void;
  onStart: () => void;
}

export function RecordOptionsModal({
  displays,
  selectedDisplayId,
  onSelectDisplay,
  framingMode,
  onFramingModeChange,
  presets,
  selectedPresetId,
  onSelectPreset,
  fps,
  onFpsChange,
  compressionTier,
  onCompressionTierChange,
  captureMic,
  onCaptureMicChange,
  mics,
  selectedMicId,
  onSelectMic,
  captureSystemAudio,
  onCaptureSystemAudioChange,
  saveSeparateAudio,
  onSaveSeparateAudioChange,
  separateAudioFormat,
  showCursor,
  onShowCursorChange,
  useCountdown,
  onUseCountdownChange,
  activeDisplay,
  activePreset,
  onClose,
  onStart,
}: RecordOptionsModalProps) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-[160] flex items-center justify-center bg-black/55 p-4 backdrop-blur-sm"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="New Recording options"
        className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-panel)] shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-rose-600/15 text-rose-500">
              <Clapperboard className="h-4 w-4" />
            </div>
            <div>
              <div className="text-sm font-semibold">New Recording</div>
              <div className="text-[11px] text-[var(--text-muted)]">
                Choose framing, quality and audio before opening the capture frame.
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close recording options"
            className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-black/5 dark:hover:bg-white/10"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-5 py-5">
          <section className="space-y-3">
            <h3 className="text-xs font-semibold">Source &amp; Framing</h3>
            <div className="flex flex-col gap-1.5 text-xs">
              <span className="font-medium text-[var(--text-muted)]">Display</span>
              <CustomSelect
                ariaLabel="Display"
                value={String(selectedDisplayId)}
                onChange={(value) => onSelectDisplay(Number(value))}
                options={displays.map((display) => ({
                  value: String(display.id),
                  label: display.name,
                  description: `${display.physical_width}×${display.physical_height} (${display.scale_factor}×)`,
                }))}
              />
            </div>

            <div className="space-y-1.5">
              <div className="text-xs font-medium text-[var(--text-muted)]">Framing Mode</div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {FRAMING_OPTIONS.map(({ id, label, sub, icon: Icon }) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => onFramingModeChange(id)}
                    className={`flex flex-col gap-1 rounded-xl border px-2.5 py-2 text-left text-xs font-medium transition ${
                      framingMode === id
                        ? "border-rose-500 bg-rose-500/10 text-rose-500"
                        : "border-[var(--border-subtle)] hover:bg-black/5 dark:hover:bg-white/5"
                    }`}
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    <div>{label}</div>
                    <div className="text-[10px] opacity-70">{sub}</div>
                  </button>
                ))}
              </div>
              {framingMode === "dual_mode" && (
                <p className="rounded-lg border border-rose-500/25 bg-rose-500/5 px-2.5 py-2 text-[11px] leading-relaxed text-[var(--text-muted)]">
                  Dual Mode records one desktop master and auto-reframes a mouse-following 9:16
                  portrait crop for mobile.
                </p>
              )}
              {framingMode === "custom_region" && (
                <p className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-bg)] px-2.5 py-2 text-[11px] leading-relaxed text-[var(--text-muted)]">
                  You&apos;ll drag out the custom capture region on screen after pressing Start.
                </p>
              )}
            </div>
          </section>

          <section className="space-y-3">
            <h3 className="text-xs font-semibold">Quality</h3>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5 text-xs">
                <span className="font-medium text-[var(--text-muted)]">Quality Preset</span>
                <CustomSelect
                  ariaLabel="Quality Preset"
                  value={selectedPresetId}
                  onChange={(value) => onSelectPreset(value as QualityPreset["id"])}
                  options={presets.map((preset) => ({
                    value: preset.id,
                    label: preset.label,
                    description: `${preset.width}×${preset.height}${preset.warning ? ` · ${preset.warning}` : ""}`,
                  }))}
                />
              </div>

              <div className="space-y-2.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-[var(--text-muted)]">Frame Rate</span>
                  <div className="inline-flex rounded-lg border border-[var(--border-subtle)] p-0.5 text-[11px]">
                    {[30, 60].map((rate) => (
                      <button
                        key={rate}
                        type="button"
                        onClick={() => onFpsChange(rate)}
                        className={`rounded-md px-2 py-0.5 font-medium ${
                          fps === rate ? "bg-rose-600 text-white" : "text-[var(--text-muted)]"
                        }`}
                      >
                        {rate} fps
                      </button>
                    ))}
                  </div>
                </div>
                <div className="space-y-1.5">
                  <div className="font-medium text-[var(--text-muted)]">Compression</div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {COMPRESSION_TIERS.map((tier) => (
                      <button
                        key={tier.id}
                        type="button"
                        onClick={() => onCompressionTierChange(tier.id)}
                        className={`rounded-lg border px-2 py-1.5 text-center transition ${
                          compressionTier === tier.id
                            ? "border-rose-500 bg-rose-500/10 text-rose-500"
                            : "border-[var(--border-subtle)] hover:bg-black/5 dark:hover:bg-white/5"
                        }`}
                      >
                        <div className="text-[11px] font-semibold">{tier.label}</div>
                        <div className="font-mono text-[9px] opacity-75">{tier.rate}</div>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </section>

          <section className="space-y-3">
            <h3 className="text-xs font-semibold">Audio &amp; Capture</h3>

            <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] p-3.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-2 font-medium">
                  <Mic className="h-4 w-4 text-rose-500" />
                  Microphone Input
                </span>
                <ToggleSwitch
                  ariaLabel="Microphone Input"
                  checked={captureMic}
                  onChange={onCaptureMicChange}
                />
              </div>
              {captureMic && (
                <CustomSelect
                  ariaLabel="Microphone Input"
                  value={selectedMicId}
                  onChange={onSelectMic}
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
              )}
            </div>

            <div className="flex items-center justify-between rounded-xl border border-[var(--border-subtle)] p-3.5 text-xs">
              <div className="flex items-center gap-2.5">
                <Volume2 className="h-4 w-4 text-sky-500" />
                <div>
                  <div className="font-medium">System Audio</div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    {systemAudioDescription()}
                  </div>
                </div>
              </div>
              <ToggleSwitch
                ariaLabel="System Audio"
                checked={captureSystemAudio}
                onChange={onCaptureSystemAudioChange}
              />
            </div>

            <div className="flex items-center justify-between rounded-xl border border-[var(--border-subtle)] p-3.5 text-xs">
              <div className="flex items-center gap-2.5">
                <FileAudio className="h-4 w-4 text-violet-500" />
                <div>
                  <div className="font-medium">Also Save Separate Audio File</div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    Standalone .{separateAudioFormat} for transcription / Whisper
                  </div>
                </div>
              </div>
              <ToggleSwitch
                ariaLabel="Also Save Separate Audio File"
                checked={saveSeparateAudio}
                onChange={onSaveSeparateAudioChange}
              />
            </div>

            <div className="grid grid-cols-2 gap-2.5 text-xs">
              <div className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] px-3 py-2">
                <span>Show Cursor</span>
                <ToggleSwitch
                  ariaLabel="Show Cursor"
                  checked={showCursor}
                  onChange={onShowCursorChange}
                />
              </div>
              <div className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] px-3 py-2">
                <span>3-2-1 Countdown</span>
                <ToggleSwitch
                  ariaLabel="3-2-1 Countdown"
                  checked={useCountdown}
                  onChange={onUseCountdownChange}
                />
              </div>
            </div>
          </section>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] px-5 py-4">
          <div className="text-[11px] text-[var(--text-muted)]">
            {activeDisplay?.name ?? "Display"} · {activePreset?.width ?? "?"}×
            {activePreset?.height ?? "?"} · {fps}fps
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-[var(--border-subtle)] px-3 py-2 text-xs font-medium hover:bg-black/5 dark:hover:bg-white/5"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!activePreset?.selectable}
              onClick={onStart}
              className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
            >
              <span className="h-2 w-2 rounded-full bg-white" />
              Start Recording
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
