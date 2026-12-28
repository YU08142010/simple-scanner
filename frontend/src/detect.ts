// 端末内(OpenCV.js)での用紙検出。backend/app/scan.py の detect_corners と同じ手順。
// 入力は低解像度(長辺800px程度)のフレームを想定する。
/* eslint-disable @typescript-eslint/no-explicit-any */
export type Pt = [number, number];
const INSET = 0.99; // backend/app/scan.py と同じ値
export type Detection = { corners: Pt[] | null; sharpness: number };

let loading: Promise<any> | null = null;

export function loadCv(): Promise<any> {
  loading ??= (async () => {
    const mod: any = await import("@techstark/opencv-js");
    let cv: any = mod.default ?? mod;
    if (cv instanceof Promise) return await cv;
    if (!cv.Mat) await new Promise<void>((r) => (cv.onRuntimeInitialized = () => r()));
    return cv;
  })();
  return loading;
}

function orderPoints(p: Pt[]): Pt[] {
  const s = p.map((q) => q[0] + q[1]);
  const d = p.map((q) => q[1] - q[0]);
  const idx = (a: number[], f: (...n: number[]) => number) => a.indexOf(f(...a));
  return [p[idx(s, Math.min)], p[idx(d, Math.min)], p[idx(s, Math.max)], p[idx(d, Math.max)]];
}

function isFullFrame(q: Pt[], w: number, h: number, m = 0.015) {
  return q.every(([x, y]) => x < m * w || x > (1 - m) * w || y < m * h || y > (1 - m) * h);
}

function refine(cv: any, quad: Pt[], contour: Pt[], w: number, h: number): Pt[] {
  const diag = Math.hypot(w, h);
  const lines: { p: Pt; d: Pt }[] = [];
  for (let i = 0; i < 4; i++) {
    const a = quad[i];
    const b = quad[(i + 1) % 4];
    const ab: Pt = [b[0] - a[0], b[1] - a[1]];
    const len = Math.hypot(ab[0], ab[1]);
    if (len < 1) return quad;
    const u: Pt = [ab[0] / len, ab[1] / len];
    const n: Pt = [-u[1], u[0]];
    const sel: Pt[] = contour.filter(([x, y]) => {
      const rx = x - a[0];
      const ry = y - a[1];
      const t = (rx * u[0] + ry * u[1]) / len;
      return t > 0.1 && t < 0.9 && Math.abs(rx * n[0] + ry * n[1]) < 0.04 * diag;
    });
    if (sel.length < 10) return quad;
    const m = cv.matFromArray(sel.length, 1, cv.CV_32FC2, sel.flat());
    const line = new cv.Mat();
    cv.fitLine(m, line, cv.DIST_HUBER, 0, 0.01, 0.01);
    const [vx, vy, x0, y0] = Array.from(line.data32F as Float32Array);
    m.delete();
    line.delete();
    lines.push({ p: [x0, y0], d: [vx, vy] });
  }
  const out: Pt[] = [];
  for (let i = 0; i < 4; i++) {
    const { p: p1, d: d1 } = lines[(i + 3) % 4];
    const { p: p2, d: d2 } = lines[i];
    const det = -d1[0] * d2[1] + d2[0] * d1[1];
    if (Math.abs(det) < 1e-3) return quad;
    const rx = p2[0] - p1[0];
    const ry = p2[1] - p1[1];
    const t = (-rx * d2[1] + d2[0] * ry) / det;
    out.push([p1[0] + t * d1[0], p1[1] + t * d1[1]]);
  }
  const far = out.some((q, i) => Math.abs(q[0] - quad[i][0]) > 0.1 * diag || Math.abs(q[1] - quad[i][1]) > 0.1 * diag);
  return far ? quad : out;
}

const median = (v: number[]) => v.sort((a, b) => a - b)[Math.floor(v.length / 2)];

// scan.py の _background_mask と同じ間隔で縁を採色する。
function backgroundMask(cv: any, color: any) {
  const w = color.cols, h = color.rows;
  const mask = new cv.Mat(h, w, cv.CV_8UC1);
  const data = color.data;
  const border: number[] = [];
  for (let x = 0; x < w; x += 8) border.push(2 * w + x, (h - 3) * w + x);
  for (let y = 0; y < h; y += 8) border.push(y * w + 2, y * w + w - 3);
  const [r, g, b] = [0, 1, 2].map((c) => median(border.map((i) => data[i * 4 + c])));
  const diff = (i: number) => Math.max(Math.abs(data[i * 4] - r),
    Math.abs(data[i * 4 + 1] - g), Math.abs(data[i * 4 + 2] - b));
  const threshold = Math.max(2, 3 * median(border.map(diff)) + 1);
  const dst = mask.data;
  for (let i = 0; i < w * h; i++) dst[i] = diff(i) >= threshold ? 255 : 0;
  return mask;
}

// scan.py の _paper_score と同じ位置で四辺の内外を比較する。
function paperScore(q: Pt[], color: any): number {
  const w = color.cols, h = color.rows;
  const data = color.data;
  const index = (x: number, y: number) =>
    4 * (Math.min(h - 1, Math.max(0, Math.round(y))) * w + Math.min(w - 1, Math.max(0, Math.round(x))));
  const sides = q.map(([x, y], i) => {
    const [bx, by] = q[(i + 1) % 4];
    const dx = bx - x, dy = by - y;
    return { dx, dy, len: Math.hypot(dx, dy) };
  });
  const lengths = sides.map((s) => s.len);
  if (Math.min(...lengths) < 10) return 0;
  let area = 0, skew = 0, contrast = 0, supported = 0;
  for (let i = 0; i < 4; i++) {
    const [x, y] = q[i];
    const { dx, dy, len } = sides[i];
    const prev = sides[(i + 3) % 4];
    const cos = Math.abs(prev.dx * dx + prev.dy * dy) / (prev.len * len);
    if (cos > .94 || prev.dx * dy <= prev.dy * dx) return 0;
    skew += cos;
    area += x * dy - y * dx;
    const ox = -11 * dy / len, oy = 11 * dx / len;
    const diffs: number[][] = [[], [], []];
    const light = [];
    for (let j = 0; j < 13; j++) {
      const t = .12 + .76 * j / 12;
      const px = x + dx * t, py = y + dy * t;
      const inside = index(px + ox, py + oy), outside = index(px - ox, py - oy);
      for (let c = 0; c < 3; c++) diffs[c].push(data[inside + c] - data[outside + c]);
      light.push((data[inside] + data[inside + 1] + data[inside + 2]) / 3);
    }
    const difference = Math.max(...diffs.map((channel) => Math.abs(median(channel))));
    if (difference >= 2 && median(light) >= 65) supported++;
    contrast += Math.min(1, difference / 35);
  }
  if (supported < 3) return 0;
  return area / (w * h) + contrast / 4 + .4 * Math.min(...lengths) / Math.max(...lengths) - .5 * skew / 4;
}

function quadsFromMask(cv: any, mask: any, minArea: number, maxArea: number): Pt[][] {
  const w = mask.cols;
  const h = mask.rows;
  const contours = new cv.MatVector();
  const hier = new cv.Mat();
  cv.findContours(mask, contours, hier, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
  const items: { c: any; area: number }[] = [];
  for (let i = 0; i < contours.size(); i++) {
    const c = contours.get(i);
    items.push({ c, area: cv.contourArea(c) });
  }
  items.sort((a, b) => b.area - a.area);
  const result: Pt[][] = [];
  for (const { c, area } of items.slice(0, 5)) {
    if (area < minArea) break;
    if (area > maxArea) continue;
    const hull = new cv.Mat();
    cv.convexHull(c, hull);
    const peri = cv.arcLength(hull, true);
    for (const eps of [0.02, 0.03, 0.05, 0.08]) {
      const approx = new cv.Mat();
      cv.approxPolyDP(hull, approx, eps * peri, true);
      const n = approx.rows;
      const pts: Pt[] = [];
      for (let i = 0; i < n; i++) pts.push([approx.data32S[i * 2], approx.data32S[i * 2 + 1]]);
      approx.delete();
      if (n === 4) {
        if (!isFullFrame(pts, w, h)) {
          const data = c.data32S as Int32Array;
          const contour: Pt[] = [];
          for (let i = 0; i < data.length; i += 2) contour.push([data[i], data[i + 1]]);
          result.push(orderPoints(refine(cv, pts, contour, w, h)));
        }
        break;
      }
    }
    hull.delete();
  }
  items.forEach(({ c }) => c.delete());
  contours.delete();
  hier.delete();
  return result;
}

export function detectWithCv(cv: any, canvas: HTMLCanvasElement): Detection {
  const src = cv.imread(canvas);
  const raw = new cv.Mat();
  const gray = new cv.Mat();
  const edges = new cv.Mat();
  const otsu = new cv.Mat();
  const kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(5, 5));
  const anchor = new cv.Point(-1, -1);
  const extra: any[] = [src, raw, gray, edges, otsu, kernel];
  try {
    cv.cvtColor(src, raw, cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(raw, gray, new cv.Size(7, 7), 0);
    const w = gray.cols;
    const h = gray.rows;
    if (Math.min(w, h) < 20) return { corners: null, sharpness: 0 };
    const total = w * h;
    const color = new cv.Mat();
    extra.push(color);
    cv.GaussianBlur(src, color, new cv.Size(5, 5), 0);

    const mean = new cv.Mat(), std = new cv.Mat();
    extra.push(mean, std);
    cv.meanStdDev(gray, mean, std);
    const high = Math.min(120, Math.max(18, 2 * std.data64F[0]));
    const edgeMask = (threshold: number) => {
      cv.Canny(gray, edges, threshold / 3, threshold);
      cv.dilate(edges, edges, kernel, anchor, 2);
      cv.morphologyEx(edges, edges, cv.MORPH_CLOSE, kernel, anchor, 3);
      const filled = edges.clone();
      extra.push(filled);
      const cs = new cv.MatVector();
      const hr = new cv.Mat();
      cv.findContours(edges, cs, hr, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
      cv.drawContours(filled, cs, -1, new cv.Scalar(255), cv.FILLED);
      cs.delete();
      hr.delete();
      return filled;
    };

    cv.threshold(gray, otsu, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
    cv.morphologyEx(otsu, otsu, cv.MORPH_OPEN, kernel, anchor, 2);

    let quad: Pt[] | null = null;
    let best = 0;
    const consider = (m: any) => {
      for (const candidate of quadsFromMask(cv, m, 0.05 * total, 0.985 * total)) {
        const score = paperScore(candidate, color);
        if (score > best) {
          best = score;
          quad = candidate;
        }
      }
    };
    consider(edgeMask(high));
    consider(otsu);
    const foreground = backgroundMask(cv, color);
    const bridge = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(21, 21));
    extra.push(foreground, bridge);
    cv.morphologyEx(foreground, foreground, cv.MORPH_OPEN, kernel);
    cv.morphologyEx(foreground, foreground, cv.MORPH_CLOSE, bridge);
    consider(foreground);
    if (!quad && high > 18) consider(edgeMask(18));
    let corners: Pt[] | null = null;
    if (quad) {
      const q = (quad as Pt[]).map(([x, y]) => [x / w, y / h] as Pt);
      const cx = q.reduce((a, p) => a + p[0], 0) / 4;
      const cy = q.reduce((a, p) => a + p[1], 0) / 4;
      const clamp = (v: number) => Math.min(1, Math.max(0, v));
      corners = q.map(([x, y]) => [clamp(cx + (x - cx) * INSET), clamp(cy + (y - cy) * INSET)] as Pt);
    }
    return { corners, sharpness: sharpnessOf(cv, raw, corners) };
  } finally {
    extra.forEach((m) => m.delete());
  }
}

function sharpnessOf(cv: any, rawGray: any, corners: Pt[] | null): number {
  const w = rawGray.cols;
  const h = rawGray.rows;
  let roi = rawGray;
  let owned = false;
  if (corners) {
    const xs = corners.map((c) => c[0] * w);
    const ys = corners.map((c) => c[1] * h);
    const x0 = Math.max(0, Math.floor(Math.min(...xs)));
    const y0 = Math.max(0, Math.floor(Math.min(...ys)));
    const x1 = Math.min(w, Math.floor(Math.max(...xs)));
    const y1 = Math.min(h, Math.floor(Math.max(...ys)));
    if (x1 - x0 > 16 && y1 - y0 > 16) {
      roi = rawGray.roi(new cv.Rect(x0, y0, x1 - x0, y1 - y0));
      owned = true;
    }
  }
  const lap = new cv.Mat();
  const mean = new cv.Mat();
  const std = new cv.Mat();
  try {
    cv.Laplacian(roi, lap, cv.CV_64F);
    cv.meanStdDev(lap, mean, std);
    const s = std.data64F[0];
    return s * s;
  } finally {
    lap.delete();
    mean.delete();
    std.delete();
    if (owned) roi.delete();
  }
}
