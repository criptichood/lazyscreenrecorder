import test from "node:test";
import assert from "node:assert/strict";

import {
  defaultHotkeys,
  formatHotkeyLabel,
  formatHotkeyTokens,
  hotkeyComboFromEventLike,
} from "../src/hotkey.ts";

const baseEvent = {
  key: "s",
  code: "KeyS",
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
};

test("default hotkeys differ per platform and format cleanly", () => {
  assert.deepEqual(defaultHotkeys(true), {
    snip_hotkey: "Cmd+Option+S",
    record_hotkey: "Cmd+Option+R",
    quick_menu_hotkey: "Cmd+Option+M",
  });
  assert.deepEqual(defaultHotkeys(false), {
    snip_hotkey: "Ctrl+Shift+S",
    record_hotkey: "Ctrl+Shift+R",
    quick_menu_hotkey: "Ctrl+Shift+M",
  });
  assert.deepEqual(formatHotkeyTokens("Cmd+Option+S", true), ["⌘", "⌥", "S"]);
  assert.equal(formatHotkeyLabel("Cmd+Option+S", true), "⌘⌥S");
  assert.equal(formatHotkeyLabel("Ctrl+Shift+S", false), "Ctrl + Shift + S");
});

test("hotkey capture builds platform accelerators and rejects bare keys", () => {
  const mac = hotkeyComboFromEventLike({ ...baseEvent, metaKey: true, altKey: true }, true);
  assert.deepEqual(mac, { combo: "Cmd+Option+S", error: null });

  const macShift = hotkeyComboFromEventLike(
    { ...baseEvent, key: "R", metaKey: true, shiftKey: true },
    true,
  );
  assert.deepEqual(macShift, { combo: "Cmd+Shift+R", error: null });

  const pc = hotkeyComboFromEventLike({ ...baseEvent, ctrlKey: true, altKey: true }, false);
  assert.deepEqual(pc, { combo: "Ctrl+Alt+S", error: null });

  const modifierOnly = hotkeyComboFromEventLike({ ...baseEvent, key: "Meta", metaKey: true }, true);
  assert.deepEqual(modifierOnly, { combo: null, error: null });

  const bare = hotkeyComboFromEventLike(baseEvent, true);
  assert.equal(bare.combo, null);
  assert.match(bare.error ?? "", /modifier/i);
});

test("hotkey capture supports space and function keys", () => {
  const space = hotkeyComboFromEventLike(
    { ...baseEvent, key: " ", code: "Space", metaKey: true, altKey: true },
    true,
  );
  assert.deepEqual(space, { combo: "Cmd+Option+Space", error: null });

  const fkey = hotkeyComboFromEventLike(
    { ...baseEvent, key: "F8", code: "F8", ctrlKey: true, shiftKey: true },
    false,
  );
  assert.deepEqual(fkey, { combo: "Ctrl+Shift+F8", error: null });
});
