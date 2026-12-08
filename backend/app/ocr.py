"""OCR。標準は RapidOCR(PaddleOCR系モデルのONNX版)、失敗時は Tesseract にフォールバックする。"""
import re
import threading

from PIL import Image, ImageOps

from . import config

_CJK = r"[　-ヿ㐀-鿿＀-￯]"
_engine = None
_lock = threading.Lock()


def normalize(text: str) -> str:
    """日本語の文字の間に入った空白を除く(検索で「請求書」が「請 求 書」に負けないようにする)。"""
    text = re.sub(rf"(?<={_CJK})[ \t]+(?={_CJK})", "", text)
    text = re.sub(rf"(?<={_CJK})[ \t]+|[ \t]+(?={_CJK})", "", text)
    return text.strip()


def _rapid(path: str) -> str:
    global _engine
    with _lock:  # モデルの初期化と推論は同時に走らせない
        if _engine is None:
            from rapidocr import LangRec, RapidOCR

            _engine = RapidOCR(params={"Rec.lang_type": LangRec.JAPAN})
        result = _engine(path)
    return "\n".join(result.txts) if result.txts else ""


def _tesseract(path: str) -> str:
    import pytesseract

    with Image.open(path) as img:
        img = ImageOps.exif_transpose(img).convert("L")
        longest = max(img.size)
        if longest != 2400:  # 長辺を揃えると少し精度が上がる(評価で確認)
            k = 2400 / longest
            img = img.resize((round(img.width * k), round(img.height * k)), Image.LANCZOS)
        return pytesseract.image_to_string(img, lang=config.OCR_LANG)


def extract_text(path: str) -> str:
    if config.OCR_ENGINE == "rapidocr":
        try:
            return normalize(_rapid(path))
        except Exception:
            pass  # RapidOCR が使えない環境では Tesseract に切り替える
    return normalize(_tesseract(path))
