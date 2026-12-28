import type { Pt } from "./detect";

export type GrayFrame = { width: number; height: number; pixels: Uint8Array };

// サーバー検出時も端末で追跡できるよう、縮小した映像だけを使う。
export function flowFrame(canvas: HTMLCanvasElement, src: HTMLCanvasElement): GrayFrame {
  const k = Math.min(1, 256 / Math.max(src.width, src.height));
  const width = Math.round(src.width * k), height = Math.round(src.height * k);
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(src, 0, 0, width, height);
  const data = ctx.getImageData(0, 0, width, height).data;
  const pixels = new Uint8Array(width * height);
  for (let i = 0; i < pixels.length; i++) {
    pixels[i] = (data[i * 4] + 2 * data[i * 4 + 1] + data[i * 4 + 2]) >> 2;
  }
  return { width, height, pixels };
}

// 四隅近傍のブロックマッチングによる疎なオプティカルフロー。
// 平坦な領域や、方向を一意に決められない直線上の点は使わない。
function match(a: GrayFrame, b: GrayFrame, x: number, y: number): Pt | null {
  const { width: w, height: h } = a;
  const radius = 5, search = 7;
  if (x < radius || x >= w - radius || y < radius || y >= h - radius) return null;
  let low = 255, high = 0;
  for (let j = -radius; j <= radius; j++) {
    for (let i = -radius; i <= radius; i++) {
      const v = a.pixels[(y + j) * w + x + i];
      low = Math.min(low, v);
      high = Math.max(high, v);
    }
  }
  if (high - low < 8) return null;
  let best = Infinity, second = Infinity;
  let move: Pt = [0, 0];
  for (let dy = -search; dy <= search; dy++) {
    if (y + dy < radius || y + dy >= h - radius) continue;
    for (let dx = -search; dx <= search; dx++) {
      if (x + dx < radius || x + dx >= w - radius) continue;
      let error = 0;
      for (let j = -radius; j <= radius && error < second; j++) {
        const start = (y + j) * w + x;
        const shift = dy * w + dx;
        for (let i = start - radius; i <= start + radius; i++) {
          error += Math.abs(a.pixels[i] - b.pixels[i + shift]);
        }
      }
      if (error < best) {
        second = best;
        best = error;
        move = [dx, dy];
      } else second = Math.min(second, error);
    }
  }
  return best < second * .95 && best < 121 * (high - low) * .15 ? move : null;
}

export function trackCorners(prev: GrayFrame, next: GrayFrame, corners: Pt[]): (Pt | null)[] {
  const { width, height } = prev;
  if (width !== next.width || height !== next.height) return [];
  return corners.map(([u, v]) => {
    const x = Math.round(u * width), y = Math.round(v * height);
    const motion = match(prev, next, x, y);
    if (!motion) return null;
    const [dx, dy] = motion;
    const back = match(next, prev, x + dx, y + dy);
    if (!back || Math.hypot(back[0] + dx, back[1] + dy) > 1) return null;
    return [dx / width, dy / height];
  });
}
