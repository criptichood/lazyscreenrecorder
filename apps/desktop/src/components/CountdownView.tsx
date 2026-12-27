import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";

export function CountdownView({ initialValue }: { initialValue: number }) {
  const [count, setCount] = useState(initialValue);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    listen<number>("countdown-tick", (e) => {
      setCount(e.payload);
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  return (
    <div className="flex h-screen w-screen select-none items-center justify-center bg-slate-950/92 text-white">
      <div className="flex h-44 w-44 flex-col items-center justify-center rounded-full border-4 border-rose-500 bg-slate-900/95 shadow-2xl">
        <span className="font-mono text-7xl font-black leading-none tracking-tight text-white">
          {count}
        </span>
        <span className="mt-2 text-[11px] font-semibold uppercase tracking-widest text-rose-400">
          Recording
        </span>
      </div>
    </div>
  );
}
