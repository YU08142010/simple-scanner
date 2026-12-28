from sqlalchemy import create_engine, inspect, select, text
from sqlalchemy.orm import DeclarativeBase, sessionmaker

from . import config


class Base(DeclarativeBase):
    pass


def _make_engine(url: str):
    args = {"check_same_thread": False} if url.startswith("sqlite") else {}
    return create_engine(url, connect_args=args, pool_pre_ping=True)


engine = _make_engine(config.DATABASE_URL)
SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


# 既存DBに後から追加した列を補う(create_all は既存テーブルの列を追加しない)
_ADDED_COLUMNS = {
    "pages": {"upload_id": "VARCHAR(80)"},
    "documents": {
        "capture_group": "VARCHAR(80)",
        "processed_path": "VARCHAR(500)",
        "corners": "VARCHAR(500)",
        "scan_status": "VARCHAR(20) NOT NULL DEFAULT 'none'",
        "rev": "INTEGER NOT NULL DEFAULT 0",
        "deleted_at": "TIMESTAMP",
        "due_date": "DATE",
    }
}


def ensure_columns() -> None:
    insp = inspect(engine)
    with engine.begin() as conn:
        for table, cols in _ADDED_COLUMNS.items():
            if not insp.has_table(table):
                continue
            have = {c["name"] for c in insp.get_columns(table)}
            for name, ddl in cols.items():
                if name not in have:
                    conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {name} {ddl}"))
            for key in ("upload_id", "capture_group"):
                if key in cols:
                    conn.execute(text(
                        f"CREATE UNIQUE INDEX IF NOT EXISTS uq_{table}_{key} ON {table} (user_id, {key})"
                    ))


def migrate_pages() -> None:
    """旧版(1書類1画像)のデータから、1ページ目の Page を作る。"""
    from .models import Document, Page

    with SessionLocal() as db:
        have = set(db.scalars(select(Page.document_id)).all())
        for d in db.scalars(select(Document)).all():
            if d.id in have or not d.file_path:
                continue
            db.add(Page(
                user_id=d.user_id, document_id=d.id, position=0, mime=d.mime, file_path=d.file_path,
                thumb_path=d.thumb_path, processed_path=d.processed_path, corners=d.corners,
                scan_status=d.scan_status, rev=d.rev, ocr_text=d.ocr_text, ocr_status=d.ocr_status,
            ))
        db.commit()
