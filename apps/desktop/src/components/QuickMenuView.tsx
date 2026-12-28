import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AppWindow,
  Clapperboard,
  Monitor,
  Scissors,
  Settings,
  Sparkles,
  type LucideIcon,
} from "lucide-react";
import { defaultHotkeys, formatHotkeyLabel } from "../hotkey";
import type { AppSettings, BootstrapState } from "../types";

const IS_MAC = navigator.userAgent.includes("Mac");

interface QuickAction {
  id: string;
  label: string;
  description: string;
  hotkey?: string;
  icon: LucideIcon;
  accent?: string;
}

export function QuickMenuView() {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    document.documentElement.style.background = "transparent";
    document.body.style.background = "transparent";
    const root = document.getElementById("root");
    if (root) root.style.background = "transparent";
  }, []);

  useEffect(() => {
    invoke<BootstrapState>("get_bootstrap_state")
      .then((state) => setSettings(state.settings))
      .catch(() => {});
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        void invoke("close_quick_menu");
      }
    };
    const onBlur = () => {
      void invoke("close_quick_menu");
    };
    window.addEventListener("keydown", onKeyDown);
    const blurTimer = window.setTimeout(() => {
      window.addEventListener("blur", onBlur);
    }, 180);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", onBlur);
      window.clearTimeout(blurTimer);
    };
  }, []);

  const defaults = defaultHotkeys(IS_MAC);
  const hotkeys = settings ?? defaults;

  const runAction = async (action: string) => {
    if (busy) return;
    setBusy(action);
    try {
      await invoke("run_quick_action", { action });
    } catch {
      // The menu window closes as the action runs; errors are surfaced in the main window.
    } finally {
      setBusy(null);
    }
  };

  const actions: QuickAction[] = [
    {
      id: "snip_region",
      label: "Snip a region",
      description: "Drag an area on screen to capture and annotate",
      hotkey: hotkeys.snip_hotkey,
      icon: Scissors,
      accent: "bg-rose-600",
    },
    {
      id: "snip_full",
      label: "Capture full screen",
      description: "Snip the entire primary display",
      icon: Monitor,
    },
    {
      id: "quick_record",
      label: "Quick record region",
      description: "Pick a capture frame and start recording",
      hotkey: hotkeys.record_hotkey,
      icon: Clapperboard,
      accent: "bg-rose-600",
    },
    {
      id: "open_app",
      label: "Open LazyScreenRecorder",
      description: "Go to the Snip & Screen Recorder studio",
      icon: AppWindow,
    },
    {
      id: "open_settings",
      label: "Settings",
      description: "Capture, export, audio, GPU and shortcuts",
      icon: Settings,
    },
  ];

  return (
    <div className="flex h-screen w-screen items-center justify-center bg-transparent p-2">
      <div className="flex w-full flex-col overflow-hidden rounded-2xl border border-white/15 bg-slate-950/96 text-slate-100 shadow-2xl backdrop-blur-xl">
        <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
          <div className="flex items-center gap-2">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-rose-600 text-white">
              <Sparkles className="h-3.5 w-3.5" />
            </div>
            <div>
              <div className="text-xs font-semibold tracking-tight">Quick Actions</div>
              <div className="text-[12.5px] text-slate-400">Esc to close · click outside to dismiss</div>
            </div>
          </div>
        </div>

        <div className="flex flex-col gap-1.5 p-2.5">
          {actions.map((action, index) => {
            const Icon = action.icon;
            return (
              <button
                key={action.id}
                type="button"
                autoFocus={index === 0}
                disabled={busy !== null}
                onClick={() => void runAction(action.id)}
                className="group flex items-center gap-3 rounded-xl px-2.5 py-2 text-left transition hover:bg-white/10 focus-visible:bg-white/10 focus-visible:outline-none disabled:opacity-60"
              >
                <span
                  className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                    action.accent ?? "bg-white/10 text-slate-200"
                  }`}
                >
                  <Icon className="h-4 w-4" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs font-semibold">{action.label}</span>
                  <span className="block truncate text-[12.5px] text-slate-400">
                    {action.description}
                  </span>
                </span>
                {action.hotkey && (
                  <kbd className="shrink-0 rounded-md border border-white/15 bg-white/5 px-1.5 py-0.5 font-mono text-[12.5px] text-slate-300">
                    {formatHotkeyLabel(action.hotkey, IS_MAC)}
                  </kbd>
                )}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
