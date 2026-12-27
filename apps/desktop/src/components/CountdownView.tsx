import { useEffect, useState } from "react";
import { subscribeTauriEvent } from "../platform";

export function CountdownView({ initialValue }: { initialValue: number }) {
  const [count, setCount] = useState(initialValue);

  useEffect(() => {
    return subscribeTauriEvent<number>("countdown-tick", (e) => {
      setCount(e.payload);
    });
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
