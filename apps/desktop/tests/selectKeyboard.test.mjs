import test from "node:test";
import assert from "node:assert/strict";

import { nextSelectIndex } from "../src/selectKeyboard.ts";

test("keyboard option navigation wraps and handles edges", () => {
  assert.equal(nextSelectIndex(-1, 3, "ArrowDown"), 0);
  assert.equal(nextSelectIndex(-1, 3, "ArrowUp"), 2);
  assert.equal(nextSelectIndex(0, 3, "ArrowDown"), 1);
  assert.equal(nextSelectIndex(2, 3, "ArrowDown"), 0);
  assert.equal(nextSelectIndex(0, 3, "ArrowUp"), 2);
  assert.equal(nextSelectIndex(1, 3, "Home"), 0);
  assert.equal(nextSelectIndex(1, 3, "End"), 2);
  assert.equal(nextSelectIndex(0, 0, "ArrowDown"), -1);
});
