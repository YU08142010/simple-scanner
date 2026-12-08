import json
import re
from datetime import date, datetime, timedelta, timezone

from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, Response
from PIL import UnidentifiedImageError
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from .. import config, events, ocr, pdfout, scan, storage
from ..db import SessionLocal, get_db
from ..models import Directory, Document, Page
from ..schemas import DocumentOut, DocumentPatch, PageOrder, PageOut, RotateIn, ScanIn, Suggest

router = APIRouter(prefix="/documents", tags=["documents"])
UID = config.DEFAULT_USER_ID
_DATE = re.compile(r"((?:19|20)\d{2})\s*[年/.\-]\s*(\d{1,2})\s*[月/.\-]\s*(\d{1,2})")


def _suggest(text: str) -> Suggest:
    """OCRの文字から、タイトルと日付の候補を作る。"""
    title = next((ln.strip()[:40] for ln in text.splitlines() if len(ln.strip()) >= 2 and not ln.strip().isdigit()), None)
    found = None
    for m in _DATE.finditer(text):
        try:
            found = date(int(m[1]), int(m[2]), int(m[3]))
            break
        except ValueError:
            continue
    return Suggest(title=title, date=found)


def _snippet(text: str, q: str) -> str:
    flat = " ".join(text.split())
    i = flat.lower().find(q.lower())
    if i < 0:
        return ""
    a, b = max(0, i - 24), min(len(flat), i + len(q) + 48)
    return ("…" if a else "") + flat[a:b] + ("…" if b < len(flat) else "")


def _page_out(p: Page) -> PageOut:
    return PageOut(
        id=p.id, position=p.position, rev=p.rev, has_processed=bool(p.processed_path),
        corners=json.loads(p.corners) if p.corners else None, scan_status=p.scan_status, ocr_status=p.ocr_status,
    )


def _out(d: Document, with_text: bool = False, q: str | None = None) -> DocumentOut:
    return DocumentOut(
        id=d.id, directory_id=d.directory_id, title=d.title,
        tags=[t for t in d.tags.split(",") if t], doc_date=d.doc_date,
        original_name=d.original_name, ocr_status=d.ocr_status, scan_status=d.scan_status,
        rev=d.rev, created_at=d.created_at, deleted_at=d.deleted_at,
        pages=[_page_out(p) for p in d.pages],
        ocr_text=d.ocr_text if with_text else "",
        snippet=_snippet(d.ocr_text, q) if q else "",
        suggest=_suggest(d.ocr_text) if with_text and d.ocr_text else None,
    )


def _get(db: Session, doc_id: int) -> Document:
    d = db.get(Document, doc_id)
    if not d or d.user_id != UID:
        raise HTTPException(404, "document not found")
    return d


def _page(db: Session, doc_id: int, page_id: int) -> tuple[Document, Page]:
    d = _get(db, doc_id)
    p = next((x for x in d.pages if x.id == page_id), None)
    if not p:
        raise HTTPException(404, "page not found")
    return d, p


def _first(d: Document) -> Page:
    if not d.pages:
        raise HTTPException(404, "page not found")
    return d.pages[0]


def _unique_title(db: Session, title: str, directory_id: int | None, exclude_id: int | None = None) -> str:
    """同じフォルダ内でタイトルが重複しないよう、必要なら "名前 (2)" のように番号を付ける。"""
    where = [Document.user_id == UID, Document.deleted_at.is_(None)]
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


def _sync(d: Document) -> None:
    """ページの状態から、書類全体の状態・検索用の本文を作り直す。"""
    ps = d.pages

    def agg(f):
        v = [f(p) for p in ps]
        return "pending" if "pending" in v else "failed" if "failed" in v else "done"

    d.ocr_text = "\n".join(p.ocr_text for p in ps if p.ocr_text)
    d.ocr_status = agg(lambda p: p.ocr_status)
    d.scan_status = agg(lambda p: p.scan_status)
    d.rev += 1


def _resync(doc_id: int) -> None:
    with SessionLocal() as db:
        d = db.get(Document, doc_id)
        if d:
            _sync(d)
            db.commit()
    events.publish()


def run_ocr(page_id: int) -> None:
    doc_id = None
    with SessionLocal() as db:
        p = db.get(Page, page_id)
        if not p:
            return
        doc_id = p.document_id
        try:
            text, boxes = ocr.extract(str(config.STORAGE_DIR / (p.processed_path or p.file_path)))
            p.ocr_text, p.ocr_boxes, p.ocr_status = text, json.dumps(boxes, ensure_ascii=False), "done"
        except Exception:
            p.ocr_status = "failed"
        db.commit()
    _resync(doc_id)


def _strength(saturation: float | None, contrast: float | None) -> tuple[float, float]:
    return (
        config.SATURATION_DEFAULT if saturation is None else saturation,
        config.CONTRAST_DEFAULT if contrast is None else contrast,
    )


def apply_scan(
    p: Page,
    corners: list[list[float]] | None,
    saturation: float | None = None,
    contrast: float | None = None,
    source: str = "original",
) -> None:
    """原本(または補正済み画像)から補正済み画像を作り直す(DBのコミットは呼び出し側)。"""
    sat, con = _strength(saturation, contrast)
    if source == "processed" and p.processed_path:
        # 補正済み(向き・角度・色が整った)画像の全体から、さらに切り取る。色の補正は重ねてかけない
        full = [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]]
        out = scan.warp(scan.load_bgr(str(config.STORAGE_DIR / p.processed_path)), corners or full)
    else:
        used, out = scan.process(str(config.STORAGE_DIR / p.file_path), corners, sat, con)
        p.corners = json.dumps(used)
    new_rel = storage.save_processed(p.file_path, out)
    storage.write_thumb(new_rel, p.thumb_path)
    p.processed_path = new_rel
    p.scan_status = "done"
    p.rev += 1


def run_pipeline(
    page_id: int,
    corners: list[list[float]] | None = None,
    saturation: float | None = None,
    contrast: float | None = None,
) -> None:
    """アップロード後の非同期処理: 自動クロップ・色補正 → OCR。"""
    doc_id = None
    with SessionLocal() as db:
        p = db.get(Page, page_id)
        if not p:
            return
        doc_id = p.document_id
        try:
            apply_scan(p, corners, saturation, contrast)
        except Exception:
            p.scan_status = "failed"
        db.commit()
    _resync(doc_id)
    run_ocr(page_id)


async def _read_image(file: UploadFile) -> tuple[str, str, str]:
    raw = await file.read()
    try:
        return storage.save_image(raw)
    except (UnidentifiedImageError, OSError):
        raise HTTPException(415, "unsupported image")


def _scan_params(corners: str | None, saturation: float | None, contrast: float | None) -> ScanIn:
    try:
        return ScanIn(corners=json.loads(corners) if corners else None, saturation=saturation, contrast=contrast)
    except (ValueError, TypeError):
        raise HTTPException(422, "invalid scan parameters")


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
    given = _scan_params(corners, saturation, contrast)
    if directory_id is not None:
        dr = db.get(Directory, directory_id)
        if not dr or dr.user_id != UID:
            raise HTTPException(404, "directory not found")
    file_rel, thumb_rel, mime = await _read_image(file)
    name = file.filename or ""
    doc = Document(
        user_id=UID, directory_id=directory_id,
        title=_unique_title(db, title.strip() or name.rsplit(".", 1)[0] or "untitled", directory_id),
        original_name=name, doc_date=date.today(),
    )
    page = Page(user_id=UID, position=0, mime=mime, file_path=file_rel, thumb_path=thumb_rel)
    doc.pages.append(page)
    db.add(doc)
    db.commit()
    background.add_task(run_pipeline, page.id, given.corners, given.saturation, given.contrast)
    return _out(doc)


@router.post("/{doc_id}/pages", response_model=DocumentOut, status_code=201)
async def add_page(
    doc_id: int,
    background: BackgroundTasks,
    file: UploadFile = File(...),
    corners: str | None = Form(None),
    saturation: float | None = Form(None),
    contrast: float | None = Form(None),
    db: Session = Depends(get_db),
):
    d = _get(db, doc_id)
    given = _scan_params(corners, saturation, contrast)
    file_rel, thumb_rel, mime = await _read_image(file)
    page = Page(user_id=UID, position=len(d.pages), mime=mime, file_path=file_rel, thumb_path=thumb_rel)
    d.pages.append(page)
    _sync(d)
    db.commit()
    background.add_task(run_pipeline, page.id, given.corners, given.saturation, given.contrast)
    return _out(d)


@router.get("", response_model=list[DocumentOut])
def list_documents(
    directory_id: int | None = None,
    root: bool = False,
    q: str | None = None,
    tag: str | None = None,
    trash: bool = False,
    db: Session = Depends(get_db),
):
    stmt = select(Document).where(Document.user_id == UID)
    if trash:
        stmt = stmt.where(Document.deleted_at.is_not(None))
    else:
        stmt = stmt.where(Document.deleted_at.is_(None))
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
    return [_out(d, q=q) for d in db.scalars(stmt).all()]


@router.post("/trash/empty", status_code=204)
def empty_trash(db: Session = Depends(get_db)):
    docs = db.scalars(select(Document).where(Document.user_id == UID, Document.deleted_at.is_not(None))).all()
    for d in docs:
        _erase(db, d)
    db.commit()


def purge_trash() -> None:
    """ゴミ箱に一定期間入っている書類を完全に消す。"""
    limit = datetime.now(timezone.utc) - timedelta(days=config.TRASH_DAYS)
    with SessionLocal() as db:
        old = db.scalars(select(Document).where(Document.deleted_at.is_not(None), Document.deleted_at < limit)).all()
        for d in old:
            _erase(db, d)
        db.commit()
    if old:
        events.publish()


def _erase(db: Session, d: Document) -> None:
    paths = tuple(x for p in d.pages for x in (p.file_path, p.thumb_path, p.processed_path) if x)
    db.delete(d)
    storage.remove(*paths)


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


def _rescan(db: Session, d: Document, p: Page, body: ScanIn, background: BackgroundTasks) -> DocumentOut:
    try:
        apply_scan(p, body.corners, body.saturation, body.contrast, body.source)
    except Exception:
        p.scan_status = "failed"
        _sync(d)
        db.commit()
        raise HTTPException(500, "scan failed")
    p.ocr_status = "pending"
    _sync(d)
    db.commit()
    background.add_task(run_ocr, p.id)
    return _out(d, with_text=True)


@router.post("/{doc_id}/scan", response_model=DocumentOut)
def rescan(doc_id: int, body: ScanIn, background: BackgroundTasks, db: Session = Depends(get_db)):
    d = _get(db, doc_id)
    return _rescan(db, d, _first(d), body, background)


@router.post("/{doc_id}/pages/{page_id}/scan", response_model=DocumentOut)
def rescan_page(doc_id: int, page_id: int, body: ScanIn, background: BackgroundTasks, db: Session = Depends(get_db)):
    d, p = _page(db, doc_id, page_id)
    return _rescan(db, d, p, body, background)


@router.post("/{doc_id}/pages/{page_id}/rotate", response_model=DocumentOut)
def rotate_page(doc_id: int, page_id: int, body: RotateIn, background: BackgroundTasks, db: Session = Depends(get_db)):
    if body.degrees not in (90, -90, 180):
        raise HTTPException(422, "invalid degrees")
    d, p = _page(db, doc_id, page_id)
    storage.rotate_inplace(p.file_path, body.degrees)
    storage.write_thumb(p.file_path, p.thumb_path)
    p.scan_status, p.ocr_status, p.corners = "pending", "pending", None
    p.rev += 1
    _sync(d)
    db.commit()
    background.add_task(run_pipeline, p.id)  # 向きが変わったので、四隅を自動で検出し直す
    return _out(d, with_text=True)


@router.post("/{doc_id}/pages/order", response_model=DocumentOut)
def reorder_pages(doc_id: int, body: PageOrder, db: Session = Depends(get_db)):
    d = _get(db, doc_id)
    if sorted(body.ids) != sorted(p.id for p in d.pages):
        raise HTTPException(422, "ids must list every page once")
    by = {p.id: p for p in d.pages}
    for i, pid in enumerate(body.ids):
        by[pid].position = i
    db.flush()
    db.expire(d, ["pages"])
    _sync(d)
    db.commit()
    return _out(d, with_text=True)


@router.delete("/{doc_id}/pages/{page_id}", response_model=DocumentOut)
def delete_page(doc_id: int, page_id: int, db: Session = Depends(get_db)):
    d, p = _page(db, doc_id, page_id)
    if len(d.pages) <= 1:
        raise HTTPException(409, "last page")
    paths = tuple(x for x in (p.file_path, p.thumb_path, p.processed_path) if x)
    d.pages.remove(p)
    db.flush()
    for i, q in enumerate(d.pages):
        q.position = i
    _sync(d)
    db.commit()
    storage.remove(*paths)
    return _out(d, with_text=True)


@router.post("/{doc_id}/ocr", response_model=DocumentOut)
def retry_ocr(doc_id: int, background: BackgroundTasks, db: Session = Depends(get_db)):
    d = _get(db, doc_id)
    for p in d.pages:
        p.ocr_status = "pending"
        background.add_task(run_ocr, p.id)
    _sync(d)
    db.commit()
    return _out(d)


@router.post("/{doc_id}/duplicate", response_model=DocumentOut, status_code=201)
def duplicate_document(doc_id: int, db: Session = Depends(get_db)):
    d = _get(db, doc_id)
    copy = Document(
        user_id=UID, directory_id=d.directory_id, title=_unique_title(db, d.title, d.directory_id),
        tags=d.tags, doc_date=d.doc_date, original_name=d.original_name,
        scan_status=d.scan_status, ocr_text=d.ocr_text, ocr_status=d.ocr_status,
    )
    for p in d.pages:
        f, t, pr = storage.duplicate(p.file_path, p.thumb_path, p.processed_path)
        copy.pages.append(Page(
            user_id=UID, position=p.position, mime=p.mime, file_path=f, thumb_path=t, processed_path=pr,
            corners=p.corners, scan_status=p.scan_status, rev=p.rev, ocr_text=p.ocr_text,
            ocr_boxes=p.ocr_boxes, ocr_status=p.ocr_status,
        ))
    db.add(copy)
    db.commit()
    return _out(copy)


@router.delete("/{doc_id}", status_code=204)
def delete_document(doc_id: int, permanent: bool = False, db: Session = Depends(get_db)):
    """通常はゴミ箱に入れる。permanent=true か、すでにゴミ箱にあるものは完全に消す。"""
    d = _get(db, doc_id)
    if permanent or d.deleted_at is not None:
        _erase(db, d)
    else:
        d.deleted_at = datetime.now(timezone.utc)
    db.commit()


@router.post("/{doc_id}/restore", response_model=DocumentOut)
def restore_document(doc_id: int, db: Session = Depends(get_db)):
    d = _get(db, doc_id)
    if d.directory_id is not None and not db.get(Directory, d.directory_id):
        d.directory_id = None
    d.deleted_at = None
    d.title = _unique_title(db, d.title, d.directory_id, exclude_id=d.id)
    db.commit()
    return _out(d)


def _image_response(p: Page, title: str, download: bool, original: bool) -> FileResponse:
    rel = p.file_path if original or not p.processed_path else p.processed_path
    mime = p.mime if rel == p.file_path else "image/jpeg"
    ext = rel.rsplit(".", 1)[-1]
    return FileResponse(
        config.STORAGE_DIR / rel, media_type=mime,
        filename=f"{title.replace('/', '_')}.{ext}" if download else None,
        content_disposition_type="attachment" if download else "inline",
    )


@router.get("/{doc_id}/file")
def get_file(doc_id: int, download: bool = False, original: bool = False, db: Session = Depends(get_db)):
    d = _get(db, doc_id)
    return _image_response(_first(d), d.title, download, original)


@router.get("/{doc_id}/pages/{page_id}/file")
def get_page_file(doc_id: int, page_id: int, download: bool = False, original: bool = False, db: Session = Depends(get_db)):
    d, p = _page(db, doc_id, page_id)
    title = d.title if len(d.pages) == 1 else f"{d.title}_{p.position + 1}"
    return _image_response(p, title, download, original)


@router.get("/{doc_id}/thumb")
def get_thumb(doc_id: int, db: Session = Depends(get_db)):
    d = _get(db, doc_id)
    return FileResponse(config.STORAGE_DIR / _first(d).thumb_path, media_type="image/jpeg")


@router.get("/{doc_id}/pages/{page_id}/thumb")
def get_page_thumb(doc_id: int, page_id: int, db: Session = Depends(get_db)):
    _, p = _page(db, doc_id, page_id)
    return FileResponse(config.STORAGE_DIR / p.thumb_path, media_type="image/jpeg")


@router.get("/{doc_id}/pdf")
def get_pdf(doc_id: int, db: Session = Depends(get_db)):
    d = _get(db, doc_id)
    data = pdfout.build(list(d.pages))
    name = d.title.replace("/", "_")
    from urllib.parse import quote

    return Response(
        data, media_type="application/pdf",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(name)}.pdf"},
    )
