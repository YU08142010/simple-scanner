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
    write_thumb(file_rel, thumb_rel)
    return file_rel, thumb_rel, _MIME[ext]


def write_thumb(src_rel: str, thumb_rel: str) -> None:
    with Image.open(config.STORAGE_DIR / src_rel) as src:
        t = ImageOps.exif_transpose(src).convert("RGB")
        t.thumbnail((config.THUMB_SIZE, config.THUMB_SIZE))
        t.save(config.STORAGE_DIR / thumb_rel, "JPEG", quality=80)


def save_processed(file_rel: str, bgr) -> str:
    """補正済み画像を保存して相対パスを返す。原本のIDから名前を決める。"""
    import cv2

    key = Path(file_rel).stem
    rel = f"processed/{key[:2]}/{key}.jpg"
    (config.STORAGE_DIR / rel).parent.mkdir(parents=True, exist_ok=True)
    cv2.imwrite(str(config.STORAGE_DIR / rel), bgr, [cv2.IMWRITE_JPEG_QUALITY, 92])
    return rel


def remove(*rels: str) -> None:
    for rel in rels:
        try:
            (config.STORAGE_DIR / rel).unlink()
        except FileNotFoundError:
            pass


def duplicate(file_rel: str, thumb_rel: str, processed_rel: str | None) -> tuple[str, str, str | None]:
    """保存済みの画像一式を新しいIDでコピーし、新しい相対パスを返す。"""
    import shutil

    key = uuid.uuid4().hex
    sub = Path(key[:2])
    ext = Path(file_rel).suffix
    new_file = f"originals/{sub}/{key}{ext}"
    new_thumb = f"thumbs/{sub}/{key}.jpg"
    new_proc = f"processed/{sub}/{key}.jpg" if processed_rel else None
    for src, dst in ((file_rel, new_file), (thumb_rel, new_thumb), (processed_rel, new_proc)):
        if src and dst:
            (config.STORAGE_DIR / dst).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(config.STORAGE_DIR / src, config.STORAGE_DIR / dst)
    return new_file, new_thumb, new_proc


def rotate_inplace(file_rel: str, degrees: int) -> None:
    """原本の画像を、時計回りに degrees 度回して上書きする。"""
    path = config.STORAGE_DIR / file_rel
    with Image.open(path) as im:
        fmt = im.format or "JPEG"
        img = ImageOps.exif_transpose(im).rotate(-degrees, expand=True)
        if fmt == "JPEG":
            img = img.convert("RGB")
            img.save(path, "JPEG", quality=95)
        else:
            img.save(path, fmt)
