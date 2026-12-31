import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Clapperboard,
  ExternalLink,
  FolderOpen,
  Github,
  Info,
  Keyboard,
  RotateCcw,
  Scissors,
  Sparkles,
} from "lucide-react";
import {
  defaultHotkeys,
  formatHotkeyTokens,
  hotkeyComboFromEventLike,
} from "../hotkey";
import { reconcileSettingsDraft } from "../settingsDraft";
import type {
  AppSettings,
  EncoderPreference,
  ExportScale,
  ImageExportFormat,
  SeparateAudioFormat,
} from "../types";
import type { SettingsTab } from "./AppSidebar";
import { AppearanceSettings } from "./AppearanceSettings";
import { CustomSelect } from "./CustomSelect";
import { McpSettingsPanel } from "./McpSettingsPanel";
import { ToggleSwitch } from "./ToggleSwitch";

interface SettingsViewProps {
  tab: SettingsTab;
  appVersion: string;
  settings: AppSettings;
  onSave: (next: AppSettings) => Promise<void>;
  onSaveAppearance: (next: AppSettings) => Promise<void>;
}

const GITHUB_REPO_URL = "https://github.com/criptichood/lazyscreenrecorder";
const IS_MAC = navigator.userAgent.includes("Mac");
const PLATFORM_NAME = IS_MAC
  ? "macOS"
  : navigator.userAgent.includes("Windows")
    ? "Windows"
    : "Your desktop";

function HotkeyKeys({ value }: { value: string }) {
  const tokens = formatHotkeyTokens(value, IS_MAC);
  if (tokens.length === 0) {
    return <span className="text-[12.5px] text-[var(--muted)]">Not set</span>;
  }
  return (
    <span className="inline-flex items-center gap-1">
      {tokens.map((token, index) => (
        <kbd key={`${token}-${index}`} className="lsr-kbd">
          {token}
        </kbd>
      ))}
    </span>
  );
}

function HotkeyRecorder({
  value,
  defaultValue,
  resetKey,
  onChange,
}: {
  value: string;
  defaultValue: string;
  resetKey: number;
  onChange: (next: string) => void;
}) {
  const [recording, setRecording] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!recording) return;
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current?.contains(event.target as Node)) return;
      setRecording(false);
      setHint(null);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [recording]);

  useEffect(() => {
    setRecording(false);
    setHint(null);
  }, [resetKey]);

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
    <div ref={rootRef}>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => {
            setRecording((prev) => !prev);
            setHint(null);
          }}
          className={`lsr-hotkey-button ${recording ? "is-recording" : ""}`}
        >
          {recording ? (
            <span className="text-[12.5px] font-medium text-rose-300">
              Press your shortcut… (Esc to cancel)
            </span>
          ) : (
            <HotkeyKeys value={value} />
          )}
          <span className="shrink-0 text-[12px] text-[var(--subtle)]">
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
            className="icon-button"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      {hint && <div className="lsr-hotkey-hint">{hint}</div>}
    </div>
  );
}

function EditorShortcutRow({ label, keys }: { label: string; keys: string[] }) {
  return (
    <div className="lsr-shortcut-row">
      <span className="min-w-0">{label}</span>
      <span className="flex shrink-0 items-center gap-1">
        {keys.map((key, index) => (
          <kbd key={`${key}-${index}`} className="lsr-kbd">
            {key}
          </kbd>
        ))}
      </span>
    </div>
  );
}

export const SETTINGS_TAB_META: Record<SettingsTab, { label: string; subtitle: string }> = {
  general: {
    label: "General",
    subtitle: "Capture defaults, export format, audio, and encoder behavior",
  },
  shortcuts: {
    label: "Shortcuts",
    subtitle: "Global hotkeys and Snip editor reference",
  },
  mcp: {
    label: "Local MCP",
    subtitle: "Local-only agent access, scoped tokens, approvals, and audit trail",
  },
  appearance: {
    label: "Appearance",
    subtitle: "Theme and accent color for the workspace",
  },
};

export function SettingsView({
  tab,
  appVersion,
  settings,
  onSave,
  onSaveAppearance,
}: SettingsViewProps) {
  const [draft, setDraft] = useState<AppSettings>(settings);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hotkeyResetKey, setHotkeyResetKey] = useState(0);
  const previousSettingsRef = useRef(settings);

  useEffect(() => {
    const previous = previousSettingsRef.current;
    previousSettingsRef.current = settings;
    setDraft((current) => reconcileSettingsDraft(current, previous, settings));
  }, [settings]);

  useEffect(() => {
    setError(null);
  }, [tab]);


  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (tab === "mcp" || tab === "appearance") return;
    const shortcuts = [
      draft.snip_hotkey.trim(),
      draft.record_hotkey.trim(),
      draft.quick_menu_hotkey.trim(),
    ];
    if (shortcuts.some((value) => !value)) {
      setError("Each global shortcut needs a key combination.");
      return;
    }
    const normalized = shortcuts.map((value) => value.toLowerCase().replace(/\s+/g, ""));
    if (new Set(normalized).size !== normalized.length) {
      setError("Global shortcuts must be unique - choose a different combination for each action.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSave(draft);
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
  const platformNote = `${PLATFORM_NAME} may ask you to restart the app after a permission change.`;

  return (
    <form onSubmit={handleSubmit} className="settings-view">
      <div className="lsr-settings-content">
        {tab === "general" ? (
              <div className="lsr-settings-panel">
                <section>
                  <div className="lsr-settings-section-title">Capture and export</div>
                  <div className="lsr-settings-card">
                    <div className="lsr-settings-grid">
                      <label className="lsr-field">
                        <span>Filename prefix</span>
                        <input
                          type="text"
                          value={draft.filename_prefix}
                          onChange={(e) =>
                            setDraft({ ...draft, filename_prefix: e.target.value })
                          }
                          className="lsr-input"
                        />
                      </label>
                      <div className="lsr-field">
                        <span>Default export scale</span>
                        <CustomSelect<ExportScale>
                          ariaLabel="PNG Export Scale"
                          value={draft.export_scale}
                          onChange={(val) => setDraft({ ...draft, export_scale: val })}
                          options={[
                            {
                              value: "native2x",
                              label: "Native Retina (2×)",
                              description: "Full physical pixels",
                            },
                            {
                              value: "standard1x",
                              label: "Standard (1×)",
                              description: "Logical size",
                            },
                          ]}
                        />
                      </div>
                    </div>

                    <div className="lsr-field mt-3">
                      <span>Default save folder</span>
                      <div className="lsr-input-row">
                        <div
                          title={draft.default_save_dir ?? "Desktop (OS default)"}
                          className="lsr-path"
                        >
                          {draft.default_save_dir ?? "Desktop (Default)"}
                        </div>
                        <button
                          type="button"
                          onClick={async () => {
                            const picked = await invoke<string | null>("pick_save_directory");
                            if (picked) setDraft({ ...draft, default_save_dir: picked });
                          }}
                          className="button button-glass button-small"
                        >
                          <FolderOpen className="h-3.5 w-3.5" />
                          Choose
                        </button>
                        {draft.default_save_dir && (
                          <button
                            type="button"
                            onClick={() => setDraft({ ...draft, default_save_dir: null })}
                            className="button button-glass button-small button-muted"
                          >
                            Reset
                          </button>
                        )}
                      </div>
                      <span className="lsr-settings-note">
                        Recent unsaved snips stay in a private local cache, with the last 30
                        kept, and survive relaunch. Deleting a recent snip removes its cached
                        copy. Saved files are written to disk only when you save.
                      </span>
                    </div>
                  </div>

                  <div className="lsr-settings-card">
                    <div className="lsr-field">
                      <span>Image export format and compression</span>
                      <CustomSelect<ImageExportFormat>
                        ariaLabel="Export Image Format"
                        value={draft.export_format ?? "png"}
                        onChange={(val) => setDraft({ ...draft, export_format: val })}
                        options={[
                          {
                            value: "png",
                            label: "PNG (Lossless)",
                            description: "Pixel-perfect sRGB",
                          },
                          {
                            value: "webp",
                            label: "WebP (Compressed)",
                            description: "Tiny file, high clarity",
                          },
                          {
                            value: "jpg",
                            label: "JPEG (Compressed)",
                            description: "Universal small photo",
                          },
                        ]}
                      />
                    </div>
                    {(draft.export_format ?? "png") !== "png" && (
                      <div className="lsr-range-row">
                        <div className="lsr-range-head">
                          <span>Compression quality</span>
                          <span className="mono">{draft.export_quality ?? 85}%</span>
                        </div>
                        <input
                          type="range"
                          min={50}
                          max={100}
                          step={5}
                          value={draft.export_quality ?? 85}
                          onChange={(e) =>
                            setDraft({ ...draft, export_quality: Number(e.target.value) })
                          }
                        />
                      </div>
                    )}
                  </div>

                  <div className="lsr-settings-card">
                    <div className="lsr-row">
                      <div className="lsr-row-copy">
                        <strong>Auto-copy snip to clipboard</strong>
                        <small>Immediately copy a capture when Snip opens.</small>
                      </div>
                      <ToggleSwitch
                        ariaLabel="Auto-copy snip to clipboard"
                        checked={draft.auto_copy_after_snip}
                        onChange={(checked) =>
                          setDraft({ ...draft, auto_copy_after_snip: checked })
                        }
                      />
                    </div>
                  </div>
                </section>

                <section>
                  <div className="lsr-settings-section-title">Recording, audio, and GPU</div>
                  <div className="lsr-settings-card">
                    <div className="lsr-row">
                      <div className="lsr-row-copy">
                        <strong>Hide Studio window when recording starts</strong>
                        <small>
                          Clears the screen automatically. Use the floating pill to pause, mute,
                          or stop.
                        </small>
                      </div>
                      <ToggleSwitch
                        ariaLabel="Hide Studio window when recording starts"
                        checked={draft.hide_main_window_on_record}
                        onChange={(checked) =>
                          setDraft({ ...draft, hide_main_window_on_record: checked })
                        }
                      />
                    </div>
                  </div>

                  <div className="lsr-settings-card">
                    <div className="lsr-row">
                      <div className="lsr-row-copy">
                        <strong>Also save separate audio file</strong>
                        <small>
                          Exports standalone audio alongside video for transcription or Whisper.
                        </small>
                      </div>
                      <ToggleSwitch
                        ariaLabel="Also save separate audio file"
                        checked={draft.save_separate_audio}
                        onChange={(checked) =>
                          setDraft({ ...draft, save_separate_audio: checked })
                        }
                      />
                    </div>
                    {draft.save_separate_audio && (
                      <div className="mt-3 max-w-[240px]">
                        <CustomSelect<SeparateAudioFormat>
                          ariaLabel="Standalone Audio Format"
                          value={draft.separate_audio_format}
                          onChange={(val) =>
                            setDraft({ ...draft, separate_audio_format: val })
                          }
                          options={[
                            {
                              value: "m4a",
                              label: "M4A (AAC 48 kHz)",
                              description: "Compact",
                            },
                            {
                              value: "wav",
                              label: "WAV (PCM 48 kHz)",
                              description: "Uncompressed",
                            },
                          ]}
                        />
                      </div>
                    )}
                  </div>

                  <div className="lsr-settings-card">
                    <div className="lsr-field">
                      <span>Video encoder preference (GPU / CPU)</span>
                      <CustomSelect<EncoderPreference>
                        ariaLabel="Video Encoder Preference"
                        value={draft.encoder_preference}
                        onChange={(val) => setDraft({ ...draft, encoder_preference: val })}
                        options={[
                          {
                            value: "auto",
                            label: "Auto (Recommended)",
                            description: "OS GPU hardware with silent CPU fallback",
                          },
                          {
                            value: "prefer_hardware",
                            label: "Prefer Hardware GPU",
                            description: "Prefer hardware H.264 encoders when available",
                          },
                          {
                            value: "software_only",
                            label: "Software CPU Only",
                            description: "Bypass GPU hardware encoders",
                          },
                        ]}
                      />
                    </div>
                  </div>
                </section>

                <section>
                  <div className="lsr-settings-section-title">
                    <Info className="h-3 w-3" />
                    About
                  </div>
                  <div className="lsr-settings-card">
                    <div className="lsr-about-banner">
                      <div className="brand-mark">
                        <span className="brand-lens" />
                      </div>
                      <div className="lsr-about-copy">
                        <strong>LazyScreenRecorder</strong>
                        <span>
                          Version {appVersion} · MIT License
                        </span>
                      </div>
                    </div>
                    <p className="lsr-settings-note mt-3">
                      Created by{" "}
                      <strong className="text-[#e7e9ef]">Cryptic Hood (@criptichood)</strong>.
                      Fast cross-platform Snip and Dual-Mode (16:9 + 9:16) GPU Screen Recorder.
                    </p>
                    <button
                      type="button"
                      onClick={() => void invoke("open_external_url", { url: GITHUB_REPO_URL })}
                      className="lsr-github-button mt-3"
                    >
                      <span className="inline-flex items-center gap-2">
                        <Github className="h-3.5 w-3.5" />
                        github.com/criptichood/lazyscreenrecorder
                      </span>
                      <ExternalLink className="h-3.5 w-3.5 text-[var(--subtle)]" />
                    </button>
                  </div>
                </section>
              </div>
            ) : tab === "mcp" ? (
              <McpSettingsPanel />
            ) : tab === "appearance" ? (
              <AppearanceSettings settings={settings} onChange={onSaveAppearance} />
            ) : (
              <div className="lsr-settings-panel">
                <section>
                  <div className="lsr-settings-section-title">
                    <Keyboard className="h-3 w-3" />
                    Global shortcuts
                  </div>
                  <p className="lsr-settings-note mb-2">
                    Work anywhere, even when LazyScreenRecorder is hidden or another app is
                    focused. Click a shortcut to record a new combination.
                  </p>

                  <div className="lsr-settings-card">
                    <div className="lsr-row-with-icon">
                      <span className="lsr-row-icon is-rose">
                        <Scissors className="h-3.5 w-3.5" />
                      </span>
                      <div className="lsr-row-copy">
                        <strong>Snip region</strong>
                        <small>Open the screen overlay to drag and capture a region.</small>
                      </div>
                    </div>
                    <div className="mt-2.5">
                      <HotkeyRecorder
                        value={draft.snip_hotkey}
                        defaultValue={defaults.snip_hotkey}
                        resetKey={hotkeyResetKey}
                        onChange={(next) => setDraft({ ...draft, snip_hotkey: next })}
                      />
                    </div>
                  </div>

                  <div className="lsr-settings-card">
                    <div className="lsr-row-with-icon">
                      <span className="lsr-row-icon is-rose">
                        <Clapperboard className="h-3.5 w-3.5" />
                      </span>
                      <div className="lsr-row-copy">
                        <strong>Quick record region</strong>
                        <small>
                          Jump to Record, open the capture frame picker, and start with your
                          current quality and audio settings.
                        </small>
                      </div>
                    </div>
                    <div className="mt-2.5">
                      <HotkeyRecorder
                        value={draft.record_hotkey}
                        defaultValue={defaults.record_hotkey}
                        resetKey={hotkeyResetKey}
                        onChange={(next) => setDraft({ ...draft, record_hotkey: next })}
                      />
                    </div>
                  </div>

                  <div className="lsr-settings-card">
                    <div className="lsr-row-with-icon">
                      <span className="lsr-row-icon is-rose">
                        <Sparkles className="h-3.5 w-3.5" />
                      </span>
                      <div className="lsr-row-copy">
                        <strong>Quick actions menu</strong>
                        <small>
                          Open a compact menu for Snip region, full screen snip, quick record,
                          open app, or settings.
                        </small>
                      </div>
                    </div>
                    <div className="mt-2.5">
                      <HotkeyRecorder
                        value={draft.quick_menu_hotkey}
                        defaultValue={defaults.quick_menu_hotkey}
                        resetKey={hotkeyResetKey}
                        onChange={(next) => setDraft({ ...draft, quick_menu_hotkey: next })}
                      />
                    </div>
                  </div>
                </section>

                <section>
                  <div className="lsr-settings-section-title">Snip editor shortcuts</div>
                  <p className="lsr-settings-note mb-2">
                    Used while a snip or image is open in the Snip workspace.
                  </p>
                  <div className="grid gap-1.5">
                    <EditorShortcutRow label="Select or move tool" keys={["V"]} />
                    <EditorShortcutRow label="Pan canvas" keys={["Space", "Drag"]} />
                    <EditorShortcutRow label="Zoom at cursor" keys={["Scroll"]} />
                    <EditorShortcutRow label="Undo" keys={[mod, "Z"]} />
                    <EditorShortcutRow label="Redo" keys={[mod, "Shift", "Z"]} />
                    <EditorShortcutRow label="Copy flattened image" keys={[mod, "C"]} />
                    <EditorShortcutRow label="Save or update original" keys={[mod, "S"]} />
                    <EditorShortcutRow label="Save as new image" keys={[mod, "Shift", "S"]} />
                    <EditorShortcutRow label="Fit image to window" keys={[mod, "0"]} />
                    <EditorShortcutRow label="Apply crop" keys={["Enter"]} />
                    <EditorShortcutRow label="Cancel crop" keys={["Esc"]} />
                    <EditorShortcutRow label="Delete selected annotation" keys={["Backspace"]} />
                  </div>
                </section>

                <section>
                  <div className="lsr-settings-section-title">Menu bar tray</div>
                  <div className="lsr-settings-card">
                    <p className="lsr-settings-note">
                      Click the menu bar icon for New Region Snip, Full Screen Snip, Quick Record
                      Region, Quick Actions Menu, Open LazyScreenRecorder, and Quit.
                    </p>
                    <p className="lsr-settings-note mt-2">
                      Shortcut changes are registered immediately after you click{" "}
                      <strong className="text-[#e7e9ef]">Save Settings</strong>. If a shortcut
                      conflicts with another app, a warning banner tells you which one failed.
                    </p>
                  </div>
                </section>
              </div>
            )}

      </div>

      <footer className="lsr-settings-footer glass-panel">
        {tab === "appearance" ? (
          <span className="lsr-settings-footer-note">
            Appearance changes apply immediately and are saved automatically.
          </span>
        ) : tab === "mcp" ? (
          <span className="lsr-settings-footer-note">
            MCP changes apply immediately. Local MCP resets to off every launch.
          </span>
        ) : (
          <>
            {error ? (
              <div className="lsr-footer-error" title={error}>
                {error}
              </div>
            ) : (
              <span className="lsr-settings-footer-note">{platformNote}</span>
            )}
            <button
              type="button"
              onClick={() => {
                setDraft(settings);
                setError(null);
                setHotkeyResetKey((key) => key + 1);
              }}
              className="button button-glass button-small"
            >
              Discard
            </button>
            <button
              type="submit"
              disabled={saving}
              className="button button-primary button-small"
            >
              {saving ? "Saving…" : "Save settings"}
            </button>
          </>
        )}
      </footer>
    </form>
  );
}
