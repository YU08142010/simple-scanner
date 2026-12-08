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


def _quad_from_mask(mask: np.ndarray, min_area: float, max_area: float) -> np.ndarray | None:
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
                    return _refine(quad, c, w, h)
                break
    return None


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


def detect_corners(img: np.ndarray) -> list[list[float]] | None:
    """用紙の四隅を検出する。見つからなければ None。"""
    h, w = img.shape[:2]
    scale = 800 / max(h, w) if max(h, w) > 800 else 1.0
    small = cv2.resize(img, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA) if scale != 1.0 else img
    sh, sw = small.shape[:2]
    total = float(sh * sw)
    gray = cv2.GaussianBlur(cv2.cvtColor(small, cv2.COLOR_BGR2GRAY), (7, 7), 0)
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (5, 5))

    # 1. 輪郭(エッジ)で囲まれた領域。白い余白や印刷の濃淡に左右されにくい
    edges = cv2.Canny(gray, 40, 120)
    edges = cv2.morphologyEx(cv2.dilate(edges, kernel, iterations=2), cv2.MORPH_CLOSE, kernel, iterations=3)
    filled = edges.copy()
    cnts, _ = cv2.findContours(edges, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    cv2.drawContours(filled, cnts, -1, 255, thickness=cv2.FILLED)
    # 2. 明るい領域(暗い机の上の明るい紙)
    _, otsu = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    masks = [filled, cv2.morphologyEx(otsu, cv2.MORPH_OPEN, kernel, iterations=2)]

    for m in masks:
        quad = _quad_from_mask(m, 0.05 * total, 0.985 * total)
        if quad is not None:
            q = order_points(quad) / np.array([sw, sh], dtype=np.float32)
            q = q.mean(axis=0) + (q - q.mean(axis=0)) * INSET  # 輪郭を膨らませた分、机が縁に写らないよう内側へ寄せる
            return np.clip(q, 0, 1).round(4).tolist()
    return None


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
    """影・ムラ・色かぶりを除いて背景を白に揃える(カラーは維持)。
    saturation: 彩度を上げる強さ(0〜1)。contrast: 文字や線を濃くする強さ(0〜1)。"""
    h, w = img.shape[:2]
    f = 0.25 if max(h, w) > 800 else 1.0
    small = cv2.resize(img, None, fx=f, fy=f, interpolation=cv2.INTER_AREA) if f != 1.0 else img
    k = max(3, (min(small.shape[:2]) // 10) | 1)
    se = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))
    bg = cv2.morphologyEx(small, cv2.MORPH_CLOSE, se)  # 暗い文字や線を消して背景だけにする
    bg = cv2.GaussianBlur(bg, (0, 0), k / 2)
    bg = cv2.resize(bg, (w, h), interpolation=cv2.INTER_LINEAR).astype(np.float32)
    out = np.clip(img.astype(np.float32) / np.maximum(bg, 1.0) * 255.0, 0, 255)
    gray = out.mean(axis=2)
    lo = float(np.percentile(gray, 1))
    out = np.clip((out - lo) * 255.0 / max(255.0 - lo, 1.0), 0, 255).astype(np.uint8)
    contrast = min(max(contrast, 0.0), 1.0)
    saturation = min(max(saturation, 0.0), 1.0)
    if contrast > 0:  # 白(255)は保ったまま暗い部分を締める
        gamma = 1.0 + contrast * 1.2
        lut = (255.0 * (np.arange(256) / 255.0) ** gamma).astype(np.uint8)
        out = cv2.LUT(out, lut)
    if saturation > 0:
        hsv = cv2.cvtColor(out, cv2.COLOR_BGR2HSV).astype(np.float32)
        hsv[..., 1] = np.clip(hsv[..., 1] * (1.0 + saturation * 1.5), 0, 255)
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
) -> tuple[list[list[float]], np.ndarray]:
    """corners が None なら自動検出(失敗時は画像全体)。(使った角, 補正済み画像) を返す。"""
    img = load_bgr(path)
    used = corners or detect_corners(img) or [list(p) for p in FULL]
    return used, enhance(warp(img, used), saturation, contrast)
