import type { Detection, Pt } from "./detect";
import { type GrayFrame, trackCorners } from "./opticalFlow.ts";

const STABLE_MS = 700;
const HOLD_MS = 500;
const FOCUS_RATIO = .85;

export const maxDelta = (a: Pt[], b: Pt[]) =>
  Math.max(...a.map((p, i) => Math.max(Math.abs(p[0] - b[i][0]), Math.abs(p[1] - b[i][1]))));

export const nextTick = (elapsed: number) => Math.max(16, 120 - elapsed);

const midpoint = (a: Pt[], b: Pt[]) =>
  a.map(([x, y], i): Pt => [(x + b[i][0]) / 2, (y + b[i][1]) / 2]);

// 連続する2組の中心がほぼ同じときだけ、往復する小さな揺れを平均化する。
function steadyCenter(samples: Pt[][]) {
  if (samples.length < 4) return null;
  const first = midpoint(samples[0], samples[1]);
  const last = midpoint(samples[2], samples[3]);
  if (maxDelta(first, last) > .008) return null;
  const center = midpoint(first, last);
  return samples.every((q) => maxDelta(q, center) <= .023) ? center : null;
}

// 短い往復の片道だけを見て移動と誤認しないよう、時間と経路の直線性を併用する。
class MotionHistory {
  private path: { t: number; x: number; y: number }[] = [];

  sliding(q: Pt[], now: number) {
    const pos = {
      t: now,
      x: q.reduce((sum, p) => sum + p[0], 0) / 4,
      y: q.reduce((sum, p) => sum + p[1], 0) / 4,
    };
    this.path.push(pos);
    while (this.path.length > 2 && this.path[1].t <= now - 550) this.path.shift();
    const start = this.path[0];
    if (now - start.t < 500) return false;
    const distance = Math.hypot(pos.x - start.x, pos.y - start.y);
    if (distance < .018) return false;
    let travel = 0;
    for (let i = 1; i < this.path.length; i++) {
      const a = this.path[i - 1], b = this.path[i];
      travel += Math.hypot(b.x - a.x, b.y - a.y);
    }
    return distance >= .88 * travel;
  }
}

export class PaperTracker {
  private motion = new MotionHistory();
  private recent: Pt[][] = [];
  private rejected = false;
  private anchor: Pt[] | null = null;
  private shown: Pt[] | null = null;
  private previous?: GrayFrame;
  private variance = [1, 1, 1, 1];
  private lastSeen = 0;
  private lastUpdate = 0;
  private stable = 0;
  private focus: number[] = [];
  private sharpFrames = 0;
  private missed = false;

  update({ corners, sharpness }: Detection, now: number, frame?: GrayFrame) {
    const dt = Math.min(350, Math.max(0, now - this.lastUpdate));
    this.lastUpdate = now;
    const prev = this.shown;
    const previous = this.previous;
    this.previous = frame;
    if (!corners) {
      this.recent = [];
      this.rejected = false;
      const expired = now - this.lastSeen > HOLD_MS;
      this.missed = true;
      if (expired) {
        this.shown = this.anchor = null;
        this.stable = 0;
        this.motion = new MotionHistory();
      } else if (prev && previous && frame) {
        // 検出できたフレームにはフローを重ねず、一時的な見失いだけ補う。
        const flow = trackCorners(previous, frame, prev);
        if (flow.filter(Boolean).length >= 3) {
          this.shown = prev.map(([x, y], i): Pt => {
            const [dx, dy] = flow[i] ?? [0, 0];
            return [x + dx, y + dy];
          });
        }
      }
      // 推定だけのフレームでは撮影しない。
      return { shown: this.shown, reset: expired, blurry: false, progress: Math.min(.95, this.stable / STABLE_MS), moving: false };
    }
    const gap = now - this.lastSeen;
    // ほかの3点が静止し、1点だけが急に飛んだら次の検出まで確定を待つ。
    if (prev && gap <= HOLD_MS && !this.rejected) {
      const distances = corners.map(([x, y], i) =>
        Math.max(Math.abs(x - prev[i][0]), Math.abs(y - prev[i][1]))).sort((a, b) => a - b);
      if (distances[2] < .012 && distances[3] > .05) {
        this.rejected = true;
        return { shown: prev, reset: false, blurry: false, moving: true, progress: Math.min(.95, this.stable / STABLE_MS) };
      }
    }
    this.rejected = false;
    if (gap > HOLD_MS || !prev || maxDelta(prev, corners) > .075) this.recent = [];
    this.recent = [...this.recent.slice(-3), corners];
    const center = steadyCenter(this.recent);
    const measured = corners;
    if (center) corners = center;
    // フレーム間の差だけではゆっくり移動中の紙を静止と誤認する。
    const delta = prev ? maxDelta(prev, corners) : 0;
    const drift = this.anchor ? maxDelta(this.anchor, corners) : 0;
    const reset = !prev || gap > (this.missed ? HOLD_MS : 1000) || delta > .075 || drift > .075;
    if (reset || gap > HOLD_MS) this.motion = new MotionHistory();
    const sliding = this.motion.sliding(measured, now);
    const moving = !reset && (sliding || delta > .032 || drift > .04);
    if (reset || moving) this.anchor = corners;
    if (reset) {
      this.stable = 0;
      this.focus = [];
      this.sharpFrames = 0;
      this.variance.fill(.5);
      this.shown = corners;
    } else {
      // 角ごとのカルマンフィルターで直前の位置を検出座標で補正する。
      // x,y の誤差分散は同じとし、大きな動きには速く追従させる。
      this.shown = center ?? corners.map(([x, y], i): Pt => {
        const [px, py] = prev[i];
        const p = this.variance[i] + (moving ? 2 : .12);
        const gain = p / (p + 1);
        this.variance[i] = (1 - gain) * p;
        return [px + gain * (x - px), py + gain * (y - py)];
      });
    }
    this.lastSeen = now;
    this.focus = [...this.focus.slice(-5), sharpness];
    const ranked = [...this.focus].sort((a, b) => b - a);
    const reference = ranked.length >= 3 ? ranked[1] : ranked[0];
    const blurry = sharpness <= 0 || sharpness < FOCUS_RATIO * reference;
    if (moving) {
      this.stable = Math.max(0, this.stable - dt * .7);
      this.sharpFrames = 0;
    } else if (!blurry) {
      this.sharpFrames++;
      if (!reset && !this.missed) this.stable += dt * (delta <= .018 ? 1 : .45);
    }
    this.missed = false;
    const ready = !moving && !blurry && this.sharpFrames >= 3 && delta <= .018;
    this.stable = Math.min(this.stable, STABLE_MS);
    return { shown: this.shown, reset, blurry, moving, progress: Math.min(ready ? 1 : .95, this.stable / STABLE_MS) };
  }
}

const differs = (a: Float32Array, b: Float32Array) => {
  let correlation = 0;
  for (let i = 0; i < a.length; i++) correlation += a[i] * b[i];
  return 1 - correlation / a.length > .15;
};

// 四隅が動かなくても、ページをめくり始めた時と中身が再び変わった時に待ち直す。
export class PageTurn {
  private saved: Float32Array | null;
  private candidate: Float32Array | null = null;

  constructor(saved: Float32Array | null = null) {
    this.saved = saved;
  }

  update(sig: Float32Array | null) {
    const turned = !!(this.saved && sig && differs(this.saved, sig));
    const changed = turned ? !this.candidate || differs(this.candidate, sig!) : !!this.candidate;
    if (changed) this.candidate = turned ? sig : null;
    return { turned, changed };
  }
}

// 保存できなかったときは、進行中のJPEG変換も無効にしてから再撮影する。
export function retryCapture(state: {
  tracker: PaperTracker; gen: number; cands: unknown[]; armed: boolean; retryAfter: number;
}, now: number) {
  state.tracker = new PaperTracker();
  state.gen++;
  state.cands = [];
  state.armed = true;
  state.retryAfter = now + 1500;
}

// 破棄した紙はその場で撮り直せる。保存済みの紙だけ連続撮影を抑止する。
export function resumeCamera(continuous: boolean, mode: "single" | "multi", result: "saved" | "discarded") {
  if (!continuous || mode !== "single") return null;
  return { mode: "single" as const, armed: result === "discarded" };
}
