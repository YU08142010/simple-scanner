"""検索できるPDF。ページ画像の上に、OCRの文字を見えない形で重ねる。"""
import io
import json

from PIL import Image
from reportlab.lib.utils import ImageReader
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.pdfgen import canvas

from . import config

_FONT = "HeiseiKakuGo-W5"
MAX_PT = 842.0  # 長辺の大きさ(A4相当)。画像の縦横比は保つ


def build(pages: list) -> bytes:
    """pages は Page の並び。"""
    pdfmetrics.registerFont(UnicodeCIDFont(_FONT))
    buf = io.BytesIO()
    c = canvas.Canvas(buf)
    for p in pages:
        path = config.STORAGE_DIR / (p.processed_path or p.file_path)
        with Image.open(path) as im:
            im = im.convert("RGB")
            iw, ih = im.size
            k = MAX_PT / max(iw, ih)
            w, h = iw * k, ih * k
            c.setPageSize((w, h))
            jpg = io.BytesIO()
            im.save(jpg, "JPEG", quality=88)
            jpg.seek(0)
            c.drawImage(ImageReader(jpg), 0, 0, w, h)
        for txt, x0, y0, x1, y1 in json.loads(p.ocr_boxes or "[]"):
            bw, bh = (x1 - x0) * w, (y1 - y0) * h
            if not txt or bw <= 0 or bh <= 0:
                continue
            t = c.beginText()
            t.setTextRenderMode(3)  # 見えない文字
            t.setFont(_FONT, max(bh, 1))
            natural = pdfmetrics.stringWidth(txt, _FONT, max(bh, 1))
            if natural > 0:
                t.setHorizScale(100 * bw / natural)
            t.setTextOrigin(x0 * w, h - y1 * h + bh * 0.2)
            t.textOut(txt)
            c.drawText(t)
        c.showPage()
    c.save()
    return buf.getvalue()
