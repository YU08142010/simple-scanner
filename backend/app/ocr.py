import pytesseract
from PIL import Image, ImageOps

from . import config


def extract_text(path: str) -> str:
    with Image.open(path) as img:
        img = ImageOps.exif_transpose(img).convert("L")
        return pytesseract.image_to_string(img, lang=config.OCR_LANG).strip()
