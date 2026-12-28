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

// 保存用には、4点に共通する移動量を戻す。1点だけの誤検出には引きずられない。
export function captureCorners(tracked: Pt[], measured: Pt[]): Pt[] {
  const translation = (axis: number) => {
    const offsets = measured.map((p, i) => p[axis] - tracked[i][axis]).sort((a, b) => a - b);
    return (offsets[1] + offsets[2]) / 2;
  };
  const dx = translation(0), dy = translation(1);
  const clamp = (n: number) => Math.min(1, Math.max(0, n));
  return tracked.map(([x, y]) => [clamp(x + dx), clamp(y + dy)]);
}
