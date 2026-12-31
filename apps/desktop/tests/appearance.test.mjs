import test from "node:test";
import assert from "node:assert/strict";

import {
  applyCachedAppearance,
  applySettingsAppearance,
  resolvedTheme,
  watchSystemTheme,
} from "../src/appearance.ts";

function installDom({ light = false, storage = new Map() } = {}) {
  const dataset = {};
  const mediaListeners = new Set();
  const media = {
    matches: light,
    addEventListener: (_type, callback) => mediaListeners.add(callback),
    removeEventListener: (_type, callback) => mediaListeners.delete(callback),
  };
  globalThis.document = { documentElement: { dataset } };
  globalThis.window = {
    matchMedia: () => media,
    localStorage: {
      getItem: (key) => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: (key) => storage.delete(key),
    },
  };
  return { dataset, media, mediaListeners, storage };
}

function cleanupDom() {
  delete globalThis.window;
  delete globalThis.document;
}

test("resolvedTheme follows system preference and explicit themes", () => {
  try {
    installDom({ light: false });
    assert.equal(resolvedTheme("system"), "dark");
    assert.equal(resolvedTheme("light"), "light");
    assert.equal(resolvedTheme("dark"), "dark");

    cleanupDom();
    installDom({ light: true });
    assert.equal(resolvedTheme("system"), "light");
    assert.equal(resolvedTheme("dark"), "dark");
  } finally {
    cleanupDom();
  }
});

test("applySettingsAppearance sets root attributes and caches only appearance", () => {
  try {
    const { dataset, storage } = installDom({ light: true });
    applySettingsAppearance({ theme: "system", accent: "amber" });

    assert.equal(dataset.theme, "light");
    assert.equal(dataset.themePreference, "system");
    assert.equal(dataset.accent, "amber");
    assert.equal(storage.size, 1);
    const cached = JSON.parse([...storage.values()][0]);
    assert.deepEqual(cached, { theme: "system", accent: "amber" });
  } finally {
    cleanupDom();
  }
});

test("applyCachedAppearance restores valid cache and ignores invalid cache", () => {
  try {
    const storage = new Map([["lsr.appearance.v1", JSON.stringify({ theme: "light", accent: "cyan" })]]);
    const { dataset } = installDom({ light: false, storage });
    applyCachedAppearance();
    assert.equal(dataset.theme, "light");
    assert.equal(dataset.themePreference, "light");
    assert.equal(dataset.accent, "cyan");

    cleanupDom();
    const badStorage = new Map([["lsr.appearance.v1", JSON.stringify({ theme: "light", accent: "not-a-color" })]]);
    const badDom = installDom({ light: false, storage: badStorage });
    applyCachedAppearance();
    assert.equal(badDom.dataset.theme, undefined);
    assert.equal(badDom.dataset.accent, undefined);
  } finally {
    cleanupDom();
  }
});

test("watchSystemTheme registers and removes its listener", () => {
  try {
    const { mediaListeners } = installDom();
    let calls = 0;
    const unsubscribe = watchSystemTheme(() => {
      calls += 1;
    });
    assert.equal(mediaListeners.size, 1);
    for (const callback of mediaListeners) callback();
    assert.equal(calls, 1);
    unsubscribe();
    assert.equal(mediaListeners.size, 0);
  } finally {
    cleanupDom();
  }
});
