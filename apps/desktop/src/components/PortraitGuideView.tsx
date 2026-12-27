import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";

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
    let unLabel: (() => void) | null = null;
    let unDual: (() => void) | null = null;
    let unFollow: (() => void) | null = null;
    listen<string>("guide-label", (e) => {
      if (e.payload) setLabel(e.payload);
    }).then((fn) => {
      unLabel = fn;
    });
    listen<DualGuideBounds>("guide-dual-bounds", (e) => {
      if (e.payload) setDualState(e.payload);
    }).then((fn) => {
      unDual = fn;
    });
    // Live cursor-follow offset from the native recorder helper ([-1, 1]).
    listen<number>("guide-follow-offset", (e) => {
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
    }).then((fn) => {
      unFollow = fn;
    });
    return () => {
      if (unLabel) unLabel();
      if (unDual) unDual();
      if (unFollow) unFollow();
    };
  }, []);

  if (dualState.dual && dualState.desktop && dualState.mobile) {
    const dw = Math.max(1, dualState.displayW ?? window.innerWidth);
    const dh = Math.max(1, dualState.displayH ?? window.innerHeight);
    const d = dualState.desktop;
    const m = dualState.mobile;

    return (
      <div className="pointer-events-none relative h-screen w-screen select-none overflow-hidden bg-transparent">
        {/* Outer 16:9 Desktop Demarcation (Crisp Emerald Dashed Border, Zero Shading) */}
        <div
          style={{
            left: `${(d.x / dw) * 100}%`,
            top: `${(d.y / dh) * 100}%`,
            width: `${(d.w / dw) * 100}%`,
            height: `${(d.h / dh) * 100}%`,
          }}
          className="absolute border-2 border-dashed border-emerald-400/90"
        >
          <div className="absolute left-3 top-2 rounded-full bg-slate-950/85 px-2.5 py-0.5 text-[10px] font-semibold tracking-wide text-emerald-300 shadow">
            16:9 Desktop Boundary
          </div>
        </div>

        {/* Inner 9:16 Mobile Safe Zone (Crisp Rose Dashed Border, Zero Shading) */}
        <div
          style={{
            left: `${(m.x / dw) * 100}%`,
            top: `${(m.y / dh) * 100}%`,
            width: `${(m.w / dw) * 100}%`,
            height: `${(m.h / dh) * 100}%`,
            transition: "left 70ms linear",
          }}
          className="absolute border-2 border-dashed border-rose-500/95"
        >
          <div className="mx-auto mt-2 w-fit rounded-full bg-slate-950/90 px-3 py-0.5 text-[10px] font-semibold tracking-wide text-rose-300 shadow">
            9:16 Mobile · Follows Cursor
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="pointer-events-none relative flex h-screen w-screen select-none flex-col justify-between border-2 border-dashed border-rose-500/95 bg-transparent p-2.5">
      <div className="mx-auto rounded-full bg-slate-950/90 px-3 py-0.5 text-[10px] font-semibold tracking-wide text-white shadow">
        {label}
      </div>
    </div>
  );
}
