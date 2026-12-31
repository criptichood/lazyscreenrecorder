import { Check, Monitor, Moon, Sun } from "lucide-react";
import { ACCENT_OPTIONS, THEME_OPTIONS } from "../appearance";
import type { AccentColor, AppSettings, ThemePreference } from "../types";

interface AppearanceSettingsProps {
  settings: AppSettings;
  onChange: (next: AppSettings) => Promise<void> | void;
}

const THEME_ICONS: Record<ThemePreference, typeof Sun> = {
  system: Monitor,
  dark: Moon,
  light: Sun,
};

export function AppearanceSettings({ settings, onChange }: AppearanceSettingsProps) {
  const activeAccent =
    ACCENT_OPTIONS.find((option) => option.value === settings.accent) ?? ACCENT_OPTIONS[0];

  return (
    <div className="appearance-settings">
      <section>
        <div className="lsr-settings-section-title">Theme</div>
        <div className="lsr-settings-card">
          <p className="lsr-settings-note">
            Choose a fixed theme or let LazyScreenRecorder follow your operating system.
          </p>
          <div className="appearance-theme-grid mt-3" role="radiogroup" aria-label="Theme">
            {THEME_OPTIONS.map((option) => {
              const Icon = THEME_ICONS[option.value];
              const active = settings.theme === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => void onChange({ ...settings, theme: option.value })}
                  className={`appearance-theme-card ${active ? "is-active" : ""}`}
                >
                  <span className="appearance-theme-icon">
                    <Icon className="h-4 w-4" />
                  </span>
                  <span className="appearance-theme-copy">
                    <strong>{option.label}</strong>
                    <small>{option.description}</small>
                  </span>
                  {active && (
                    <span className="appearance-check" aria-hidden="true">
                      <Check className="h-3 w-3" />
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </section>

      <section>
        <div className="lsr-settings-section-title">Accent color</div>
        <div className="lsr-settings-card">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="lsr-settings-note">
              Used for highlights, active controls, focus states, and primary actions.
            </p>
            <span className="appearance-current-accent">
              <span
                className="appearance-swatch-dot"
                style={{ background: activeAccent.swatch }}
              />
              {activeAccent.label}
            </span>
          </div>

          <div className="appearance-accent-grid mt-3" role="radiogroup" aria-label="Accent color">
            {ACCENT_OPTIONS.map((option) => {
              const active = settings.accent === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  title={option.description}
                  onClick={() =>
                    void onChange({ ...settings, accent: option.value as AccentColor })
                  }
                  className={`appearance-accent-option ${active ? "is-active" : ""}`}
                >
                  <span
                    className="appearance-accent-swatch"
                    style={{ background: option.swatch }}
                  >
                    {active && <Check className="h-3.5 w-3.5" />}
                  </span>
                  <span className="appearance-accent-label">{option.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      <section className="lsr-settings-card appearance-note-card">
        <p className="lsr-settings-note">
          Appearance changes apply immediately and are saved automatically. Capture overlays and
          recording controls keep their high-contrast styling so they remain visible over any
          desktop content.
        </p>
      </section>
    </div>
  );
}
