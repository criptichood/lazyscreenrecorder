import test from "node:test";
import assert from "node:assert/strict";

import {
  applyCropRect,
  clampRectToBounds,
  clearAllAnnotations,
  createInitialHistory,
  deleteSelectedAnnotation,
  hitTestAnnotation,
  hitTestCropHandle,
  hitTestHandle,
  isPointInRect,
  moveAnnotationBy,
  moveCropRect,
  nextStepBadgeNumber,
  normalizeRect,
  pushAnnotation,
  redoHistory,
  resizeAnnotationHandle,
  resizeCropHandle,
  undoHistory,
} from "../src/annotationReducer.ts";

test("push, undo, redo, and delete maintain immutable history", () => {
  let state = createInitialHistory();
  state = pushAnnotation(state, {
    id: "a1",
    kind: "redact",
    color: "#0f172a",
    strokeWidth: 4,
    rect: { x: 10, y: 20, width: 100, height: 40 },
  });
  assert.equal(state.present.annotations.length, 1);
  assert.equal(state.selectedId, "a1");

  state = pushAnnotation(state, {
    id: "a2",
    kind: "step_badge",
    color: "#e11d48",
    strokeWidth: 4,
    at: { x: 50, y: 60 },
    step: 1,
    radius: 18,
  });
  assert.equal(nextStepBadgeNumber(state.present.annotations), 2);

  state = undoHistory(state);
  assert.equal(state.present.annotations.length, 1);

  state = redoHistory(state);
  assert.equal(state.present.annotations.length, 2);

  state = { ...state, selectedId: "a1" };
  state = deleteSelectedAnnotation(state);
  assert.equal(state.present.annotations.length, 1);
  assert.equal(state.present.annotations[0].id, "a2");

  state = applyCropRect(state, { x: 0, y: 0, width: 200, height: 200 });
  assert.deepEqual(state.present.cropRect, { x: 0, y: 0, width: 200, height: 200 });

  state = clearAllAnnotations(state);
  assert.equal(state.present.annotations.length, 0);
  assert.equal(state.present.cropRect, null);
});

test("normalizeRect and moveAnnotationBy preserve geometry", () => {
  const r = normalizeRect(120, 80, 20, 10);
  assert.deepEqual(r, { x: 20, y: 10, width: 100, height: 70 });

  const moved = moveAnnotationBy(
    {
      id: "b1",
      kind: "rect",
      color: "#e11d48",
      strokeWidth: 3,
      rect: r,
    },
    15,
    -5,
  );
  assert.equal(moved.kind, "rect");
  assert.deepEqual(moved.rect, { x: 35, y: 5, width: 100, height: 70 });
  assert.equal(hitTestAnnotation(moved, 40, 10), true);
  assert.equal(hitTestAnnotation(moved, 400, 400), false);
});

test("hitTestHandle and resizeAnnotationHandle resize arrows and boxes", () => {
  const arrow = {
    id: "ar1",
    kind: "arrow",
    color: "#e11d48",
    strokeWidth: 4,
    from: { x: 10, y: 20 },
    to: { x: 110, y: 120 },
  };
  assert.equal(hitTestHandle(arrow, 112, 118, 12), "to");
  const resizedArrow = resizeAnnotationHandle(arrow, "to", { x: 200, y: 50 });
  assert.deepEqual(resizedArrow.to, { x: 200, y: 50 });

  const box = {
    id: "bx1",
    kind: "rect",
    color: "#e11d48",
    strokeWidth: 3,
    rect: { x: 50, y: 50, width: 100, height: 80 },
  };
  assert.equal(hitTestHandle(box, 150, 130, 10), "se");
  const resizedBox = resizeAnnotationHandle(box, "se", { x: 250, y: 200 });
  assert.deepEqual(resizedBox.rect, { x: 50, y: 50, width: 200, height: 150 });
});

test("crop helpers hit-test, resize, move, and clamp inside bounds", () => {
  const crop = { x: 100, y: 80, width: 300, height: 200 };
  assert.equal(hitTestCropHandle(crop, 102, 82, 12), "nw");
  assert.equal(hitTestCropHandle(crop, 400, 280, 12), "se");
  assert.equal(hitTestCropHandle(crop, 250, 180, 12), null);
  assert.equal(isPointInRect(crop, 250, 180), true);
  assert.equal(isPointInRect(crop, 50, 180), false);

  const resized = resizeCropHandle(crop, "se", { x: 600, y: 500 }, 500, 400);
  assert.deepEqual(resized, { x: 100, y: 80, width: 400, height: 320 });

  const moved = moveCropRect(crop, 500, -500, 800, 600);
  assert.deepEqual(moved, { x: 500, y: 0, width: 300, height: 200 });

  const clamped = clampRectToBounds({ x: -20, y: 350, width: 900, height: 200 }, 800, 600);
  assert.deepEqual(clamped, { x: 0, y: 350, width: 800, height: 200 });
});
