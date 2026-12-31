import type React from "react";
import { Crop, Eye, FileAudio, Mic, RefreshCw, Volume2 } from "lucide-react";

import { systemAudioDescription } from "../../platform";
import type {
  AppSettings,
  AudioInputDevice,
  DisplayInfo,
  EncoderCapability,
  FramingMode,
  MicMonitorSample,
  QualityPreset,
  Rect,
  VideoCompressionTier,
} from "../../types";
import { CustomSelect } from "../CustomSelect";
import { ToggleSwitch } from "../ToggleSwitch";
import { COMPRESSION_TIERS } from "./constants";

export interface RecordInspectorProps {
  displays: DisplayInfo[];
  encoders: EncoderCapability[];
  settings: AppSettings;
  isRecording: boolean;
  selectedDisplayId: number;
  onSelectDisplay: (nextId: number) => void;
  framingMode: FramingMode;
  customRegion: Rect | null;
  onFrameAction: () => void;
  showGuide: boolean;
  onShowGuideChange: (checked: boolean) => void;
  dualPortraitCropH: number;
  dualWillUpscaleMobile: boolean;
  captureMic: boolean;
  onCaptureMicChange: (checked: boolean) => void;
  mics: AudioInputDevice[];
  selectedMicId: string;
  onSelectMic: (nextId: string) => void;
  onRefreshMics: () => void;
  livePct: number;
  micMonitorSample: MicMonitorSample;
  meterBars: React.ReactNode;
  micGain: number;
  onMicGainChange: (nextGain: number) => void;
  voiceLimiter: boolean;
  onVoiceLimiterChange: (checked: boolean) => void;
  captureSystemAudio: boolean;
  onCaptureSystemAudioChange: (checked: boolean) => void;
  onSaveSeparateAudioChange: (checked: boolean) => void;
  showCursor: boolean;
  onShowCursorChange: (checked: boolean) => void;
  useCountdown: boolean;
  onUseCountdownChange: (checked: boolean) => void;
  visiblePresets: QualityPreset[];
  selectedPresetId: QualityPreset["id"];
  activePreset: QualityPreset | undefined;
  onSelectPreset: (id: QualityPreset["id"]) => void;
  fps: number;
  onFpsChange: (rate: number) => void;
  compressionTier: VideoCompressionTier;
  onCompressionTierChange: (tier: VideoCompressionTier) => void;
}

export function RecordInspector({
  displays,
  encoders,
  settings,
  isRecording,
  selectedDisplayId,
  onSelectDisplay,
  framingMode,
  customRegion,
  onFrameAction,
  showGuide,
  onShowGuideChange,
  dualPortraitCropH,
  dualWillUpscaleMobile,
  captureMic,
  onCaptureMicChange,
  mics,
  selectedMicId,
  onSelectMic,
  onRefreshMics,
  livePct,
  micMonitorSample,
  meterBars,
  micGain,
  onMicGainChange,
  voiceLimiter,
  onVoiceLimiterChange,
  captureSystemAudio,
  onCaptureSystemAudioChange,
  onSaveSeparateAudioChange,
  showCursor,
  onShowCursorChange,
  useCountdown,
  onUseCountdownChange,
  visiblePresets,
  selectedPresetId,
  activePreset,
  onSelectPreset,
  fps,
  onFpsChange,
  compressionTier,
  onCompressionTierChange,
}: RecordInspectorProps) {
  return (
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
            onChange={(value) => onSelectDisplay(Number(value))}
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
              onClick={onFrameAction}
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
                onChange={onShowGuideChange}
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
            onChange={onCaptureMicChange}
          />
        </div>

        {captureMic && (
          <>
            <div className="lsr-select-field">
              <div className="flex items-center justify-between gap-2">
                <span className="lsr-field-label">Input device</span>
                <button
                  type="button"
                  onClick={onRefreshMics}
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
                onChange={(e) => onMicGainChange(Number(e.target.value))}
              />
            </div>

            <div className="lsr-inline-toggle-row">
              <span>Voice limiter (anti-clipping)</span>
              <ToggleSwitch
                ariaLabel="Voice Limiter"
                disabled={isRecording}
                checked={voiceLimiter}
                onChange={onVoiceLimiterChange}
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
            onChange={onCaptureSystemAudioChange}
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
            onChange={onSaveSeparateAudioChange}
          />
        </div>

        <div className="mt-1.5 grid grid-cols-2 gap-2">
          <div className="lsr-inline-toggle-row !mt-0 !border-t-0 !pt-0">
            <span>Cursor</span>
            <ToggleSwitch
              ariaLabel="Show Cursor"
              disabled={isRecording}
              checked={showCursor}
              onChange={onShowCursorChange}
            />
          </div>
          <div className="lsr-inline-toggle-row !mt-0 !border-t-0 !pt-0">
            <span>3·2·1 countdown</span>
            <ToggleSwitch
              ariaLabel="3-2-1 Countdown"
              disabled={isRecording}
              checked={useCountdown}
              onChange={onUseCountdownChange}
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
            onChange={(value) => onSelectPreset(value as QualityPreset["id"])}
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
                onClick={() => onFpsChange(rate)}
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
                onClick={() => onCompressionTierChange(tier)}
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
            {encoders[0]?.display_name ?? "Hardware H.264"}
          </span>
        </div>
      </section>
    </aside>
  );
}
