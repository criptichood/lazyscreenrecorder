export function PortraitGuideView() {
  return (
    <div className="pointer-events-none relative flex h-screen w-screen select-none flex-col justify-between border-4 border-dashed border-rose-500 bg-rose-500/10 p-3">
      <div className="mx-auto rounded-full bg-slate-950/90 px-3 py-1 text-[11px] font-semibold tracking-wide text-white shadow">
        9:16 Mobile Safe Zone (Excluded from Video)
      </div>

      {/* Subtle rule-of-thirds crosshairs */}
      <div className="pointer-events-none absolute inset-x-0 top-1/3 h-px bg-white/30" />
      <div className="pointer-events-none absolute inset-x-0 top-2/3 h-px bg-white/30" />
      <div className="pointer-events-none absolute inset-y-0 left-1/3 w-px bg-white/30" />
      <div className="pointer-events-none absolute inset-y-0 left-2/3 w-px bg-white/30" />

      <div className="mx-auto rounded-md bg-slate-950/85 px-2.5 py-0.5 font-mono text-[10px] text-slate-200">
        Dual Mode · Click-through guide
      </div>
    </div>
  );
}
