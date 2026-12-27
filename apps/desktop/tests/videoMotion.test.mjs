import test from "node:test";
import assert from "node:assert/strict";

import {
  formatPlaybackTime,
  motionPosAt,
  portraitVideoStyle,
} from "../src/videoMotion.ts";

const motion = {
  version: 1,
  master_width: 1920,
  master_height: 1080,
  mobile_width: 720,
  keyframes: [
    { t: 0, pos: 0 },
    { t: 2, pos: 1 },
    { t: 4, pos: 1 },
  ],
};

test("motionPosAt interpolates keyframes and clamps at the ends", () => {
  assert.equal(motionPosAt(motion, -1), 0);
  assert.equal(motionPosAt(motion, 0), 0);
  assert.equal(motionPosAt(motion, 1), 0.5);
  assert.equal(motionPosAt(motion, 2), 1);
  assert.equal(motionPosAt(motion, 10), 1);
  assert.equal(motionPosAt(null, 1), 0.5);
  assert.equal(motionPosAt({ ...motion, keyframes: [] }, 1), 0.5);
});

test("portraitVideoStyle pans the video across the 9:16 frame", () => {
  const left = portraitVideoStyle(1920, 1080, 0);
  const center = portraitVideoStyle(1920, 1080, 0.5);
  const right = portraitVideoStyle(1920, 1080, 1);

  // 16:9 master inside a 9:16 frame: crop width is 608px (1080 * 9 / 16),
  // so the video is rendered at ~316% width and pans left.
  assert.ok(Math.abs(parseFloat(left.width) - (1920 / 608) * 100) < 0.01);
  assert.equal(left.height, "100%");
  assert.equal(left.left, "0%");
  assert.ok(parseFloat(center.left) < 0);
  assert.ok(parseFloat(right.left) < parseFloat(center.left));
  const slack = 1920 - 608;
  assert.ok(Math.abs(parseFloat(right.left) - -(slack / 608) * 100) < 0.01);
});

test("formatPlaybackTime handles mm:ss and hours", () => {
  assert.equal(formatPlaybackTime(0), "0:00");
  assert.equal(formatPlaybackTime(65), "1:05");
  assert.equal(formatPlaybackTime(3661), "1:01:01");
  assert.equal(formatPlaybackTime(Number.NaN), "0:00");
});
