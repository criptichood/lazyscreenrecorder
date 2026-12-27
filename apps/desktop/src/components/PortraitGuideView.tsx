import { useEffect, useState } from "react";
import { subscribeTauriEvent } from "../platform";

interface BoxRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface DualGuideBounds {
  dual: boolean;
  displayW?: number;
  displayH?: number;
  desktop?: BoxRect;
  mobile?: BoxRect;
}

export function PortraitGuideView({ initialLabel }: { initialLabel?: string }) {
  const params = new URLSearchParams(window.location.search);
  const initialDual = params.get("dual") === "1";

  const [label, setLabel] = useState(
    initialLabel || "Active Recording Area",
  );
  const [recordingActive, setRecordingActive] = useState(
    params.get("recording") === "1",
  );
  const [dualState, setDualState] = useState<DualGuideBounds>(() => {
    if (!initialDual) return { dual: false };
    return {
      dual: true,
      displayW: Number(params.get("dw") ?? "1"),
      displayH: Number(params.get("dh") ?? "1"),
      desktop: {
        x: Number(params.get("dx") ?? "0"),
        y: Number(params.get("dy") ?? "0"),
        w: Number(params.get("dwd") ?? "1"),
        h: Number(params.get("dht") ?? "1"),
      },
      mobile: {
        x: Number(params.get("mx") ?? "0"),
        y: Number(params.get("my") ?? "0"),
        w: Number(params.get("mw") ?? "1"),
        h: Number(params.get("mh") ?? "1"),
      },
    };
  });

  // Ensure the overlay window interior is 100% transparent (zero tinted shading!)
  useEffect(() => {
    const html = document.documentElement;
    const body = document.body;
    const root = document.getElementById("root");
    html.style.background = "transparent";
    body.style.background = "transparent";
    if (root) root.style.background = "transparent";
  }, []);

  useEffect(() => {
    const unLabel = subscribeTauriEvent<string>("guide-label", (e) => {
      if (e.payload) setLabel(e.payload);
    });
    const unDual = subscribeTauriEvent<DualGuideBounds>("guide-dual-bounds", (e) => {
      if (e.payload) setDualState(e.payload);
    });
    const unRecordingActive = subscribeTauriEvent<boolean>("guide-recording-active", (e) => {
      setRecordingActive(Boolean(e.payload));
    });
    const unRecordingStarted = subscribeTauriEvent("recording-started", () => {
      setRecordingActive(true);
    });
    // Live cursor-follow offset from the native recorder helper ([-1, 1]).
    const unFollow = subscribeTauriEvent<number>("guide-follow-offset", (e) => {
      const ratio = e.payload;
      if (typeof ratio !== "number" || !Number.isFinite(ratio)) return;
      setDualState((prev) => {
        if (!prev.dual || !prev.mobile || !prev.desktop) return prev;
        const dw = Math.max(1, prev.displayW ?? 1);
        const maxSlide = Math.max(0, dw - prev.mobile.w);
        const u = Math.max(0, Math.min(1, (ratio + 1) / 2));
        const nextX = Math.round(maxSlide * u) & ~1;
        if (nextX === prev.mobile.x) return prev;
        return { ...prev, mobile: { ...prev.mobile, x: nextX } };
      });
    });
    return () => {
      unLabel();
      unDual();
      unRecordingActive();
      unRecordingStarted();
      unFollow();
    };
  }, []);

  if (dualState.dual && dualState.desktop && dualState.mobile) {
    const dw = Math.max(1, dualState.displayW ?? window.innerWidth);
    const dh = Math.max(1, dualState.displayH ?? window.innerHeight);
    const d = dualState.desktop;
    const m = dualState.mobile;

    return (
      <div className="pointer-events-none relative h-screen w-screen select-none overflow-hidden bg-transparent">
        <div
          style={{
            left: `${(d.x / dw) * 100}%`,
            top: `${(d.y / dh) * 100}%`,
            width: `${(d.w / dw) * 100}%`,
            height: `${(d.h / dh) * 100}%`,
          }}
          className="guide-frame is-desktop is-dual-recording"
        >
          {!recordingActive && (
            <div className="guide-label is-desktop" style={{ position: "absolute", left: 14, top: 12 }}>
              <span className="guide-label-dot" />
              16:9 Desktop
            </div>
          )}
        </div>

        <div
          style={{
            left: `${(m.x / dw) * 100}%`,
            top: `${(m.y / dh) * 100}%`,
            width: `${(m.w / dw) * 100}%`,
            height: `${(m.h / dh) * 100}%`,
          }}
          className="guide-frame is-mobile"
        >
          {!recordingActive && (
            <div
              className="guide-label is-mobile"
              style={{ position: "absolute", left: "50%", top: 12, transform: "translateX(-50%)" }}
            >
              <span className="guide-label-dot" />
              9:16 Mobile
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="pointer-events-none relative h-screen w-screen select-none overflow-hidden bg-transparent">
      <div className="guide-full-frame" />
      {!recordingActive && (
        <div
          className="guide-label"
          style={{ position: "absolute", left: "50%", top: 20, transform: "translateX(-50%)" }}
        >
          <span className="guide-label-dot" />
          {label}
        </div>
      )}
    </div>
  );
}
