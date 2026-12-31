import type { AccentColor, AppSettings, ThemePreference } from "./types";

export interface AppearanceChoice<T extends string> {
  value: T;
  label: string;
  description: string;
  swatch?: string;
}

export const THEME_OPTIONS: AppearanceChoice<ThemePreference>[] = [
  {
    value: "system",
    label: "System",
    description: "Follow your operating system appearance",
  },
  {
    value: "dark",
    label: "Dark",
    description: "Always use the dark workspace",
  },
  {
    value: "light",
    label: "Light",
    description: "Always use the light workspace",
  },
];

export const ACCENT_OPTIONS: AppearanceChoice<AccentColor>[] = [
  { value: "rose", label: "Rose", description: "Warm pink-red accent", swatch: "#fb5a74" },
  { value: "violet", label: "Violet", description: "Soft purple accent", swatch: "#8b5cf6" },
  { value: "blue", label: "Blue", description: "Clear blue accent", swatch: "#3b82f6" },
  { value: "cyan", label: "Cyan", description: "Cool teal accent", swatch: "#06b6d4" },
  { value: "emerald", label: "Emerald", description: "Fresh green accent", swatch: "#10b981" },
  { value: "amber", label: "Amber", description: "Golden amber accent", swatch: "#f59e0b" },
  { value: "orange", label: "Orange", description: "Energetic orange accent", swatch: "#f97316" },
];

const STORAGE_KEY = "lsr.appearance.v1";

function isThemePreference(value: unknown): value is ThemePreference {
  return value === "system" || value === "dark" || value === "light";
}

function isAccentColor(value: unknown): value is AccentColor {
  return ACCENT_OPTIONS.some((option) => option.value === value);
}

export function resolvedTheme(theme: ThemePreference): "dark" | "light" {
  if (theme === "system") {
    return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  }
  return theme;
}

export function applyAppearance(theme: ThemePreference, accent: AccentColor): void {
  const root = document.documentElement;
  root.dataset.theme = resolvedTheme(theme);
  root.dataset.themePreference = theme;
  root.dataset.accent = accent;
}

export function applySettingsAppearance(
  settings: Pick<AppSettings, "theme" | "accent">,
): void {
  applyAppearance(settings.theme, settings.accent);
  try {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ theme: settings.theme, accent: settings.accent }),
    );
  } catch {
    // Local storage is only a startup cache for the first paint.
  }
}

export function applyCachedAppearance(): void {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as { theme?: unknown; accent?: unknown };
    if (isThemePreference(parsed.theme) && isAccentColor(parsed.accent)) {
      applyAppearance(parsed.theme, parsed.accent);
    }
  } catch {
    // Ignore corrupt cache and use the default dark appearance.
  }
}

export function watchSystemTheme(callback: () => void): () => void {
  const media = window.matchMedia("(prefers-color-scheme: light)");
  media.addEventListener("change", callback);
  return () => media.removeEventListener("change", callback);
}
