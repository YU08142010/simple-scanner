// Run with node --test tests/camera.test.mjs on Node 22.18+
import assert from "node:assert/strict";
import test from "node:test";
import { PaperTracker } from "../src/paperTracker.ts";
import { detectWithCv, loadCv } from "../src/detect.ts";

const frame = (offset = 0, sharpness = 100) => ({
  corners: [[.1, .1], [.9, .1], [.9, .9], [.1, .9]].map(([x, y]) => [x + offset, y]),
  sharpness,
});

test("small jitter, a missed detection and a focus spike do not restart the timer", () => {
  const tracker = new PaperTracker();
  tracker.update(frame(), 0);
  const jitter = tracker.update(frame(.017, 400), 200);
  assert.ok(jitter.shown[0][0] < .11);
  const lost = tracker.update({ corners: null, sharpness: 0 }, 400);
  assert.deepEqual(lost.shown, jitter.shown);
  assert.equal(lost.progress, 0);
  assert.ok(tracker.update(frame(), 600).progress < 1);
  assert.equal(tracker.update(frame(), 800).progress, 1);
});

test("blur, movement and removal cannot trigger the shutter", () => {
  const tracker = new PaperTracker();
  for (const time of [0, 230, 450]) tracker.update(frame(), time);
  assert.ok(tracker.update(frame(0, 15), 700).progress < 1);
  assert.equal(tracker.update(frame(.085), 950).progress, 0);
  assert.equal(tracker.update({ corners: null, sharpness: 0 }, 1600).shown, null);
  assert.equal(tracker.update(frame(.085), 1800).progress, 0);
});

test("device detection distinguishes paper from a grid and accepts small pages", async () => {
  const cv = await loadCv();
  const detect = (draw) => detectWithCv({
    ...cv,
    imread() {
      const color = (v) => new cv.Scalar(v, v, v, 255);
      const mat = new cv.Mat(600, 800, cv.CV_8UC4, color(215));
      draw((x, y, r, b, v, thickness = -1) =>
        cv.rectangle(mat, new cv.Point(x, y), new cv.Point(r, b), color(v), thickness));
      return mat;
    },
  }, {}).corners;
  assert.equal(detect((rect) => rect(30, 60, 390, 540, 10, 4)), null);
  const paper = detect((rect) => {
    rect(120, 90, 680, 510, 230);
    for (let x = 180; x < 650; x += 40) rect(x, 150, x + 2, 450, 20);
    rect(180, 150, 620, 450, 20, 3);
  });
  assert.ok(Math.abs(paper[0][0] - .15) < .015);
  assert.ok(detect((rect) => rect(280, 220, 520, 380, 248)));
});

test("turning a page restarts stability even if the four corners do not move", async () => {
  const { PageTurn } = await import("../src/paperTracker.ts");
  const old = Float32Array.of(1, 1, -1, -1);
  const hand = Float32Array.of(1, -1, 1, -1);
  const next = Float32Array.of(-1, -1, 1, 1);
  const turn = new PageTurn(old);
  let tracker = new PaperTracker();
  const update = (sig, now) => {
    const state = turn.update(sig);
    if (state.changed) tracker = new PaperTracker();
    return state.turned && tracker.update(frame(), now).progress === 1;
  };
  assert.equal(update(old, 0), false);
  for (const time of [100, 350, 600]) assert.equal(update(hand, time), false);
  for (const time of [800, 1100, 1400]) assert.equal(update(next, time), false);
  assert.equal(update(next, 1500), true);
  assert.equal(update(old, 2000), false);
});

test("failed save re-arms the shutter without moving the paper or reusing stale frames", async () => {
  const { retryCapture } = await import("../src/paperTracker.ts");
  const state = { tracker: new PaperTracker(), gen: 0, cands: ["old"], armed: false, retryAfter: 0 };
  for (const time of [0, 350, 700]) state.tracker.update(frame(), time);
  retryCapture(state, 800);
  assert.equal(state.gen, 1);
  assert.deepEqual(state.cands, []);
  assert.equal(state.tracker.update(frame(), 900).progress, 0);
  state.tracker.update(frame(), 1500);
  assert.ok(state.armed && state.retryAfter === 2300);
  assert.equal(state.tracker.update(frame(), 2300).progress, 1);
});
