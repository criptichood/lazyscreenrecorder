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
import { systemAudioDescription } from "../platform";
import { CustomSelect } from "./CustomSelect";
import { ToggleSwitch } from "./ToggleSwitch";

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
      className="lsr-modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="New Recording options"
        className="lsr-modal is-wide lsr-record-options"
      >
        <div className="lsr-modal-header">
          <div className="lsr-modal-heading">
            <span className="lsr-modal-icon">
              <Clapperboard className="h-4 w-4" />
            </span>
            <div>
              <h2>New Recording</h2>
              <p>Choose framing, quality, and audio before opening the capture frame.</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close recording options"
            className="lsr-icon-close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="lsr-modal-body">
          <div className="lsr-record-options-grid">
            <section className="inspector-card glass-panel">
              <div className="inspector-head">
                <div>
                  <span className="eyebrow">Source</span>
                  <h3>Framing</h3>
                </div>
              </div>

              <label className="lsr-select-field">
                <span className="lsr-field-label">Display</span>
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
              </label>

              <div className="mt-2.5">
                <div className="lsr-field-label mb-1.5">Framing mode</div>
                <div className="lsr-framing-grid">
                  {FRAMING_OPTIONS.map(({ id, label, sub, icon: Icon }) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => onFramingModeChange(id)}
                      className={`lsr-framing-option ${framingMode === id ? "is-active" : ""}`}
                    >
                      <Icon className="h-4 w-4" />
                      <span>{label}</span>
                      <small>{sub}</small>
                    </button>
                  ))}
                </div>
              </div>

              {framingMode === "dual_mode" && (
                <div className="lsr-inspector-note is-rose !mt-2.5">
                  Dual Mode records one desktop master and auto-reframes a mouse-following 9:16
                  portrait crop for mobile.
                </div>
              )}
              {framingMode === "custom_region" && (
                <div className="lsr-inspector-note !mt-2.5">
                  You will drag out the custom capture region on screen after pressing Start.
                </div>
              )}
            </section>

            <section className="inspector-card glass-panel">
              <div className="inspector-head">
                <div>
                  <span className="eyebrow">Output</span>
                  <h3>Quality</h3>
                </div>
              </div>

              <label className="lsr-select-field">
                <span className="lsr-field-label">Quality preset</span>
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
              </label>

              <div className="lsr-segmented-row mt-2.5">
                <span className="lsr-field-label">Frame rate</span>
                <div className="segmented segmented-small">
                  {[30, 60].map((rate) => (
                    <button
                      key={rate}
                      type="button"
                      onClick={() => onFpsChange(rate)}
                      className={fps === rate ? "is-active" : ""}
                    >
                      {rate} fps
                    </button>
                  ))}
                </div>
              </div>

              <div className="mt-2.5">
                <div className="lsr-field-label mb-1.5">Compression</div>
                <div className="segmented segmented-small w-full">
                  {COMPRESSION_TIERS.map((tier) => (
                    <button
                      key={tier.id}
                      type="button"
                      onClick={() => onCompressionTierChange(tier.id)}
                      className={`flex-1 ${compressionTier === tier.id ? "is-active" : ""}`}
                    >
                      {tier.label}
                    </button>
                  ))}
                </div>
                <div className="lsr-settings-note mt-1.5">
                  {COMPRESSION_TIERS.find((tier) => tier.id === compressionTier)?.rate}
                </div>
              </div>
            </section>

            <section className="inspector-card glass-panel col-span-2">
              <div className="inspector-head">
                <div>
                  <span className="eyebrow">Audio and capture</span>
                  <h3>Voice and system</h3>
                </div>
              </div>

              <div className="toggle-row !pt-0">
                <span className="row-icon is-rose">
                  <Mic className="h-3.5 w-3.5" />
                </span>
                <div className="row-copy">
                  <strong>Microphone input</strong>
                  <small>{captureMic ? "Live input enabled" : "Microphone is off"}</small>
                </div>
                <ToggleSwitch
                  ariaLabel="Microphone Input"
                  checked={captureMic}
                  onChange={onCaptureMicChange}
                />
              </div>

              {captureMic && (
                <div className="lsr-select-field mb-2">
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
                </div>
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
                  checked={captureSystemAudio}
                  onChange={onCaptureSystemAudioChange}
                />
              </div>

              <div className="toggle-row">
                <span className="row-icon is-violet">
                  <FileAudio className="h-3.5 w-3.5" />
                </span>
                <div className="row-copy">
                  <strong>Separate audio file</strong>
                  <small>Standalone .{separateAudioFormat} for transcription or Whisper</small>
                </div>
                <ToggleSwitch
                  ariaLabel="Also Save Separate Audio File"
                  checked={saveSeparateAudio}
                  onChange={onSaveSeparateAudioChange}
                />
              </div>

              <div className="mt-2 grid grid-cols-2 gap-3">
                <div className="lsr-inline-toggle-row !mt-0 !border-t-0 !pt-0">
                  <span>Show cursor</span>
                  <ToggleSwitch
                    ariaLabel="Show Cursor"
                    checked={showCursor}
                    onChange={onShowCursorChange}
                  />
                </div>
                <div className="lsr-inline-toggle-row !mt-0 !border-t-0 !pt-0">
                  <span>3·2·1 countdown</span>
                  <ToggleSwitch
                    ariaLabel="3-2-1 Countdown"
                    checked={useCountdown}
                    onChange={onUseCountdownChange}
                  />
                </div>
              </div>
            </section>
          </div>
        </div>

        <div className="lsr-modal-footer">
          <div className="lsr-settings-note">
            {activeDisplay?.name ?? "Display"} · {activePreset?.width ?? "?"}×
            {activePreset?.height ?? "?"} · {fps} fps
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className="button button-glass button-small">
              Cancel
            </button>
            <button
              type="button"
              disabled={!activePreset?.selectable}
              onClick={onStart}
              className="button button-primary button-small"
            >
              <span className="h-2 w-2 rounded-full bg-white" />
              Start recording
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
