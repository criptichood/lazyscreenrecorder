import type React from "react";
import { invoke } from "@tauri-apps/api/core";
import {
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

import { lsrframeUrl } from "../../platform";
import type {
  DisplayInfo,
  FramingMode,
  MicMonitorSample,
  RecordingTelemetry,
} from "../../types";
import { FRAMING_LABELS, formatDuration } from "./constants";

export interface RecordStageProps {
  framingMode: FramingMode;
  onFramingModeChange: (mode: FramingMode) => void;
  selectedDisplayId: number;
  activeDisplay: DisplayInfo | undefined;
  previewFraming: "desktop" | "portrait" | "custom" | "dual";
  previewNonce: number;
  previewError: boolean;
  onRefreshPreview: () => void;
  onPreviewError: () => void;
  frameInfo: string;
  isRecording: boolean;
  isPaused: boolean;
  telemetry: RecordingTelemetry | null;
  agentRecording: boolean;
  finalizing: boolean;
  busy: boolean;
  countdownLeft: number | null;
  presetSelectable: boolean;
  captureMic: boolean;
  livePct: number;
  micMonitorSample: MicMonitorSample;
  meterBars: React.ReactNode;
  recordHotkey: string;
  captureSystemAudio: boolean;
  onToggleSystemAudio: () => void;
  showCursor: boolean;
  onToggleCursor: () => void;
  useCountdown: boolean;
  onToggleCountdown: () => void;
  onStartRecording: () => void;
  onStopRecording: () => void;
  onToast: (msg: string) => void;
}

export function RecordStage({
  framingMode,
  onFramingModeChange,
  selectedDisplayId,
  activeDisplay,
  previewFraming,
  previewNonce,
  previewError,
  onRefreshPreview,
  onPreviewError,
  frameInfo,
  isRecording,
  isPaused,
  telemetry,
  agentRecording,
  finalizing,
  busy,
  countdownLeft,
  presetSelectable,
  captureMic,
  livePct,
  micMonitorSample,
  meterBars,
  recordHotkey,
  captureSystemAudio,
  onToggleSystemAudio,
  showCursor,
  onToggleCursor,
  useCountdown,
  onToggleCountdown,
  onStartRecording,
  onStopRecording,
  onToast,
}: RecordStageProps) {
  return (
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
                onClick={() => onFramingModeChange(mode)}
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
            disabled={isRecording || (previewNonce === 0 && !previewError)}
            onClick={onRefreshPreview}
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
                onError={onPreviewError}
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
              onClick={onStopRecording}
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
              : busy || countdownLeft !== null || !presetSelectable
          }
          onClick={() => {
            if (isRecording) {
              onStopRecording();
            } else {
              onStartRecording();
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
            onClick={onToggleSystemAudio}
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
            onClick={onToggleCursor}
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
            onClick={onToggleCountdown}
            className={`icon-button ${useCountdown ? "is-on" : ""}`}
          >
            <span className="countdown-glyph">3·2·1</span>
          </button>
        </div>
      </div>
    </section>
  );
}
