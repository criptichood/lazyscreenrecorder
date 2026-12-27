import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ExternalLink, FolderOpen, Github, Info, Keyboard, Sliders, X } from "lucide-react";
import type {
  AppSettings,
  EncoderPreference,
  ExportScale,
  ImageExportFormat,
  SeparateAudioFormat,
} from "../types";
import { CustomSelect } from "./CustomSelect";
import { ToggleSwitch } from "./ToggleSwitch";

interface SettingsDialogProps {
  open: boolean;
  appVersion: string;
  settings: AppSettings;
  onClose: () => void;
  onSave: (next: AppSettings) => Promise<void>;
}

const GITHUB_REPO_URL = "https://github.com/criptichood/lazyscreenrecorder";

export function SettingsDialog({
  open,
  appVersion,
  settings,
  onClose,
  onSave,
}: SettingsDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [draft, setDraft] = useState<AppSettings>(settings);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setDraft(settings);
  }, [settings, open]);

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
    setSaving(true);
    try {
      await onSave(draft);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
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

        {/* Scrollable Full-Height Drawer Body */}
        <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-6 py-5 text-xs">
          {/* Capture & Shortcuts */}
          <section className="space-y-3.5">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              <Keyboard className="h-3.5 w-3.5" />
              Capture &amp; Shortcuts
            </div>

            <label className="flex flex-col gap-1.5">
              <span className="font-medium">Global Snip Hotkey</span>
              <input
                type="text"
                value={draft.snip_hotkey}
                onChange={(e) => setDraft({ ...draft, snip_hotkey: e.target.value })}
                className="rounded-lg border border-[var(--border-subtle)] bg-transparent px-3 py-2 font-mono text-xs"
              />
              <span className="text-[11px] text-[var(--text-muted)]">
                Applied on next launch. Avoid Cmd+Shift+S on macOS (conflicts with Save As).
              </span>
            </label>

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
                  Immediately copy capture when Annotation Studio opens.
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
                Created by <strong className="text-[var(--text-primary)]">Cryptic Hood (@criptichood)</strong>.
                Fast cross-platform Screenshot, Annotation Studio, and Dual-Mode (16:9 + 9:16) GPU Screen Recorder.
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

        {/* Sticky Drawer Footer */}
        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-subtle)] px-6 py-3.5">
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
      </form>
    </dialog>
  );
}
