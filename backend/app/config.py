import os
from pathlib import Path

DATABASE_URL = os.getenv("DATABASE_URL", "sqlite:///./data/app.db")
STORAGE_DIR = Path(os.getenv("STORAGE_DIR", "./data/files"))
OCR_LANG = os.getenv("OCR_LANG", "jpn+eng")
THUMB_SIZE = int(os.getenv("THUMB_SIZE", "400"))
DEFAULT_USER_ID = 1
