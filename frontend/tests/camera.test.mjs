// Run with node --test tests/camera.test.mjs on Node 22.18+
import assert from "node:assert/strict";
import test from "node:test";
import { trackCorners } from "../src/opticalFlow.ts";
import { PaperTracker, nextTick } from "../src/paperTracker.ts";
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
  assert.equal(lost.progress, jitter.progress);
  assert.equal(tracker.update(frame(), 600).progress, jitter.progress);
  assert.ok(tracker.update(frame(), 800).progress < 1);
  assert.equal(tracker.update(frame(), 1100).progress, 1);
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

test("one corner oscillating by 1.2% is filtered and the shutter still fires", () => {
  const tracker = new PaperTracker();
  let ready = false;
  for (let i = 0; i < 16; i++) {
    const det = frame();
    det.corners[0][0] += i % 2 ? .012 : -.012;
    const state = tracker.update(det, i * 200);
    if (i) {
      assert.ok(!state.reset);
      assert.ok(Math.abs(state.shown[0][0] - .1) < .012);
    }
    ready ||= state.progress === 1;
  }
  assert.ok(ready);
});

test("gauge pauses for blur, slows with shake, decays for movement and resets for displacement", () => {
  const tracker = new PaperTracker();
  tracker.update(frame(), 0);
  const stable = tracker.update(frame(), 200).progress;
  const shake = tracker.update(frame(.023), 400).progress;
  assert.ok(shake > stable && shake < stable * 2);
  assert.equal(tracker.update(frame(0, 5), 500).progress, shake);
  const moving = tracker.update(frame(.045), 600);
  assert.ok(moving.moving && moving.progress > 0 && moving.progress < shake);
  assert.equal(tracker.update(frame(-.06), 700).progress, 0);
  assert.equal(nextTick(30), 90);
  assert.equal(nextTick(160), 16);
});

test("optical flow follows the page during brief loss without triggering a capture", () => {
  const image = (dx, dy) => {
    const pixels = new Uint8Array(160 * 120);
    for (let y = 12 + dy; y < 108 + dy; y++) pixels.fill(210, y * 160 + 16 + dx, y * 160 + 144 + dx);
    return { width: 160, height: 120, pixels };
  };
  const first = image(0, 0), next = image(3, -2);
  const flow = trackCorners(first, next, frame().corners);
  for (const offset of flow) assert.deepEqual(offset, [3 / 160, -2 / 120]);
  const tracker = new PaperTracker();
  tracker.update(frame(), 0, first);
  const hold = tracker.update({ corners: null, sharpness: 0 }, 200, next);
  assert.equal(hold.shown[0][0], .1 + 3 / 160);
  assert.equal(hold.progress, 0);
  assert.equal(tracker.update({ corners: null, sharpness: 0 }, 550, next).shown, null);
});

test("device detects a darker sheet, faint boundaries and equal-luminance colors with a gap", async () => {
  const cv = await loadCv();
  for (const [desk, paper] of [[[230,230,230],220], [[228,228,228],230], [[226,181,245],202]]) {
    const det = detectWithCv({
      ...cv,
      imread() {
        const bg = new cv.Scalar(...desk, 255);
        const m = new cv.Mat(600, 800, cv.CV_8UC4, bg);
        cv.rectangle(m, new cv.Point(120, 90), new cv.Point(680, 510), new cv.Scalar(paper,paper,paper,255), -1);
        cv.rectangle(m, new cv.Point(392, 90), new cv.Point(407, 510), bg, -1);
        return m;
      },
    }, {});
    assert.ok(det.corners && Math.abs(det.corners[0][0] - .15) < .02 && Math.abs(det.corners[2][0] - .85) < .02);
  }
});

test("back-and-forth jitter settles without stalling at 95 percent", () => {
  for (const amplitude of [.016, .02]) {
    for (const wholePage of [false, true]) {
      const tracker = new PaperTracker();
      let firstReady = Infinity;
      for (let i = 0; i < 16; i++) {
        const det = frame();
        for (const point of det.corners.slice(0, wholePage ? 4 : 1)) point[0] += i % 2 ? amplitude : -amplitude;
        const result = tracker.update(det, 120 * i);
        if (i >= 3) assert.ok(Math.abs(result.shown[0][0] - .1) < .001);
        if (result.progress === 1) firstReady = Math.min(firstReady, 120 * i);
      }
      assert.ok(firstReady >= 700 && firstReady <= 1200);
    }
  }
});

test("one stray corner is held without firing, sustained motion is not hidden", () => {
  const tracker = new PaperTracker();
  for (let i = 0; i < 6; i++) tracker.update(frame(), i * 120);
  const spike = frame();
  spike.corners[0][0] += .12;
  const held = tracker.update(spike, 720);
  assert.deepEqual(held.shown, frame().corners);
  assert.ok(held.progress < 1 && held.moving);
  assert.equal(tracker.update(spike, 840).reset, true);
  const pan = new PaperTracker();
  for (let i = 0; i < 15; i++) assert.ok(pan.update(frame(i * .006), i * 120).progress < 1);
});

test("smooth periodic shake allows capture without ignoring a slow pan", () => {
  for (const interval of [120, 200, 300]) {
    const tracker = new PaperTracker(), pan = new PaperTracker();
    let first = Infinity;
    for (let i = 0; i < 24; i++) {
      const now = interval * i;
      const det = frame(Math.sin(now * .0063) / 60);
      for (const p of det.corners) p[1] += Math.cos(now * .0102) * .007;
      if (tracker.update(det, now).progress === 1) first = Math.min(first, now);
      assert.ok(pan.update(frame(.00005 * now), now).progress < 1);
    }
    assert.ok(first >= 700 && first <= 2000, String(first));
  }
});

test("preview holds tiny changes and moves smoothly without delaying crop coordinates", async () => {
  const { advanceOutline, outlineTarget, captureCorners } = await import("../src/paperOutline.ts");
  const initial = frame().corners;
  assert.deepEqual(outlineTarget(initial, frame(.004).corners), initial);
  const moved = frame(.04).corners;
  const target = outlineTarget(initial, moved);
  const step = advanceOutline(initial, target, 16);
  assert.ok(step[0][0] > initial[0][0] && step[0][0] < moved[0][0]);
  assert.deepEqual(advanceOutline(initial, frame(.2).corners, 16), frame(.2).corners);
  const measured = frame(.012).corners;
  measured[0][0] += .08;
  assert.ok(Math.abs(captureCorners(initial, measured)[0][0] - .112) < 1e-6);
});

test("crop follows the photographed perspective even while the overlay is catching up", async () => {
  const { captureCorners } = await import("../src/paperOutline.ts");
  const tracked = frame().corners;
  const measured = [[.12, .085], [.916, .12], [.876, .921], [.08, .887]];
  assert.deepEqual(captureCorners(tracked, measured), measured);
  const bad = frame(.012).corners;
  bad[0] = [.19, .03];
  bad[1][1] += .002;
  const repaired = captureCorners(tracked, bad);
  assert.deepEqual(repaired.slice(1), bad.slice(1));
  assert.ok(Math.abs(repaired[0][0] - .112) < 1e-6);
});

test("discard re-arms a continuous single shot without removing the paper", async () => {
  const { resumeCamera } = await import("../src/paperTracker.ts");
  const retry = resumeCamera(true, "single", "discarded");
  assert.deepEqual(retry, { mode: "single", armed: true });
  const tracker = new PaperTracker();
  for (const now of [0, 240, 480]) assert.ok(tracker.update(frame(), now).progress < 1);
  assert.ok(retry.armed && tracker.update(frame(), 720).progress === 1);
  assert.deepEqual(resumeCamera(true, "single", "saved"), { mode: "single", armed: false });
  for (const result of ["saved", "discarded"]) {
    assert.equal(resumeCamera(false, "single", result), null);
    assert.equal(resumeCamera(true, "multi", result), null);
  }
});
