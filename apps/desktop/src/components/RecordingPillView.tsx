import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Pause, Play, Square } from "lucide-react";
import type { RecordingTelemetry } from "../types";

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
    dropped_frames: 0,
    active_encoder: "VideoToolbox H.264 (Hardware)",
    staging_video_path: null,
  });
  const [stopping, setStopping] = useState(false);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    listen<RecordingTelemetry>("recording-telemetry", (event) => {
      setTelemetry(event.payload);
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  const isPaused = telemetry.phase === "paused";

  const handleTogglePause = async () => {
    await invoke(isPaused ? "resume_recording" : "pause_recording");
  };

  const handleStop = async () => {
    setStopping(true);
    try {
      await invoke("stop_recording");
    } finally {
      setStopping(false);
    }
  };

  return (
    <div
      data-tauri-drag-region
      className="flex h-screen w-screen select-none items-center justify-between gap-3 rounded-full bg-slate-950/95 px-4 text-slate-100 ring-1 ring-white/15"
    >
      <div data-tauri-drag-region className="flex items-center gap-2.5">
        <span
          className={`h-2.5 w-2.5 rounded-full ${
            isPaused ? "bg-amber-400" : "animate-pulse bg-rose-500"
          }`}
        />
        <span className="font-mono text-sm font-semibold tabular-nums">
          {formatClock(telemetry.elapsed_ms)}
        </span>
        <div
          className="h-2 w-12 overflow-hidden rounded-full bg-white/10"
          title={`Mic level: ${Math.round(telemetry.mic_level * 100)}%`}
        >
          <div
            className="h-full bg-emerald-400 transition-all duration-75"
            style={{ width: `${Math.min(100, Math.round(telemetry.mic_level * 100))}%` }}
          />
        </div>
      </div>

      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={handleTogglePause}
          aria-label={isPaused ? "Resume recording" : "Pause recording"}
          className="flex h-7 w-7 items-center justify-center rounded-full bg-white/10 hover:bg-white/20"
        >
          {isPaused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
        </button>
        <button
          type="button"
          disabled={stopping}
          onClick={handleStop}
          aria-label="Stop recording"
          className="inline-flex h-7 items-center gap-1 rounded-full bg-rose-600 px-3 text-xs font-medium text-white hover:bg-rose-500 disabled:opacity-50"
        >
          <Square className="h-3 w-3 fill-current" />
          Stop
        </button>
      </div>
    </div>
  );
}
