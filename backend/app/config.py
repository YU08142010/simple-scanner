import os
from pathlib import Path

DATABASE_URL = os.getenv("DATABASE_URL", "sqlite:///./data/app.db")
STORAGE_DIR = Path(os.getenv("STORAGE_DIR", "./data/files"))
OCR_ENGINE = os.getenv("OCR_ENGINE", "rapidocr")  # rapidocr / tesseract
OCR_LANG = os.getenv("OCR_LANG", "jpn+eng")  # tesseract 用
THUMB_SIZE = int(os.getenv("THUMB_SIZE", "400"))
DEFAULT_USER_ID = 1
# 色補正の既定の強さ(0〜1)。画面の設定で上書きできる
SATURATION_DEFAULT = float(os.getenv("SATURATION_DEFAULT", "0.15"))
CONTRAST_DEFAULT = float(os.getenv("CONTRAST_DEFAULT", "0.25"))
TRASH_DAYS = int(os.getenv("TRASH_DAYS", "30"))  # ゴミ箱に残す日数
