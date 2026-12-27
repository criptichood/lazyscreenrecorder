import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import type { AppSettings, EncoderPreference, ExportScale, SeparateAudioFormat } from "../types";

interface SettingsDialogProps {
  open: boolean;
  settings: AppSettings;
  onClose: () => void;
  onSave: (next: AppSettings) => Promise<void>;
}

export function SettingsDialog({ open, settings, onClose, onSave }: SettingsDialogProps) {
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
    >
      <form onSubmit={handleSubmit} className="flex flex-col">
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-4">
          <h1 id="settings-title" className="text-base font-semibold">
            LazyScreenRecorder Settings
          </h1>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-black/10 dark:hover:bg-white/10"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex flex-col gap-4 px-5 py-4 text-sm">
          <label className="flex flex-col gap-1.5">
            <span className="font-medium">Global Snip Hotkey</span>
            <input
              type="text"
              value={draft.snip_hotkey}
              onChange={(e) => setDraft({ ...draft, snip_hotkey: e.target.value })}
              className="rounded-lg border border-[var(--border-subtle)] bg-transparent px-3 py-2 font-mono text-xs"
            />
            <span className="text-xs text-[var(--text-muted)]">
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

            <label className="flex flex-col gap-1.5">
              <span className="font-medium">PNG Export Scale</span>
              <select
                value={draft.export_scale}
                onChange={(e) => setDraft({ ...draft, export_scale: e.target.value as ExportScale })}
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-3 py-2 text-xs"
              >
                <option value="native2x">Native Retina (2×)</option>
                <option value="standard1x">Standard (1×)</option>
              </select>
            </label>
          </div>

          <label className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border-subtle)] px-3 py-2.5">
            <div>
              <div className="font-medium">Auto-copy snip to clipboard</div>
              <div className="text-xs text-[var(--text-muted)]">
                Immediately copy raw capture when Annotation Studio opens.
              </div>
            </div>
            <input
              type="checkbox"
              checked={draft.auto_copy_after_snip}
              onChange={(e) => setDraft({ ...draft, auto_copy_after_snip: e.target.checked })}
              className="h-4 w-4"
            />
          </label>

          <div className="flex flex-col gap-2 rounded-lg border border-[var(--border-subtle)] px-3 py-2.5">
            <label className="flex items-center justify-between gap-3">
              <div>
                <div className="font-medium">Also save separate audio file (Recordings)</div>
                <div className="text-xs text-[var(--text-muted)]">
                  Exports standalone audio alongside video for fast transcription / Whisper.
                </div>
              </div>
              <input
                type="checkbox"
                checked={draft.save_separate_audio}
                onChange={(e) => setDraft({ ...draft, save_separate_audio: e.target.checked })}
                className="h-4 w-4"
              />
            </label>
            {draft.save_separate_audio && (
              <label className="flex items-center justify-between pt-1 text-xs">
                <span className="text-[var(--text-muted)]">Standalone Audio Format</span>
                <select
                  value={draft.separate_audio_format}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      separate_audio_format: e.target.value as SeparateAudioFormat,
                    })
                  }
                  className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-2 py-1"
                >
                  <option value="m4a">M4A (AAC 48 kHz — compact)</option>
                  <option value="wav">WAV (uncompressed)</option>
                </select>
              </label>
            )}
          </div>

          <label className="flex flex-col gap-1.5">
            <span className="font-medium">Video Encoder Preference (GPU / CPU)</span>
            <select
              value={draft.encoder_preference}
              onChange={(e) =>
                setDraft({ ...draft, encoder_preference: e.target.value as EncoderPreference })
              }
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-3 py-2 text-xs"
            >
              <option value="auto">Auto (OS GPU Hardware with silent CPU fallback)</option>
              <option value="prefer_hardware">Prefer Hardware GPU</option>
              <option value="software_only">Software CPU Only</option>
            </select>
          </label>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-[var(--border-subtle)] px-3.5 py-1.5 text-xs font-medium hover:bg-black/5 dark:hover:bg-white/5"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="rounded-lg bg-rose-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-rose-500 disabled:opacity-50"
          >
            {saving ? "Saving…" : "Save Settings"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
