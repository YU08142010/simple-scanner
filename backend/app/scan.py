"""書類画像の自動クロップ(用紙の四隅検出と透視変換)と色味補正。

角の座標は画像サイズに対する割合(0〜1)で、左上・右上・右下・左下の順。
"""
import cv2
import numpy as np
from PIL import Image, ImageOps

FULL = [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]]
MAX_SIDE = 3500
INSET = 0.99  # 検出した四隅を中心へ寄せる割合


def load_bgr(path: str) -> np.ndarray:
    with Image.open(path) as im:
        im = ImageOps.exif_transpose(im).convert("RGB")
        return cv2.cvtColor(np.array(im), cv2.COLOR_RGB2BGR)


def order_points(pts: np.ndarray) -> np.ndarray:
    pts = np.asarray(pts, dtype=np.float32).reshape(4, 2)
    s = pts.sum(axis=1)
    d = np.diff(pts, axis=1).ravel()
    return np.array([pts[np.argmin(s)], pts[np.argmin(d)], pts[np.argmax(s)], pts[np.argmax(d)]], dtype=np.float32)


def _is_full_frame(q: np.ndarray, w: int, h: int, margin: float = 0.015) -> bool:
    """四隅がすべて画像の端にある(=画像全体を囲んでいる)か。"""
    near = (q[:, 0] < margin * w) | (q[:, 0] > (1 - margin) * w) | (q[:, 1] < margin * h) | (q[:, 1] > (1 - margin) * h)
    return bool(near.all())


def _paper_score(q: np.ndarray, color: np.ndarray) -> float:
    """紙の四辺で内外の明るさを比較。印刷の枠線は両側が同じ明るさになる。"""
    h, w = color.shape[:2]
    sides = np.roll(q, -1, axis=0) - q
    lengths = np.linalg.norm(sides, axis=1)
    if lengths.min() < 10 or not cv2.isContourConvex(q):
        return 0
    unit = sides / lengths[:, None]
    skew = np.abs((unit * np.roll(unit, 1, axis=0)).sum(axis=1))
    if skew.max() > 0.94:
        return 0
    samples = q[:, None] + sides[:, None] * np.linspace(.12, .88, 13)[None, :, None]
    offsets = np.stack([-unit[:, 1], unit[:, 0]], axis=1)[:, None] * 11

    def values(points):
        x, y = np.rint(points).astype(int).T
        return color[y.clip(0, h - 1), x.clip(0, w - 1)].astype(float)

    inside, outside = values(samples + offsets), values(samples - offsets)
    # チャンネルごとの中央値で、同じ明るさの異なる色や背景より暗い紙も拾う。
    contrast = np.abs(np.median(inside - outside, axis=0)).max(axis=1)
    light = np.median(inside.mean(axis=2), axis=0)
    if ((contrast >= 2) & (light >= 65)).sum() < 3:
        return 0
    return float(2 * cv2.contourArea(q) / (w * h) + np.clip(contrast / 35, 0, 1).mean()
                 + .4 * lengths.min() / lengths.max() - .5 * skew.mean())


def _quads_from_mask(mask: np.ndarray, min_area: float, max_area: float):
    h, w = mask.shape[:2]
    contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    for c in sorted(contours, key=cv2.contourArea, reverse=True)[:5]:
        area = cv2.contourArea(c)
        if area < min_area:
            break
        if area > max_area:
            continue
        hull = cv2.convexHull(c)
        peri = cv2.arcLength(hull, True)
        for eps in (0.02, 0.03, 0.05, 0.08):
            approx = cv2.approxPolyDP(hull, eps * peri, True)
            if len(approx) == 4:
                quad = approx.reshape(4, 2)
                if not _is_full_frame(quad, w, h):
                    yield order_points(_refine(quad, c, w, h))
                break


def _refine(quad: np.ndarray, contour: np.ndarray, w: int, h: int) -> np.ndarray:
    """各辺の近くの輪郭点に直線を当てはめ、その交点を角にする(近似で生じた角のずれを直す)。"""
    pts = contour.reshape(-1, 2).astype(np.float32)
    diag = float(np.hypot(w, h))
    quad = quad.astype(np.float32)
    lines = []
    for i in range(4):
        a, b = quad[i], quad[(i + 1) % 4]
        ab = b - a
        length = float(np.linalg.norm(ab))
        if length < 1:
            return quad
        u = ab / length
        n = np.array([-u[1], u[0]], dtype=np.float32)
        rel = pts - a
        t = (rel * u).sum(axis=1) / length
        near = np.abs((rel * n).sum(axis=1)) < 0.04 * diag
        sel = pts[(t > 0.1) & (t < 0.9) & near]
        if len(sel) < 10:
            return quad
        vx, vy, x0, y0 = cv2.fitLine(sel, cv2.DIST_HUBER, 0, 0.01, 0.01).ravel()
        lines.append((np.array([x0, y0], dtype=np.float32), np.array([vx, vy], dtype=np.float32)))
    out = []
    for i in range(4):
        p1, d1 = lines[i - 1]
        p2, d2 = lines[i]
        m = np.array([d1, -d2], dtype=np.float32).T
        if abs(np.linalg.det(m)) < 1e-3:
            return quad
        out.append(p1 + np.linalg.solve(m, p2 - p1)[0] * d1)
    out = np.array(out, dtype=np.float32)
    return out if np.abs(out - quad).max() < 0.1 * diag else quad


def _background_mask(color: np.ndarray) -> np.ndarray:
    """画面の縁の代表色とばらつきから、紙の候補を抽出する。"""
    border = np.concatenate([color[2, ::8], color[-3, ::8], color[::8, 2], color[::8, -3]])
    background = np.partition(border, len(border) // 2, axis=0)[len(border) // 2]
    spread = np.abs(border.astype(int) - background).max(axis=1)
    threshold = max(2, 3 * int(np.partition(spread, len(spread) // 2)[len(spread) // 2]) + 1)
    diff = cv2.absdiff(color, tuple(map(float, background)))
    b, g, r = cv2.split(diff)
    return cv2.compare(cv2.max(cv2.max(b, g), r), threshold, cv2.CMP_GE)


def detect_corners(img: np.ndarray) -> list[list[float]] | None:
    """用紙の四隅を検出する。見つからなければ None。"""
    h, w = img.shape[:2]
    scale = 800 / max(h, w) if max(h, w) > 800 else 1.0
    small = cv2.resize(img, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA) if scale != 1.0 else img
    sh, sw = small.shape[:2]
    if min(sh, sw) < 20:
        return None
    total = float(sh * sw)
    color = cv2.GaussianBlur(small, (5, 5), 0)
    gray = cv2.GaussianBlur(cv2.cvtColor(small, cv2.COLOR_BGR2GRAY), (7, 7), 0)
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (5, 5))

    # 1. 輪郭(エッジ)で囲まれた領域。白い余白や印刷の濃淡に左右されにくい
    high = min(120, max(18, 2 * gray.std()))

    def edge_mask(threshold):
        edges = cv2.Canny(gray, threshold / 3, threshold)
        edges = cv2.morphologyEx(cv2.dilate(edges, kernel, iterations=2), cv2.MORPH_CLOSE, kernel, iterations=3)
        filled = edges.copy()
        cnts, _ = cv2.findContours(edges, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        cv2.drawContours(filled, cnts, -1, 255, thickness=cv2.FILLED)
        return filled

    # 2. 明るい領域(暗い机の上の明るい紙)
    _, otsu = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)

    def candidates(mask):
        return _quads_from_mask(mask, 0.05 * total, 0.985 * total)

    def pick(quads):
        scored = ((_paper_score(q, color), q) for q in quads)
        score, quad = max(scored, key=lambda item: item[0], default=(0, None))
        return quad if score > 0 else None

    bright = cv2.morphologyEx(otsu, cv2.MORPH_OPEN, kernel, iterations=2)
    # 色差マスクの小さな穴や途切れをつなぎ、残った欠けは凸包と辺の直線で補う。
    foreground = cv2.morphologyEx(_background_mask(color), cv2.MORPH_OPEN, kernel)
    bridge = cv2.getStructuringElement(cv2.MORPH_RECT, (21, 21))
    repaired = cv2.morphologyEx(foreground, cv2.MORPH_CLOSE, bridge)
    best = pick([*candidates(edge_mask(high)), *candidates(bright), *candidates(repaired)])
    # 濃い印刷で全体の分散が大きくても、薄い紙の境界を拾う。
    if best is None and high > 18:
        best = pick(candidates(edge_mask(18)))
    if best is None:
        return None
    q = best / np.array([sw, sh], dtype=np.float32)
    q = q.mean(axis=0) + (q - q.mean(axis=0)) * INSET
    return np.clip(q, 0, 1).round(4).tolist()


def refine_capture(img: np.ndarray, corners: list[list[float]]) -> list[list[float]]:
    """撮影画像の各辺の近傍で、紙と背景を分ける持続的な色の変化を探す。"""
    h, w = img.shape[:2]
    size = np.array([w, h], np.float32)
    quad = np.array(corners, np.float32) * size
    radius = max(5, round(min(w, h) * .025))
    reach = max(4, min(radius // 3, 16))
    distances = np.arange(-radius - reach, radius + reach + 1, dtype=np.float32)
    weights = 1 - .6 * np.abs(distances[reach:-reach]) / radius
    points = []
    for a, b in zip(quad, np.roll(quad, -1, axis=0)):
        dx, dy = b - a
        length = np.hypot(dx, dy)
        if length < 20:
            return corners
        normal = np.array([-dy, dx]) / length
        line = np.linspace(a, b, 100, dtype=np.float32)[12:-12]
        coords = line[:, None] + normal * distances[:, None]
        strip = cv2.remap(img, coords, None, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
        # 細い罫線は少し離れると両側が同じ色に戻る。近距離と遠距離の両方で
        # 色の差が続く境界を選び、強い印刷よりも検出済みの辺に近い位置を優先する。
        strip = strip.astype(np.float32)
        near = strip[:, reach + 2:2 - reach] - strip[:, reach - 2:-reach - 2]
        far = strip[:, 2 * reach:] - strip[:, :-2 * reach]
        strength = np.where(near * far > 0, np.minimum(np.abs(near), np.abs(far)), 0).max(axis=2)
        indices = np.argmax(np.sqrt(strength) * weights, axis=1)
        rows = np.arange(len(line))
        valid = strength[rows, indices] >= 5
        if valid.sum() < len(line) * .6:
            return corners
        points.append(coords[rows, indices + reach][valid])
    fitted = _refine(quad, np.concatenate(points), w, h)
    if not cv2.isContourConvex(fitted) or np.max(np.abs(fitted - quad)) > 1.5 * radius:
        return corners
    return np.clip(fitted / size, 0, 1).round(5).tolist()


def warp(img: np.ndarray, corners: list[list[float]]) -> np.ndarray:
    h, w = img.shape[:2]
    src = order_points(np.array(corners, dtype=np.float32) * np.array([w, h], dtype=np.float32))
    tl, tr, br, bl = src
    out_w = max(np.linalg.norm(tr - tl), np.linalg.norm(br - bl))
    out_h = max(np.linalg.norm(bl - tl), np.linalg.norm(br - tr))
    k = min(1.0, MAX_SIDE / max(out_w, out_h, 1))
    out_w, out_h = max(2, int(round(out_w * k))), max(2, int(round(out_h * k)))
    dst = np.array([[0, 0], [out_w - 1, 0], [out_w - 1, out_h - 1], [0, out_h - 1]], dtype=np.float32)
    m = cv2.getPerspectiveTransform(src, dst)
    return cv2.warpPerspective(img, m, (out_w, out_h), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)


def enhance(img: np.ndarray, saturation: float = 0.0, contrast: float = 0.0) -> np.ndarray:
    """影・ムラ・色かぶりを除いて紙を白に近づける。色相は変えず、自然に見えることを優先する。
    saturation: 彩度を上げる強さ(0〜1)。contrast: 文字や線を濃くする強さ(0〜1)。"""
    h, w = img.shape[:2]
    f = 0.25 if max(h, w) > 800 else 1.0
    small = cv2.resize(img, None, fx=f, fy=f, interpolation=cv2.INTER_AREA) if f != 1.0 else img
    img_f = img.astype(np.float32)

    # 1. 影・ムラ: 紙の明るさだけから照明のムラを推定し、全チャンネルに同じ倍率をかける(色相を変えない)
    #    文字・写真・濃い色の面は紙とみなさず、まわりの紙の明るさから補う(面のまわりが光るのを防ぐ)
    lum = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY).astype(np.float32)
    ref = float(np.percentile(lum, 90))
    wgt = (lum >= 0.5 * ref).astype(np.float32)
    sigma = max(2.0, min(lum.shape[:2]) / 8)

    def smooth(sg: float) -> tuple[np.ndarray, np.ndarray]:
        return cv2.GaussianBlur(lum * wgt, (0, 0), sg), cv2.GaussianBlur(wgt, (0, 0), sg)

    num, den = smooth(sigma)
    num2, den2 = smooth(sigma * 3)
    bg = np.where(den > 0.05, num / np.maximum(den, 1e-6), np.where(den2 > 0.01, num2 / np.maximum(den2, 1e-6), ref))
    gain = np.clip(ref / np.maximum(bg, 1.0), 1.0, 1.8)  # 暗い所を持ち上げすぎない
    gain = cv2.resize(gain, (w, h), interpolation=cv2.INTER_LINEAR)[..., None]
    out = img_f * gain

    # 2. 色かぶり: 明るい部分(紙)の色が無彩色に近づくよう、チャンネルごとの倍率を求める(補正は9割まで)
    gray = out.mean(axis=2)
    paper = gray >= np.percentile(gray, 60)
    mean = np.median(out[paper], axis=0) if paper.any() else np.median(out.reshape(-1, 3), axis=0)
    wb = (mean.max() / np.maximum(mean, 1.0)) ** 0.9
    out = out * wb
    out = out * (250.0 / max(float(np.median(out.mean(axis=2)[paper])), 1.0))  # 紙をほぼ白にする
    out = np.clip(out, 0, 255).astype(np.uint8)

    contrast = min(max(contrast, 0.0), 1.0)
    saturation = min(max(saturation, 0.0), 1.0)
    if contrast > 0:  # 白(255)は保ったまま暗い部分を少し締める
        gamma = 1.0 + contrast * 0.8
        lut = (255.0 * (np.arange(256) / 255.0) ** gamma).astype(np.uint8)
        out = cv2.LUT(out, lut)
    if saturation > 0:
        hsv = cv2.cvtColor(out, cv2.COLOR_BGR2HSV).astype(np.float32)
        hsv[..., 1] = np.clip(hsv[..., 1] * (1.0 + saturation * 0.8), 0, 255)
        out = cv2.cvtColor(hsv.astype(np.uint8), cv2.COLOR_HSV2BGR)
    return out


def sharpness(img: np.ndarray, corners: list[list[float]] | None = None) -> float:
    """ピントの合い具合(ラプラシアンの分散)。用紙の範囲があればその内側で測る。"""
    h, w = img.shape[:2]
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    if corners:
        p = np.array(corners, dtype=np.float32) * [w, h]
        x0, y0 = np.maximum(p.min(axis=0), 0).astype(int)
        x1, y1 = np.minimum(p.max(axis=0), [w, h]).astype(int)
        if x1 - x0 > 16 and y1 - y0 > 16:
            gray = gray[y0:y1, x0:x1]
    return float(cv2.Laplacian(gray, cv2.CV_64F).var())


def process(
    path: str,
    corners: list[list[float]] | None,
    saturation: float = 0.0,
    contrast: float = 0.0,
    refine_camera: bool = False,
) -> tuple[list[list[float]], np.ndarray]:
    """corners が None なら自動検出(失敗時は画像全体)。(使った角, 補正済み画像) を返す。"""
    img = load_bgr(path)
    used = corners or detect_corners(img) or [list(p) for p in FULL]
    if refine_camera and corners:
        used = refine_capture(img, corners)
    return used, enhance(warp(img, used), saturation, contrast)
