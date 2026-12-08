import json
from datetime import date

from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from PIL import UnidentifiedImageError
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from .. import config, events, ocr, scan, storage
from ..db import SessionLocal, get_db
from ..models import Directory, Document
from ..schemas import DocumentOut, DocumentPatch, ScanIn

router = APIRouter(prefix="/documents", tags=["documents"])
UID = config.DEFAULT_USER_ID


def _out(d: Document, with_text: bool = False) -> DocumentOut:
    return DocumentOut(
        id=d.id, directory_id=d.directory_id, title=d.title,
        tags=[t for t in d.tags.split(",") if t], doc_date=d.doc_date,
        original_name=d.original_name, ocr_status=d.ocr_status, scan_status=d.scan_status,
        has_processed=bool(d.processed_path), rev=d.rev,
        corners=json.loads(d.corners) if d.corners else None, created_at=d.created_at,
        ocr_text=d.ocr_text if with_text else "",
    )


def _get(db: Session, doc_id: int) -> Document:
    d = db.get(Document, doc_id)
    if not d or d.user_id != UID:
        raise HTTPException(404, "document not found")
    return d


def _unique_title(db: Session, title: str, directory_id: int | None, exclude_id: int | None = None) -> str:
    """同じフォルダ内でタイトルが重複しないよう、必要なら "名前 (2)" のように番号を付ける。"""
    where = [Document.user_id == UID, Document.title.is_not(None)]
    where.append(Document.directory_id.is_(None) if directory_id is None else Document.directory_id == directory_id)
    if exclude_id is not None:
        where.append(Document.id != exclude_id)
    taken = set(db.scalars(select(Document.title).where(*where)).all())
    if title not in taken:
        return title
    n = 2
    while f"{title} ({n})" in taken:
        n += 1
    return f"{title} ({n})"


def _tags(tags: list[str]) -> str:
    seen: list[str] = []
    for t in (x.strip().replace(",", "") for x in tags):
        if t and t not in seen:
            seen.append(t)
    return ",".join(seen)


def run_ocr(doc_id: int) -> None:
    db = SessionLocal()
    try:
        d = db.get(Document, doc_id)
        if not d:
            return
        try:
            d.ocr_text = ocr.extract_text(str(config.STORAGE_DIR / (d.processed_path or d.file_path)))
            d.ocr_status = "done"
        except Exception:
            d.ocr_status = "failed"
        db.commit()
    finally:
        db.close()
    events.publish()


def _strength(saturation: float | None, contrast: float | None) -> tuple[float, float]:
    return (
        config.SATURATION_DEFAULT if saturation is None else saturation,
        config.CONTRAST_DEFAULT if contrast is None else contrast,
    )


def apply_scan(
    d: Document,
    corners: list[list[float]] | None,
    saturation: float | None = None,
    contrast: float | None = None,
) -> None:
    """原本から補正済み画像を作り直す(DBのコミットは呼び出し側)。"""
    sat, con = _strength(saturation, contrast)
    used, out = scan.process(str(config.STORAGE_DIR / d.file_path), corners, sat, con)
    new_rel = storage.save_processed(d.file_path, out)
    storage.write_thumb(new_rel, d.thumb_path)
    d.processed_path = new_rel
    d.corners = json.dumps(used)
    d.scan_status = "done"
    d.rev += 1


def run_pipeline(
    doc_id: int,
    corners: list[list[float]] | None = None,
    saturation: float | None = None,
    contrast: float | None = None,
) -> None:
    """アップロード後の非同期処理: 自動クロップ・色補正 → OCR。"""
    db = SessionLocal()
    try:
        d = db.get(Document, doc_id)
        if not d:
            return
        try:
            apply_scan(d, corners, saturation, contrast)
        except Exception:
            d.scan_status = "failed"
        db.commit()
    finally:
        db.close()
    events.publish()
    run_ocr(doc_id)


@router.post("", response_model=DocumentOut, status_code=201)
async def upload(
    background: BackgroundTasks,
    file: UploadFile = File(...),
    directory_id: int | None = Form(None),
    title: str = Form(""),
    corners: str | None = Form(None),
    saturation: float | None = Form(None),
    contrast: float | None = Form(None),
    db: Session = Depends(get_db),
):
    try:
        given = ScanIn(corners=json.loads(corners) if corners else None, saturation=saturation, contrast=contrast)
    except (ValueError, TypeError):
        raise HTTPException(422, "invalid scan parameters")
    if directory_id is not None:
        dr = db.get(Directory, directory_id)
        if not dr or dr.user_id != UID:
            raise HTTPException(404, "directory not found")
    raw = await file.read()
    try:
        file_rel, thumb_rel, mime = storage.save_image(raw)
    except (UnidentifiedImageError, OSError):
        raise HTTPException(415, "unsupported image")
    name = file.filename or ""
    doc = Document(
        user_id=UID, directory_id=directory_id,
        title=_unique_title(db, title.strip() or name.rsplit(".", 1)[0] or "untitled", directory_id),
        original_name=name, mime=mime, file_path=file_rel, thumb_path=thumb_rel,
        doc_date=date.today(),
    )
    db.add(doc)
    db.commit()
    background.add_task(run_pipeline, doc.id, given.corners, given.saturation, given.contrast)
    return _out(doc)


@router.get("", response_model=list[DocumentOut])
def list_documents(
    directory_id: int | None = None,
    root: bool = False,
    q: str | None = None,
    tag: str | None = None,
    db: Session = Depends(get_db),
):
    stmt = select(Document).where(Document.user_id == UID)
    if directory_id is not None:
        stmt = stmt.where(Document.directory_id == directory_id)
    elif root:
        stmt = stmt.where(Document.directory_id.is_(None))
    if tag:
        stmt = stmt.where(or_(Document.tags == tag, Document.tags.like(f"{tag},%"),
                              Document.tags.like(f"%,{tag}"), Document.tags.like(f"%,{tag},%")))
    if q:
        like = f"%{q}%"
        stmt = stmt.where(or_(Document.title.ilike(like), Document.tags.ilike(like),
                              Document.ocr_text.ilike(like)))
    stmt = stmt.order_by(Document.created_at.desc(), Document.id.desc())
    return [_out(d) for d in db.scalars(stmt).all()]


@router.get("/{doc_id}", response_model=DocumentOut)
def get_document(doc_id: int, db: Session = Depends(get_db)):
    return _out(_get(db, doc_id), with_text=True)


@router.patch("/{doc_id}", response_model=DocumentOut)
def update_document(doc_id: int, body: DocumentPatch, db: Session = Depends(get_db)):
    d = _get(db, doc_id)
    new_title = d.title
    if body.title is not None:
        if not body.title.strip():
            raise HTTPException(422, "invalid title")
        new_title = body.title.strip()
    if body.tags is not None:
        d.tags = _tags(body.tags)
    if body.clear_date:
        d.doc_date = None
    elif body.doc_date is not None:
        d.doc_date = body.doc_date
    if body.move:
        if body.directory_id is not None:
            dr = db.get(Directory, body.directory_id)
            if not dr or dr.user_id != UID:
                raise HTTPException(404, "directory not found")
        d.directory_id = body.directory_id
    if body.title is not None or body.move:
        d.title = _unique_title(db, new_title, d.directory_id, exclude_id=d.id)
    db.commit()
    return _out(d, with_text=True)


@router.post("/{doc_id}/scan", response_model=DocumentOut)
def rescan(doc_id: int, body: ScanIn, background: BackgroundTasks, db: Session = Depends(get_db)):
    d = _get(db, doc_id)
    try:
        apply_scan(d, body.corners, body.saturation, body.contrast)
    except Exception:
        d.scan_status = "failed"
        db.commit()
        raise HTTPException(500, "scan failed")
    d.ocr_status = "pending"
    db.commit()
    background.add_task(run_ocr, d.id)
    return _out(d, with_text=True)


@router.post("/{doc_id}/ocr", response_model=DocumentOut)
def retry_ocr(doc_id: int, background: BackgroundTasks, db: Session = Depends(get_db)):
    d = _get(db, doc_id)
    d.ocr_status = "pending"
    db.commit()
    background.add_task(run_ocr, d.id)
    return _out(d)


@router.post("/{doc_id}/duplicate", response_model=DocumentOut, status_code=201)
def duplicate_document(doc_id: int, db: Session = Depends(get_db)):
    d = _get(db, doc_id)
    file_rel, thumb_rel, proc_rel = storage.duplicate(d.file_path, d.thumb_path, d.processed_path)
    copy = Document(
        user_id=UID, directory_id=d.directory_id, title=_unique_title(db, d.title, d.directory_id),
        tags=d.tags, doc_date=d.doc_date, original_name=d.original_name, mime=d.mime,
        file_path=file_rel, thumb_path=thumb_rel, processed_path=proc_rel, corners=d.corners,
        scan_status=d.scan_status, rev=d.rev, ocr_text=d.ocr_text, ocr_status=d.ocr_status,
    )
    db.add(copy)
    db.commit()
    return _out(copy)


@router.delete("/{doc_id}", status_code=204)
def delete_document(doc_id: int, db: Session = Depends(get_db)):
    d = _get(db, doc_id)
    paths = tuple(p for p in (d.file_path, d.thumb_path, d.processed_path) if p)
    db.delete(d)
    db.commit()
    storage.remove(*paths)


@router.get("/{doc_id}/file")
def get_file(doc_id: int, download: bool = False, original: bool = False, db: Session = Depends(get_db)):
    d = _get(db, doc_id)
    rel = d.file_path if original or not d.processed_path else d.processed_path
    mime = d.mime if rel == d.file_path else "image/jpeg"
    ext = rel.rsplit(".", 1)[-1]
    base = d.title.replace("/", "_")
    return FileResponse(
        config.STORAGE_DIR / rel, media_type=mime,
        filename=f"{base}.{ext}" if download else None,
        content_disposition_type="attachment" if download else "inline",
    )


@router.get("/{doc_id}/thumb")
def get_thumb(doc_id: int, db: Session = Depends(get_db)):
    d = _get(db, doc_id)
    return FileResponse(config.STORAGE_DIR / d.thumb_path, media_type="image/jpeg")
