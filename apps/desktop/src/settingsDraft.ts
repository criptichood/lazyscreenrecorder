import type { AppSettings } from "./types";

const APPEARANCE_KEYS = new Set<keyof AppSettings>(["theme", "accent"]);

function comparableKeys(a: AppSettings, b: AppSettings): Set<keyof AppSettings> {
  return new Set([...(Object.keys(a) as (keyof AppSettings)[]), ...(Object.keys(b) as (keyof AppSettings)[])]);
}

export function sameSettings(a: AppSettings, b: AppSettings): boolean {
  for (const key of comparableKeys(a, b)) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

export function sameNonAppearanceSettings(a: AppSettings, b: AppSettings): boolean {
  for (const key of comparableKeys(a, b)) {
    if (APPEARANCE_KEYS.has(key)) continue;
    if (a[key] !== b[key]) return false;
  }
  return true;
}

export function reconcileSettingsDraft(
  draft: AppSettings,
  previousSettings: AppSettings,
  nextSettings: AppSettings,
): AppSettings {
  if (sameSettings(previousSettings, nextSettings)) return draft;
  if (sameNonAppearanceSettings(previousSettings, nextSettings)) {
    return {
      ...draft,
      theme: nextSettings.theme,
      accent: nextSettings.accent,
    };
  }
  return nextSettings;
}
