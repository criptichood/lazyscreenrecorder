import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { defaultEncoderDisplayName, subscribeTauriEvent } from "../platform";
import { AppWindow, Lock, Mic, MicOff, MousePointer2, Pause, Play, Square } from "lucide-react";
import type { RecordingTelemetry, ServiceStatus } from "../types";

function formatClock(ms: number): string {
  const totalSec = Math.floor(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function RecordingPillView() {
  const [telemetry, setTelemetry] = useState<RecordingTelemetry>({
    phase: "recording",
    elapsed_ms: 0,
    mic_level: 0,
    system_level: 0,
    mic_muted: false,
    mouse_follow: false,
    mouse_follow_paused: false,
    dropped_frames: 0,
    active_encoder: defaultEncoderDisplayName(),
    staging_video_path: null,
  });
  const [stopping, setStopping] = useState(false);
  const [agentControlled, setAgentControlled] = useState(false);

  useEffect(() => {
    document.documentElement.style.background = "transparent";
    document.body.style.background = "transparent";
    const root = document.getElementById("root");
    if (root) root.style.background = "transparent";
  }, []);

  useEffect(() => {
    const unTelemetry = subscribeTauriEvent<RecordingTelemetry>("recording-telemetry", (event) => {
      setTelemetry(event.payload);
    });
    return () => unTelemetry();
  }, []);

  useEffect(() => {
    let active = true;
    const refreshOrigin = async () => {
      try {
        const status = await invoke<ServiceStatus>("get_service_status");
        if (active) setAgentControlled(status.recording_origin?.kind === "agent");
      } catch {
        if (active) setAgentControlled(false);
      }
    };
    void refreshOrigin();
    const unStarted = subscribeTauriEvent("recording-started", () => void refreshOrigin());
    const unMcp = subscribeTauriEvent("mcp-state-changed", () => void refreshOrigin());
    return () => {
      active = false;
      unStarted();
      unMcp();
    };
  }, []);

  const isPaused = telemetry.phase === "paused";
  const pct = Math.min(100, Math.round(telemetry.mic_level * 100));

  const handleTogglePause = async () => {
    try {
      await invoke(isPaused ? "resume_recording" : "pause_recording");
    } catch {
      // ignore if already stopped
    }
  };

  const handleToggleMute = async () => {
    try {
      await invoke("set_mic_muted", { muted: !telemetry.mic_muted });
    } catch {
      // ignore
    }
  };

  const handleToggleFollow = async () => {
    try {
      await invoke("set_mouse_follow_paused", {
        paused: !telemetry.mouse_follow_paused,
      });
    } catch {
      // ignore if already stopped
    }
  };

  const handleShowMain = async () => {
    await invoke("show_main_window").catch(() => {});
  };

  const handleStop = async () => {
    setStopping(true);
    try {
      await invoke("stop_recording");
    } catch {
      // ignore if already stopped
    } finally {
      setStopping(false);
    }
  };

  return (
    <div className="flex h-screen w-screen select-none items-center justify-between gap-2 rounded-full bg-slate-950/95 px-3 text-slate-100 ring-1 ring-white/15">
      {/* Only the left status/timer area is draggable so buttons always click reliably */}
      <div
        data-tauri-drag-region
        className="flex flex-1 cursor-grab items-center gap-2 py-1 active:cursor-grabbing"
      >
        <span
          className={`pointer-events-none h-2.5 w-2.5 shrink-0 rounded-full ${
            isPaused ? "bg-amber-400" : "animate-pulse bg-rose-500"
          }`}
        />
        <span className="pointer-events-none font-mono text-xs font-semibold tabular-nums">
          {formatClock(telemetry.elapsed_ms)}
        </span>
        {agentControlled && (
          <span
            title="Recording controlled by an approved MCP agent session"
            className="pointer-events-none rounded bg-amber-500/20 px-1.5 py-0.5 text-[11.5px] font-semibold uppercase tracking-wide text-amber-300"
          >
            Agent
          </span>
        )}
        <div
          className="pointer-events-none h-1.5 w-10 overflow-hidden rounded-full bg-white/10"
          title={`Mic level: ${pct}%`}
        >
          <div
            className={`h-full transition-all duration-75 ${
              pct > 85 ? "bg-rose-500" : pct > 60 ? "bg-amber-400" : "bg-emerald-400"
            }`}
            style={{ width: `${telemetry.mic_muted ? 0 : pct}%` }}
          />
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        <button
          type="button"
          onClick={handleShowMain}
          aria-label="Show LazyScreenRecorder window"
          title="Show LazyScreenRecorder window"
          className="flex h-7 w-7 items-center justify-center rounded-full bg-white/10 hover:bg-white/20"
        >
          <AppWindow className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={handleToggleMute}
          aria-label={telemetry.mic_muted ? "Unmute microphone" : "Mute microphone"}
          title={telemetry.mic_muted ? "Unmute microphone" : "Mute microphone"}
          className={`flex h-7 w-7 items-center justify-center rounded-full transition ${
            telemetry.mic_muted
              ? "bg-amber-500/25 text-amber-300 hover:bg-amber-500/35"
              : "bg-white/10 hover:bg-white/20"
          }`}
        >
          {telemetry.mic_muted ? (
            <MicOff className="h-3.5 w-3.5" />
          ) : (
            <Mic className="h-3.5 w-3.5" />
          )}
        </button>
        {telemetry.mouse_follow && (
          <button
            type="button"
            onClick={handleToggleFollow}
            aria-label={
              telemetry.mouse_follow_paused
                ? "Resume 9:16 mouse-follow"
                : "Lock 9:16 portrait position"
            }
            title={
              telemetry.mouse_follow_paused
                ? "Resume 9:16 mouse-follow"
                : "Lock portrait position - pause mouse-follow while explaining"
            }
            className={`flex h-7 w-7 items-center justify-center rounded-full transition ${
              telemetry.mouse_follow_paused
                ? "bg-amber-500/25 text-amber-300 hover:bg-amber-500/35"
                : "bg-white/10 hover:bg-white/20"
            }`}
          >
            {telemetry.mouse_follow_paused ? (
              <Lock className="h-3.5 w-3.5" />
            ) : (
              <MousePointer2 className="h-3.5 w-3.5" />
            )}
          </button>
        )}
        <button
          type="button"
          onClick={handleTogglePause}
          aria-label={isPaused ? "Resume recording" : "Pause recording"}
          title={isPaused ? "Resume recording" : "Pause recording"}
          className="flex h-7 w-7 items-center justify-center rounded-full bg-white/10 hover:bg-white/20"
        >
          {isPaused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
        </button>
        <button
          type="button"
          disabled={stopping}
          onClick={handleStop}
          aria-label="Stop recording"
          className="inline-flex h-7 items-center gap-1 rounded-full bg-rose-600 px-2.5 text-xs font-medium text-white hover:bg-rose-500 disabled:opacity-50"
        >
          <Square className="h-2.5 w-2.5 fill-current" />
          {stopping ? "…" : "Stop"}
        </button>
      </div>
    </div>
  );
}
