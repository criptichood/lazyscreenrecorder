import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Clapperboard,
  ExternalLink,
  FolderOpen,
  Github,
  Info,
  Keyboard,
  Plug,
  RotateCcw,
  Scissors,
  Sliders,
  Sparkles,
  X,
} from "lucide-react";
import {
  defaultHotkeys,
  formatHotkeyTokens,
  hotkeyComboFromEventLike,
} from "../hotkey";
import type {
  AppSettings,
  EncoderPreference,
  ExportScale,
  ImageExportFormat,
  SeparateAudioFormat,
} from "../types";
import { CustomSelect } from "./CustomSelect";
import { McpSettingsPanel } from "./McpSettingsPanel";
import { ToggleSwitch } from "./ToggleSwitch";

export type SettingsTab = "general" | "shortcuts" | "mcp";

interface SettingsDialogProps {
  open: boolean;
  initialTab?: SettingsTab;
  appVersion: string;
  settings: AppSettings;
  onClose: () => void;
  onSave: (next: AppSettings) => Promise<void>;
}

const GITHUB_REPO_URL = "https://github.com/criptichood/lazyscreenrecorder";
const IS_MAC = navigator.userAgent.includes("Mac");

function HotkeyKeys({ value }: { value: string }) {
  const tokens = formatHotkeyTokens(value, IS_MAC);
  if (tokens.length === 0) {
    return <span className="text-[11px] text-[var(--text-muted)]">Not set</span>;
  }
  return (
    <span className="inline-flex items-center gap-1">
      {tokens.map((token, index) => (
        <kbd
          key={`${token}-${index}`}
          className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-bg)] px-1.5 py-0.5 font-mono text-[11px] font-medium"
        >
          {token}
        </kbd>
      ))}
    </span>
  );
}

function HotkeyRecorder({
  value,
  defaultValue,
  onChange,
}: {
  value: string;
  defaultValue: string;
  onChange: (next: string) => void;
}) {
  const [recording, setRecording] = useState(false);
  const [hint, setHint] = useState<string | null>(null);

  useEffect(() => {
    if (!recording) return;
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        setRecording(false);
        setHint(null);
        return;
      }
      const result = hotkeyComboFromEventLike(
        {
          key: event.key,
          code: event.code,
          metaKey: event.metaKey,
          ctrlKey: event.ctrlKey,
          altKey: event.altKey,
          shiftKey: event.shiftKey,
        },
        IS_MAC,
      );
      if (result.combo) {
        onChange(result.combo);
        setRecording(false);
        setHint(null);
      } else if (result.error) {
        setHint(result.error);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [recording, onChange]);

  useEffect(() => {
    if (!recording) return;
    const cancel = () => setRecording(false);
    window.addEventListener("blur", cancel);
    return () => window.removeEventListener("blur", cancel);
  }, [recording]);

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => {
            setRecording((prev) => !prev);
            setHint(null);
          }}
          className={`flex min-w-0 flex-1 items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left transition ${
            recording
              ? "border-rose-500 bg-rose-500/10"
              : "border-[var(--border-subtle)] hover:bg-black/5 dark:hover:bg-white/5"
          }`}
        >
          {recording ? (
            <span className="text-[11px] font-medium text-rose-500">
              Press your shortcut… (Esc to cancel)
            </span>
          ) : (
            <HotkeyKeys value={value} />
          )}
          <span className="shrink-0 text-[10px] text-[var(--text-muted)]">
            {recording ? "Recording" : "Click to change"}
          </span>
        </button>
        {value !== defaultValue && (
          <button
            type="button"
            title="Reset to default shortcut"
            aria-label="Reset to default shortcut"
            onClick={() => {
              setRecording(false);
              setHint(null);
              onChange(defaultValue);
            }}
            className="rounded-lg border border-[var(--border-subtle)] p-2 text-[var(--text-muted)] hover:bg-black/5 hover:text-[var(--text-primary)] dark:hover:bg-white/5"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      {hint && <div className="text-[10px] text-amber-500">{hint}</div>}
    </div>
  );
}

function EditorShortcutRow({
  label,
  keys,
}: {
  label: string;
  keys: string[];
}) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border-subtle)] px-3 py-2">
      <span className="min-w-0 text-[11px] text-[var(--text-muted)]">{label}</span>
      <span className="flex shrink-0 items-center gap-1">
        {keys.map((key, index) => (
          <kbd
            key={`${key}-${index}`}
            className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-bg)] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[var(--text-primary)]"
          >
            {key}
          </kbd>
        ))}
      </span>
    </div>
  );
}

export function SettingsDialog({
  open,
  initialTab = "general",
  appVersion,
  settings,
  onClose,
  onSave,
}: SettingsDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [draft, setDraft] = useState<AppSettings>(settings);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDraft(settings);
    setError(null);
  }, [settings, open]);

  useEffect(() => {
    if (open) setTab(initialTab);
  }, [open, initialTab]);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open && !el.open) {
      el.showModal();
    } else if (!open && el.open) {
      el.close();
    }
  }, [open]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (tab === "mcp") return;
    const shortcuts = [
      draft.snip_hotkey.trim(),
      draft.record_hotkey.trim(),
      draft.quick_menu_hotkey.trim(),
    ];
    if (shortcuts.some((value) => !value)) {
      setTab("shortcuts");
      setError("Each global shortcut needs a key combination.");
      return;
    }
    const normalized = shortcuts.map((value) => value.toLowerCase().replace(/\s+/g, ""));
    if (new Set(normalized).size !== normalized.length) {
      setTab("shortcuts");
      setError("Global shortcuts must be unique — choose a different combination for each action.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSave(draft);
      onClose();
    } catch (err) {
      setError(
        typeof err === "string"
          ? err
          : err instanceof Error
            ? err.message
            : "Could not save settings",
      );
    } finally {
      setSaving(false);
    }
  };

  const defaults = defaultHotkeys(IS_MAC);
  const mod = IS_MAC ? "⌘" : "Ctrl";

  return (
    <dialog
      ref={dialogRef}
      className={tab === "mcp" ? "settings-dialog-wide" : undefined}
      aria-labelledby="settings-title"
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = "";
        onClose();
      }}
      onClick={(e) => {
        // Click on backdrop outside drawer dismisses cleanly
        if (e.target === dialogRef.current) onClose();
      }}
    >
      <form onSubmit={handleSubmit} className="flex h-full flex-col">
        {/* Sticky Drawer Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-6 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-rose-600/15 text-rose-500">
              <Sliders className="h-4 w-4" />
            </div>
            <div>
              <h1 id="settings-title" className="text-sm font-semibold">
                Settings
              </h1>
              <p className="text-[11px] text-[var(--text-muted)]">
                LazyScreenRecorder v{appVersion}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-black/10 dark:hover:bg-white/10"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Settings Tabs */}
        <div
          role="tablist"
          aria-label="Settings sections"
          className="flex shrink-0 items-center gap-1 border-b border-[var(--border-subtle)] px-4 pt-2"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === "general"}
            onClick={() => setTab("general")}
            className={`flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-medium transition ${
              tab === "general"
                ? "border-rose-500 text-[var(--text-primary)]"
                : "border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Sliders className="h-3.5 w-3.5" />
            General
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "shortcuts"}
            onClick={() => setTab("shortcuts")}
            className={`flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-medium transition ${
              tab === "shortcuts"
                ? "border-rose-500 text-[var(--text-primary)]"
                : "border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Keyboard className="h-3.5 w-3.5" />
            Shortcuts
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "mcp"}
            onClick={() => setTab("mcp")}
            className={`flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-medium transition ${
              tab === "mcp"
                ? "border-rose-500 text-[var(--text-primary)]"
                : "border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Plug className="h-3.5 w-3.5" />
            MCP
          </button>
        </div>

        {tab === "general" ? (
          <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-6 py-5 text-xs">
            {/* Capture & Export */}
            <section className="space-y-3.5">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Capture &amp; Export
              </div>

              <div className="grid grid-cols-2 gap-3">
                <label className="flex flex-col gap-1.5">
                  <span className="font-medium">Filename Prefix</span>
                  <input
                    type="text"
                    value={draft.filename_prefix}
                    onChange={(e) => setDraft({ ...draft, filename_prefix: e.target.value })}
                    className="rounded-lg border border-[var(--border-subtle)] bg-transparent px-3 py-2 text-xs"
                  />
                </label>

                <div className="flex flex-col gap-1.5">
                  <span className="font-medium">Default Export Scale</span>
                  <CustomSelect<ExportScale>
                    ariaLabel="PNG Export Scale"
                    value={draft.export_scale}
                    onChange={(val) => setDraft({ ...draft, export_scale: val })}
                    options={[
                      { value: "native2x", label: "Native Retina (2×)", description: "Full physical pixels" },
                      { value: "standard1x", label: "Standard (1×)", description: "Logical size" },
                    ]}
                  />
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="font-medium">Default Save Folder</span>
                <div className="flex items-center gap-2">
                  <div
                    title={draft.default_save_dir ?? "Desktop (OS default)"}
                    className="min-w-0 flex-1 truncate rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-bg)] px-3 py-2 font-mono text-[11px] text-[var(--text-muted)]"
                  >
                    {draft.default_save_dir ?? "Desktop (Default)"}
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      const picked = await invoke<string | null>("pick_save_directory");
                      if (picked) setDraft({ ...draft, default_save_dir: picked });
                    }}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] px-2.5 py-2 text-xs font-medium hover:bg-black/5 dark:hover:bg-white/5"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    Choose
                  </button>
                  {draft.default_save_dir && (
                    <button
                      type="button"
                      onClick={() => setDraft({ ...draft, default_save_dir: null })}
                      className="shrink-0 rounded-lg border border-[var(--border-subtle)] px-2 py-2 text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    >
                      Reset
                    </button>
                  )}
                </div>
                <span className="text-[11px] text-[var(--text-muted)]">
                  Unsaved snips stay in memory only (last 5 kept, older ones auto-cleared) and are
                  only written to disk when you click Save.
                </span>
              </div>

              <div className="flex flex-col gap-2 rounded-xl border border-[var(--border-subtle)] px-3.5 py-3">
                <div className="flex flex-col gap-1.5">
                  <span className="font-medium">Image Export Format &amp; Compression</span>
                  <CustomSelect<ImageExportFormat>
                    ariaLabel="Export Image Format"
                    value={draft.export_format ?? "png"}
                    onChange={(val) => setDraft({ ...draft, export_format: val })}
                    options={[
                      { value: "png", label: "PNG (Lossless)", description: "Pixel-perfect sRGB" },
                      { value: "webp", label: "WebP (Compressed)", description: "Tiny file, high clarity" },
                      { value: "jpg", label: "JPEG (Compressed)", description: "Universal small photo" },
                    ]}
                  />
                </div>
                {(draft.export_format ?? "png") !== "png" && (
                  <div className="space-y-1 pt-1">
                    <div className="flex justify-between text-[11px] text-[var(--text-muted)]">
                      <span>Compression Quality</span>
                      <span className="font-mono">{draft.export_quality ?? 85}%</span>
                    </div>
                    <input
                      type="range"
                      min={50}
                      max={100}
                      step={5}
                      value={draft.export_quality ?? 85}
                      onChange={(e) => setDraft({ ...draft, export_quality: Number(e.target.value) })}
                      className="w-full"
                    />
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] px-3.5 py-2.5">
                <div>
                  <div className="font-medium">Auto-copy snip to clipboard</div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    Immediately copy capture when Snip opens.
                  </div>
                </div>
                <ToggleSwitch
                  ariaLabel="Auto-copy snip to clipboard"
                  checked={draft.auto_copy_after_snip}
                  onChange={(checked) => setDraft({ ...draft, auto_copy_after_snip: checked })}
                />
              </div>
            </section>

            {/* Recording, Audio & GPU */}
            <section className="space-y-3.5 border-t border-[var(--border-subtle)] pt-5">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Recording, Audio &amp; GPU
              </div>

              <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] px-3.5 py-2.5">
                <div>
                  <div className="font-medium">Hide Studio window when recording starts</div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    Clears the screen automatically; use the floating pill to Pause, Mute, or Stop.
                  </div>
                </div>
                <ToggleSwitch
                  ariaLabel="Hide Studio window when recording starts"
                  checked={draft.hide_main_window_on_record}
                  onChange={(checked) =>
                    setDraft({ ...draft, hide_main_window_on_record: checked })
                  }
                />
              </div>

              <div className="flex flex-col gap-2.5 rounded-xl border border-[var(--border-subtle)] px-3.5 py-3">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="font-medium">Also save separate audio file</div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      Exports standalone audio alongside video for fast transcription / Whisper.
                    </div>
                  </div>
                  <ToggleSwitch
                    ariaLabel="Also save separate audio file"
                    checked={draft.save_separate_audio}
                    onChange={(checked) => setDraft({ ...draft, save_separate_audio: checked })}
                  />
                </div>
                {draft.save_separate_audio && (
                  <div className="flex items-center justify-between gap-3 pt-1">
                    <span className="shrink-0 text-[var(--text-muted)]">Audio Format</span>
                    <div className="w-48">
                      <CustomSelect<SeparateAudioFormat>
                        ariaLabel="Standalone Audio Format"
                        value={draft.separate_audio_format}
                        onChange={(val) => setDraft({ ...draft, separate_audio_format: val })}
                        options={[
                          { value: "m4a", label: "M4A (AAC 48 kHz)", description: "Compact" },
                          { value: "wav", label: "WAV (PCM 48 kHz)", description: "Uncompressed" },
                        ]}
                      />
                    </div>
                  </div>
                )}
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="font-medium">Video Encoder Preference (GPU / CPU)</span>
                <CustomSelect<EncoderPreference>
                  ariaLabel="Video Encoder Preference"
                  value={draft.encoder_preference}
                  onChange={(val) => setDraft({ ...draft, encoder_preference: val })}
                  options={[
                    { value: "auto", label: "Auto (Recommended)", description: "OS GPU hardware with silent CPU fallback" },
                    { value: "prefer_hardware", label: "Prefer Hardware GPU", description: "Always pick VideoToolbox / NVENC / VAAPI" },
                    { value: "software_only", label: "Software CPU Only", description: "Bypass GPU hardware encoders" },
                  ]}
                />
              </div>
            </section>

            {/* About LazyScreenRecorder */}
            <section className="space-y-3 border-t border-[var(--border-subtle)] pt-5">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                <Info className="h-3.5 w-3.5" />
                About
              </div>

              <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-bg)] p-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-900">
                      <span className="h-3 w-3 rounded-full bg-rose-500" />
                    </div>
                    <div>
                      <div className="text-xs font-semibold">LazyScreenRecorder</div>
                      <div className="font-mono text-[11px] text-[var(--text-muted)]">
                        Version {appVersion} · MIT License
                      </div>
                    </div>
                  </div>
                </div>

                <div className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                  Created by{" "}
                  <strong className="text-[var(--text-primary)]">Cryptic Hood (@criptichood)</strong>.
                  Fast cross-platform Snip, and Dual-Mode (16:9 + 9:16) GPU Screen Recorder.
                </div>

                <button
                  type="button"
                  onClick={() => void invoke("open_external_url", { url: GITHUB_REPO_URL })}
                  className="inline-flex w-full items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-3 py-2 text-xs font-medium hover:border-rose-500/60"
                >
                  <span className="inline-flex items-center gap-2">
                    <Github className="h-3.5 w-3.5" />
                    github.com/criptichood/lazyscreenrecorder
                  </span>
                  <ExternalLink className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                </button>
              </div>
            </section>
          </div>
        ) : tab === "mcp" ? (
          <McpSettingsPanel />
        ) : (
          <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-6 py-5 text-xs">
            {/* Global Shortcuts */}
            <section className="space-y-3">
              <div>
                <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  <Keyboard className="h-3.5 w-3.5" />
                  Global Shortcuts
                </div>
                <p className="mt-1 text-[11px] leading-relaxed text-[var(--text-muted)]">
                  Work anywhere, even when LazyScreenRecorder is hidden or another app is focused.
                  Click a shortcut to record a new combination.
                </p>
              </div>

              <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] p-3.5">
                <div className="flex items-start gap-2.5">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-rose-600/15 text-rose-500">
                    <Scissors className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="font-medium">Snip Region</div>
                    <div className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                      Opens the screen overlay so you can drag a region and capture a snip.
                    </div>
                  </div>
                </div>
                <HotkeyRecorder
                  value={draft.snip_hotkey}
                  defaultValue={defaults.snip_hotkey}
                  onChange={(next) => setDraft({ ...draft, snip_hotkey: next })}
                />
              </div>

              <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] p-3.5">
                <div className="flex items-start gap-2.5">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-rose-600/15 text-rose-500">
                    <Clapperboard className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="font-medium">Quick Record Region</div>
                    <div className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                      Jumps to Screen Recorder, opens the capture frame picker, and starts recording
                      the selected region with your current quality and audio settings.
                    </div>
                  </div>
                </div>
                <HotkeyRecorder
                  value={draft.record_hotkey}
                  defaultValue={defaults.record_hotkey}
                  onChange={(next) => setDraft({ ...draft, record_hotkey: next })}
                />
              </div>

              <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] p-3.5">
                <div className="flex items-start gap-2.5">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-rose-600/15 text-rose-500">
                    <Sparkles className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="font-medium">Quick Actions Menu</div>
                    <div className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                      Pops up a compact menu to choose Snip Region, Full Screen Snip, Quick Record
                      Region, Open App, or Settings.
                    </div>
                  </div>
                </div>
                <HotkeyRecorder
                  value={draft.quick_menu_hotkey}
                  defaultValue={defaults.quick_menu_hotkey}
                  onChange={(next) => setDraft({ ...draft, quick_menu_hotkey: next })}
                />
              </div>
            </section>

            {/* Snip Editor Shortcuts */}
            <section className="space-y-2.5 border-t border-[var(--border-subtle)] pt-5">
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  Snip Editor Shortcuts
                </div>
                <p className="mt-1 text-[11px] leading-relaxed text-[var(--text-muted)]">
                  Used while a snip or image is open in the Snip workspace.
                </p>
              </div>
              <div className="grid gap-1.5">
                <EditorShortcutRow label="Select / move tool" keys={["V"]} />
                <EditorShortcutRow label="Pan canvas" keys={["Space", "Drag"]} />
                <EditorShortcutRow label="Zoom at cursor" keys={["Scroll"]} />
                <EditorShortcutRow label="Undo" keys={[mod, "Z"]} />
                <EditorShortcutRow label="Redo" keys={[mod, "Shift", "Z"]} />
                <EditorShortcutRow label="Copy flattened image" keys={[mod, "C"]} />
                <EditorShortcutRow label="Save / update original" keys={[mod, "S"]} />
                <EditorShortcutRow label="Save as new image" keys={[mod, "Shift", "S"]} />
                <EditorShortcutRow label="Fit image to window" keys={[mod, "0"]} />
                <EditorShortcutRow label="Apply crop" keys={["Enter"]} />
                <EditorShortcutRow label="Cancel crop" keys={["Esc"]} />
                <EditorShortcutRow label="Delete selected annotation" keys={["Backspace"]} />
              </div>
            </section>

            {/* Tray Menu */}
            <section className="space-y-2.5 border-t border-[var(--border-subtle)] pt-5">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Menu Bar Tray
              </div>
              <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                Click the menu bar icon for New Region Snip, Full Screen Snip, Quick Record Region,
                Quick Actions Menu, Open LazyScreenRecorder, and Quit.
              </p>
              <p className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-bg)] px-3 py-2 text-[11px] leading-relaxed text-[var(--text-muted)]">
                Shortcut changes are registered immediately after you click{" "}
                <strong className="text-[var(--text-primary)]">Save Settings</strong>. If a shortcut
                conflicts with another app, a warning banner will tell you which one failed.
              </p>
            </section>
          </div>
        )}

        {/* Sticky Drawer Footer */}
        {tab === "mcp" ? (
          <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-subtle)] px-6 py-3.5">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500"
            >
              Done
            </button>
          </div>
        ) : (
          <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-subtle)] px-6 py-3.5">
            {error && (
              <div className="mr-auto min-w-0 truncate text-[11px] text-rose-500" title={error}>
                {error}
              </div>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-[var(--border-subtle)] px-4 py-2 text-xs font-medium hover:bg-black/5 dark:hover:bg-white/5"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
            >
              {saving ? "Saving…" : "Save Settings"}
            </button>
          </div>
        )}
      </form>
    </dialog>
  );
}
