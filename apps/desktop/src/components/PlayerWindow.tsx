import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

import type { VideoMotion } from "../videoMotion";
import { VideoPlayer } from "./VideoPlayer";

export function PlayerWindow() {
  const params = new URLSearchParams(window.location.search);
  const crop = params.get("crop") === "portrait" ? "portrait" : "none";
  const offset = Number(params.get("offset") ?? "0");
  const requestedTitle = params.get("title") ?? "";
  const title =
    requestedTitle || (crop === "portrait" ? "Mobile Output (9:16)" : "Desktop Output (16:9)");

  const [src] = useState(() => {
    const base = navigator.userAgent.includes("Windows")
      ? "http://lsrframe.localhost/player-video"
      : "lsrframe://localhost/player-video";
    return `${base}?t=${Date.now()}`;
  });
  const [motion, setMotion] = useState<VideoMotion | null>(null);
  const [motionLoaded, setMotionLoaded] = useState(crop !== "portrait");

  useEffect(() => {
    if (crop !== "portrait") return;
    let cancelled = false;
    invoke<VideoMotion | null>("get_player_motion")
      .then((data) => {
        if (!cancelled) setMotion(data);
      })
      .catch(() => {
        if (!cancelled) setMotion(null);
      })
      .finally(() => {
        if (!cancelled) setMotionLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [crop]);

  const safeOffset = Number.isFinite(offset) ? Math.min(1, Math.max(-1, offset)) : 0;

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-black p-2">
      {motionLoaded && (
        <VideoPlayer
          src={src}
          title={title}
          badge={crop === "portrait" ? "9:16" : "16:9"}
          crop={crop}
          motion={motion}
          staticCropPos={(safeOffset + 1) / 2}
          initialMuted={false}
          fill
        />
      )}
    </div>
  );
}
