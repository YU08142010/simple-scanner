import type { Detection, Pt } from "./detect";

const STABLE_MS = 700;
const HOLD_MS = 500;
const MOVE_TOL = .022;
const FOCUS_RATIO = .85;

export const maxDelta = (a: Pt[], b: Pt[]) =>
  Math.max(...a.map((p, i) => Math.max(Math.abs(p[0] - b[i][0]), Math.abs(p[1] - b[i][1]))));

export class PaperTracker {
  private anchor: Pt[] | null = null;
  private shown: Pt[] | null = null;
  private lastSeen = 0;
  private since = 0;
  private focus: number[] = [];
  private sharpFrames = 0;

  update({ corners, sharpness }: Detection, now: number) {
    if (!corners) {
      const expired = now - this.lastSeen > HOLD_MS;
      if (expired) this.shown = this.anchor = null;
      return { shown: this.shown, reset: expired, blurry: false, progress: 0 };
    }
    const reset = !this.anchor || !this.shown || now - this.lastSeen > 2 * HOLD_MS ||
      maxDelta(corners, this.anchor) > MOVE_TOL;
    if (reset) {
      this.anchor = corners;
      this.since = now;
      this.focus = [];
      this.sharpFrames = 0;
    }
    this.lastSeen = now;
    const prev = this.shown;
    this.shown = !prev || reset ? corners : corners.map(([x, y], i): Pt => [
      .6 * prev[i][0] + .4 * x, .6 * prev[i][1] + .4 * y,
    ]);

    // 単発の異常なピークで、その後の全フレームがピンぼけ扱いになるのを防ぐ。
    this.focus = [...this.focus.slice(-5), sharpness];
    const ranked = [...this.focus].sort((a, b) => b - a);
    const reference = ranked.length >= 3 ? ranked[1] : ranked[0];
    const blurry = sharpness <= 0 || sharpness < FOCUS_RATIO * reference;
    if (!blurry) this.sharpFrames++;
    const ready = !blurry && this.sharpFrames >= 3;
    return { shown: this.shown, reset, blurry, progress: Math.min(ready ? 1 : .95, (now - this.since) / STABLE_MS) };
  }
}
