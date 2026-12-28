import io
import json

import cv2
import numpy as np
from PIL import Image

from app import scan

# 紙の四隅(画像に対する割合)。左上・右上・右下・左下。やや台形に歪ませる。
PAPER = np.array([[0.18, 0.12], [0.86, 0.17], [0.82, 0.90], [0.10, 0.84]])
W, H = 1200, 1600


def synthetic_photo() -> np.ndarray:
    """暗い机の上の、黄みがかった紙。影のグラデーションと文字行つき。"""
    img = np.full((H, W, 3), (40, 50, 60), np.uint8)
    pts = (PAPER * [W, H]).astype(np.int32)
    paper = np.zeros((H, W), np.uint8)
    cv2.fillConvexPoly(paper, pts, 255)
    color = np.full((H, W, 3), (170, 215, 235), np.float32)  # BGR: 黄みの紙
    shade = np.linspace(1.0, 0.55, W, dtype=np.float32)[None, :, None]  # 横方向の影
    img[paper > 0] = (color * shade)[paper > 0].astype(np.uint8)
    for y in range(int(H * 0.25), int(H * 0.78), 60):
        x0, x1 = int(W * 0.25), int(W * 0.70)
        cv2.line(img, (x0, y), (x1, y), (30, 30, 30), 8)
    return img


def test_detect_corners_close_to_truth():
    found = scan.detect_corners(synthetic_photo())
    assert found is not None
    assert np.abs(np.array(found) - PAPER).max() < 0.02


def test_warp_and_enhance_make_white_flat_page():
    img = synthetic_photo()
    out = scan.enhance(scan.warp(img, PAPER.tolist()))
    # 背景(紙)は白に近く、色かぶりと影のムラが小さい
    margin = out[10:60, 10:-10].reshape(-1, 3).astype(float)
    assert margin.mean() > 235
    assert margin.std(axis=0).max() < 12
    assert (margin.max(axis=1) - margin.min(axis=1)).mean() < 15  # 無彩色に近い
    # 左右の明るさの差(影)がほぼ消えている
    left, right = out[10:60, 10:110].mean(), out[10:60, -110:-10].mean()
    assert abs(left - right) < 12
    # 文字は暗いまま残る
    assert out.min() < 90


def test_full_frame_page_falls_back_to_full_image(tmp_path):
    p = tmp_path / "plain.png"
    Image.new("RGB", (400, 500), "white").save(p)
    used, out = scan.process(str(p), None)
    assert used == scan.FULL
    assert out.shape[:2] == (500, 400)


def test_api_auto_scan_and_manual_corners(client):
    buf = io.BytesIO()
    Image.fromarray(cv2.cvtColor(synthetic_photo(), cv2.COLOR_BGR2RGB)).save(buf, "JPEG", quality=90)
    r = client.post("/api/documents", files={"file": ("p.jpg", buf.getvalue(), "image/jpeg")})
    doc = client.get(f"/api/documents/{r.json()['id']}").json()
    assert doc["scan_status"] == "done" and doc["pages"][0]["has_processed"] and doc["pages"][0]["rev"] == 1
    assert np.abs(np.array(doc["pages"][0]["corners"]) - PAPER).max() < 0.02

    orig = client.get(f"/api/documents/{doc['id']}/file?original=true")
    proc = client.get(f"/api/documents/{doc['id']}/file")
    assert orig.status_code == proc.status_code == 200
    assert orig.content != proc.content
    size = lambda b: Image.open(io.BytesIO(b)).size
    assert size(orig.content) == (W, H)
    assert size(proc.content)[0] < W and size(proc.content)[1] < H  # クロップされている

    # 手動で角を指定して再補正
    manual = [[0.0, 0.0], [1.0, 0.0], [1.0, 0.5], [0.0, 0.5]]
    r = client.post(f"/api/documents/{doc['id']}/scan", json={"corners": manual})
    assert r.status_code == 200 and r.json()["pages"][0]["rev"] == 2
    assert r.json()["pages"][0]["corners"] == manual
    assert size(client.get(f"/api/documents/{doc['id']}/file").content) == (W, H // 2)

    # 不正な角は拒否、null は自動検出に戻る
    assert client.post(f"/api/documents/{doc['id']}/scan", json={"corners": [[0, 0]]}).status_code == 422
    assert client.post(f"/api/documents/{doc['id']}/scan", json={"corners": [[0, 0], [2, 0], [1, 1], [0, 1]]}).status_code == 422
    r = client.post(f"/api/documents/{doc['id']}/scan", json={})
    assert np.abs(np.array(r.json()["pages"][0]["corners"]) - PAPER).max() < 0.02

    assert client.delete(f"/api/documents/{doc['id']}").status_code == 204


def test_detects_white_paper_with_dark_print_on_light_desk():
    """明るい灰色の机に、白い余白と濃い印刷がある紙(実機で失敗した条件)。"""
    w, h = 1200, 900
    quad = np.array([[0.15, 0.13], [0.93, 0.14], [0.92, 0.85], [0.15, 0.89]])
    rng = np.random.default_rng(0)
    gx = np.linspace(150, 200, w, dtype=np.float32)[None, :, None]  # 机の明るさムラ
    img = np.repeat(np.repeat(gx, h, axis=0), 3, axis=2).copy()
    pts = (quad * [w, h]).astype(np.int32)
    cv2.fillConvexPoly(img, pts, (235, 235, 235))
    center = pts.mean(axis=0)
    inner = (center + (pts - center) * 0.93).astype(np.int32)  # 白い余白を残す
    cv2.fillConvexPoly(img, inner, (150, 70, 20))  # 濃い青の印刷
    img = np.clip(img + rng.normal(0, 4, img.shape), 0, 255).astype(np.uint8)

    found = scan.detect_corners(img)
    assert found is not None
    assert np.abs(np.array(found) - quad).max() < 0.03


def test_full_frame_quad_is_rejected():
    q = np.array([[2, 3], [998, 2], [999, 748], [1, 749]], dtype=np.float32)
    assert scan._is_full_frame(q, 1000, 750)
    inner = np.array([[150, 100], [900, 110], [890, 650], [140, 640]], dtype=np.float32)
    assert not scan._is_full_frame(inner, 1000, 750)


def _chroma(img):
    hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
    return float(hsv[..., 1].mean())


def test_enhance_strength_params():
    img = scan.warp(synthetic_photo(), PAPER.tolist())
    base = scan.enhance(img)
    assert _chroma(scan.enhance(img, saturation=1.0)) > _chroma(base) * 1.2  # 背景は白のままなので平均の伸びは控えめ
    # コントラストは暗い部分を締め、白は保つ
    dark = scan.enhance(img, contrast=1.0)
    assert dark.mean() < base.mean() and dark.max() >= 250
    # 範囲外の値は丸められる(例外にならない)
    assert scan.enhance(img, saturation=5, contrast=-3).shape == img.shape


def test_detect_endpoint_returns_corners_and_sharpness(client):
    buf = io.BytesIO()
    small = cv2.resize(synthetic_photo(), (480, 640))
    Image.fromarray(cv2.cvtColor(small, cv2.COLOR_BGR2RGB)).save(buf, "JPEG")
    r = client.post("/api/detect", files={"file": ("f.jpg", buf.getvalue(), "image/jpeg")})
    body = r.json()
    assert r.status_code == 200 and np.abs(np.array(body["corners"]) - PAPER).max() < 0.03
    assert body["sharpness"] > 0
    # ぼかすとピントの値が下がる
    blur = cv2.GaussianBlur(small, (0, 0), 6)
    buf2 = io.BytesIO()
    Image.fromarray(cv2.cvtColor(blur, cv2.COLOR_BGR2RGB)).save(buf2, "JPEG")
    r2 = client.post("/api/detect", files={"file": ("f.jpg", buf2.getvalue(), "image/jpeg")})
    assert r2.json()["sharpness"] < body["sharpness"] * 0.5
    assert client.post("/api/detect", files={"file": ("a.txt", b"x", "text/plain")}).status_code == 415


def test_upload_accepts_corners_and_strength(client):
    buf = io.BytesIO()
    Image.fromarray(cv2.cvtColor(synthetic_photo(), cv2.COLOR_BGR2RGB)).save(buf, "JPEG")
    manual = json.dumps([[0.0, 0.0], [1.0, 0.0], [1.0, 0.5], [0.0, 0.5]])
    r = client.post(
        "/api/documents",
        files={"file": ("p.jpg", buf.getvalue(), "image/jpeg")},
        data={"corners": manual, "saturation": "0.9", "contrast": "0.9"},
    )
    doc = client.get(f"/api/documents/{r.json()['id']}").json()
    assert doc["pages"][0]["corners"] == json.loads(manual)  # 画面で検出した角をそのまま使う
    bad = client.post("/api/documents", files={"file": ("p.jpg", buf.getvalue(), "image/jpeg")}, data={"saturation": "3"})
    assert bad.status_code == 422


def test_ocr_normalize_removes_spaces_between_japanese_only():
    from app.ocr import normalize

    assert normalize("請 求 書") == "請求書"
    assert normalize("合計 金額 270,600 円") == "合計金額270,600円"
    assert normalize("Total 270,600 yen") == "Total 270,600 yen"  # 日本語が隣にない空白は残す
    assert normalize("Meeting Notes 会議 メモ") == "Meeting Notes会議メモ"


def test_small_paper_in_frame_is_detected():
    w, h = 1600, 1200
    img = np.full((h, w, 3), 150, np.uint8)
    quad = np.array([[0.36, 0.38], [0.66, 0.37], [0.67, 0.64], [0.35, 0.65]])
    cv2.fillConvexPoly(img, (quad * [w, h]).astype(np.int32), (238, 238, 238))
    cv2.putText(img, "TEXT", (int(w * 0.42), int(h * 0.52)), cv2.FONT_HERSHEY_SIMPLEX, 2, (20, 20, 20), 5)
    found = scan.detect_corners(img)
    assert found is not None and np.abs(np.array(found) - quad).max() < 0.03


def test_crop_again_from_the_processed_image(client):
    import io as _io

    buf = _io.BytesIO()
    Image.fromarray(cv2.cvtColor(synthetic_photo(), cv2.COLOR_BGR2RGB)).save(buf, "JPEG")
    r = client.post("/api/documents", files={"file": ("p.jpg", buf.getvalue(), "image/jpeg")})
    doc = client.get(f"/api/documents/{r.json()['id']}").json()
    pid = doc["pages"][0]["id"]
    size = lambda b: Image.open(_io.BytesIO(b)).size
    before = size(client.get(f"/api/documents/{doc['id']}/pages/{pid}/file").content)
    orig = client.get(f"/api/documents/{doc['id']}/pages/{pid}/file?original=true").content
    half = [[0.0, 0.0], [0.5, 0.0], [0.5, 1.0], [0.0, 1.0]]
    r = client.post(f"/api/documents/{doc['id']}/pages/{pid}/scan", json={"corners": half, "source": "processed"})
    assert r.status_code == 200
    after = size(client.get(f"/api/documents/{doc['id']}/pages/{pid}/file").content)
    assert abs(after[0] - before[0] * 0.5) <= 2 and after[1] == before[1]  # 補正済みの左半分だけになる
    assert client.get(f"/api/documents/{doc['id']}/pages/{pid}/file?original=true").content == orig  # 原本は変わらない


def test_paper_wins_over_larger_printed_frame():
    img = np.full((600, 800, 3), 165, np.uint8)
    cv2.rectangle(img, (30, 60), (390, 540), (10, 10, 10), 4)
    assert scan.detect_corners(img) is None
    cv2.rectangle(img, (480, 100), (760, 490), (235, 235, 235), -1)
    found = scan.detect_corners(img)
    assert found and np.allclose(found[0], [.6, 1 / 6], atol=.015)


def test_faint_paper_and_dark_grid():
    img = np.full((600, 800, 3), 215, np.uint8)
    cv2.rectangle(img, (120, 90), (680, 510), (230, 230, 230), -1)
    for x in range(180, 650, 40):
        cv2.line(img, (x, 150), (x, 450), (20, 20, 20), 3)
    cv2.rectangle(img, (180, 150), (620, 450), (20, 20, 20), 3)
    found = scan.detect_corners(img)
    assert found and np.allclose(found[0], [.15, .15], atol=.015)


def test_capture_refines_edges_and_preserves_uncertain_corners():
    img = synthetic_photo()
    rough = (PAPER + [.012, -.008]).tolist()
    assert np.allclose(scan.refine_capture(img, rough), PAPER, atol=.004)
    assert scan.refine_capture(np.zeros_like(img), rough) == rough


def test_background_color_and_interrupted_paper_edges():
    for desk, paper in [((230, 230, 230), 220), ((228, 228, 228), 230), ((245, 181, 226), 202)]:
        img = np.empty((600, 800, 3), np.uint8)
        img[:] = desk
        img[90:511, 120:681] = paper
        img[:, 392:408] = desk  # 背景色の帯で紙の輪郭が上下とも途切れる
        found = scan.detect_corners(img)
        expected = [[.15, .15], [.85, .15], [.85, .85], [.15, .85]]
        assert found and np.allclose(found, expected, atol=.02), (desk, found)


def test_capture_keeps_paper_margin_outside_strong_printed_border():
    img = np.full((1600, 1200, 3), 181, np.uint8)
    img[160:1440, 120:1080] = 230
    cv2.rectangle(img, (137, 177), (1063, 1423), (20, 20, 20), 4)
    paper = np.array([[.1, .1], [.9, .1], [.9, .9], [.1, .9]])
    rough = (paper + [.005, -.004]).tolist()
    assert np.allclose(scan.refine_capture(img, rough), paper, atol=.004)
