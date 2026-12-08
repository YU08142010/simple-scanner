import uuid
from pathlib import Path

from PIL import Image, ImageOps
from pillow_heif import register_heif_opener

from . import config

register_heif_opener()

_KEEP = {"JPEG": ".jpg", "PNG": ".png", "WEBP": ".webp"}
_MIME = {".jpg": "image/jpeg", ".png": "image/png", ".webp": "image/webp"}


def save_image(raw: bytes) -> tuple[str, str, str]:
    """画像を保存し (file_rel, thumb_rel, mime) を返す。
    JPEG/PNG/WEBP は原本のまま、それ以外(HEIC等)はJPEGに変換して保存する。"""
    import io

    img = Image.open(io.BytesIO(raw))
    fmt = img.format or ""
    key = uuid.uuid4().hex
    sub = Path(key[:2])
    (config.STORAGE_DIR / "originals" / sub).mkdir(parents=True, exist_ok=True)
    (config.STORAGE_DIR / "thumbs" / sub).mkdir(parents=True, exist_ok=True)

    if fmt in _KEEP:
        ext = _KEEP[fmt]
        file_rel = f"originals/{sub}/{key}{ext}"
        (config.STORAGE_DIR / file_rel).write_bytes(raw)
    else:
        ext = ".jpg"
        file_rel = f"originals/{sub}/{key}{ext}"
        ImageOps.exif_transpose(img).convert("RGB").save(config.STORAGE_DIR / file_rel, "JPEG", quality=92)

    thumb_rel = f"thumbs/{sub}/{key}.jpg"
    with Image.open(config.STORAGE_DIR / file_rel) as src:
        t = ImageOps.exif_transpose(src).convert("RGB")
        t.thumbnail((config.THUMB_SIZE, config.THUMB_SIZE))
        t.save(config.STORAGE_DIR / thumb_rel, "JPEG", quality=80)
    return file_rel, thumb_rel, _MIME[ext]


def remove(*rels: str) -> None:
    for rel in rels:
        try:
            (config.STORAGE_DIR / rel).unlink()
        except FileNotFoundError:
            pass
