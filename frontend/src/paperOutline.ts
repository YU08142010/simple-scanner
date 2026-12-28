import type { Pt } from "./detect";

// 表示だけに使う。微動では位置を固定し、明確な移動は次の検出を待たずに追う。
export function outlineTarget(previous: Pt[], measured: Pt[]): Pt[] {
  return measured.map(([x, y], i) => {
    const [px, py] = previous[i];
    const d = Math.hypot(x - px, y - py);
    if (d <= .006) return previous[i];
    const gain = Math.min(1, .25 + (d - .006) * 30);
    return [px + gain * (x - px), py + gain * (y - py)];
  });
}

export function advanceOutline(from: Pt[], to: Pt[], elapsed: number): Pt[] {
  const distance = Math.max(...to.map(([x, y], i) => Math.hypot(x - from[i][0], y - from[i][1])));
  if (distance < .0004 || distance > .12) return to;
  const gain = 1 - Math.exp(-elapsed / (distance > .025 ? 32 : 65));
  return from.map(([x, y], i) => [x + gain * (to[i][0] - x), y + gain * (to[i][1] - y)]);
}

// 保存は撮影フレームの四隅を優先する。1点だけが他の3点から大きく外れたときだけ補う。
export function captureCorners(tracked: Pt[], measured: Pt[]): Pt[] {
  const translation = (axis: number) => {
    const offsets = measured.map((p, i) => p[axis] - tracked[i][axis]).sort((a, b) => a - b);
    return (offsets[1] + offsets[2]) / 2;
  };
  const dx = translation(0), dy = translation(1);
  const clamp = (n: number) => Math.min(1, Math.max(0, n));
  const errors = measured.map(([x, y], i) =>
    Math.hypot(x - tracked[i][0] - dx, y - tracked[i][1] - dy));
  const sorted = [...errors].sort((a, b) => a - b);
  if (sorted[3] <= Math.max(.025, 3 * sorted[2])) return measured;
  return measured.map((point, i) => errors[i] === sorted[3]
    ? [clamp(tracked[i][0] + dx), clamp(tracked[i][1] + dy)]
    : point);
}
