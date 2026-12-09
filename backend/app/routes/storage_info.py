"""ディスクの空きと、保存している書類の量。"""
import shutil
import threading
import time
from pathlib import Path

from fastapi import APIRouter, Depends
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .. import config
from ..db import get_db
from ..models import Document, Page

router = APIRouter(tags=["storage"])
UID = config.DEFAULT_USER_ID
WARN_RATIO = 0.9
_cache: dict = {"at": 0.0, "bytes": 0}
_lock = threading.Lock()


def _images_bytes(db: Session) -> int:
    """画像ファイルの合計サイズ。ファイルが多くても遅くならないよう、5分間は結果を使い回す。"""
    with _lock:
        if time.time() - _cache["at"] < 300:
            return _cache["bytes"]
        total = 0
        for p in db.scalars(select(Page)).all():
            for rel in (p.file_path, p.thumb_path, p.processed_path):
                if rel:
                    try:
                        total += (Path(config.STORAGE_DIR) / rel).stat().st_size
                    except OSError:
                        pass
        _cache.update(at=time.time(), bytes=total)
        return total


@router.get("/storage")
def storage_info(db: Session = Depends(get_db)):
    du = shutil.disk_usage(config.STORAGE_DIR)
    docs = db.scalar(select(func.count()).select_from(Document).where(Document.user_id == UID, Document.deleted_at.is_(None))) or 0
    trashed = db.scalar(select(func.count()).select_from(Document).where(Document.user_id == UID, Document.deleted_at.is_not(None))) or 0
    return {
        "disk_total": du.total, "disk_used": du.used, "disk_free": du.free,
        "warn": du.used / du.total >= WARN_RATIO,
        "documents": docs, "trashed": trashed, "images_bytes": _images_bytes(db),
    }
