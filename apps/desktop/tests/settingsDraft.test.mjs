import test from "node:test";
import assert from "node:assert/strict";

import {
  reconcileSettingsDraft,
  sameNonAppearanceSettings,
  sameSettings,
} from "../src/settingsDraft.ts";

const saved = {
  filename_prefix: "Snip",
  snip_hotkey: "Cmd+Option+S",
  auto_copy_after_snip: false,
  theme: "dark",
  accent: "rose",
};

test("appearance-only updates preserve unrelated dirty draft fields", () => {
  const draft = {
    ...saved,
    filename_prefix: "Draft",
    auto_copy_after_snip: true,
  };
  const next = {
    ...saved,
    theme: "light",
    accent: "violet",
  };

  assert.equal(sameSettings(saved, next), false);
  assert.equal(sameNonAppearanceSettings(saved, next), true);

  const result = reconcileSettingsDraft(draft, saved, next);
  assert.equal(result.filename_prefix, "Draft");
  assert.equal(result.auto_copy_after_snip, true);
  assert.equal(result.theme, "light");
  assert.equal(result.accent, "violet");
});

test("non-appearance updates replace the draft with saved settings", () => {
  const draft = { ...saved, filename_prefix: "Draft" };
  const next = { ...saved, filename_prefix: "Saved" };

  const result = reconcileSettingsDraft(draft, saved, next);
  assert.deepEqual(result, next);
});

test("identical settings updates keep the current draft reference", () => {
  const draft = { ...saved, filename_prefix: "Draft" };
  const result = reconcileSettingsDraft(draft, saved, { ...saved });
  assert.equal(result, draft);
});
