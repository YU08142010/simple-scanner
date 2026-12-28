import json
import re
from datetime import date, datetime, timedelta, timezone

from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, Response
from PIL import UnidentifiedImageError
from sqlalchemy import or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, object_session

from .. import config, events, ocr, pdfout, scan, storage
from ..db import SessionLocal, get_db
from ..models import Directory, Document, Page
from ..schemas import DocumentOut, DocumentPatch, MergeIn, PageOrder, PageOut, RotateIn, ScanIn, SplitIn, Suggest

router = APIRouter(prefix="/documents", tags=["documents"])
UID = config.DEFAULT_USER_ID
_DATE = re.compile(r"((?:19|20)\d{2})\s*[年/.\-]\s*(\d{1,2})\s*[月/.\-]\s*(\d{1,2})")


_DUE = re.compile(
    r"(?:期限|期日|締切|締め切り|納期|有効期限|支払期限|お支払い?期日|有効期間)[^\d]{0,12}"
    r"(?:((?:19|20)\d{2})\s*[年/.\-]\s*)?(\d{1,2})\s*[月/.\-]\s*(\d{1,2})"
)

# タグの候補を作るためのキーワード表(タグ名: 文字に含まれる語)
_TAG_WORDS = {
    "領収書": ["領収書", "領収証", "レシート", "税込", "お預り", "お釣り"],
    "請求書": ["請求書", "請求金額", "お支払期限", "振込先"],
    "契約書": ["契約書", "契約者", "甲", "乙", "本契約"],
    "医療": ["診察", "処方", "診療", "病院", "薬局", "検査"],
    "保険": ["保険", "保険料", "被保険者", "保険証"],
    "学校": ["学校", "授業", "試験", "成績", "時間割", "プリント"],
    "税金": ["税", "確定申告", "源泉徴収", "納税"],
    "給与": ["給与", "賞与", "給料", "明細"],
    "取扱説明書": ["取扱説明書", "保証書", "使用上の注意"],
}


def _due(text: str, today: date | None = None) -> date | None:
    """「期限」「締切」などの近くにある日付を探す。年がなければ直近のその日付とする。"""
    today = today or date.today()
    for m in _DUE.finditer(text):
        mo, dy = int(m[2]), int(m[3])
        try:
            if m[1]:
                return date(int(m[1]), mo, dy)
            d = date(today.year, mo, dy)
            return d if (today - d).days <= 60 else date(today.year + 1, mo, dy)
        except ValueError:
            continue
    return None


def _tag_candidates(text: str, known: set[str]) -> list[str]:
    """文字に含まれる語から、タグの候補(多い順に最大3つ)を作る。すでに使っているタグが文字にあれば、それも候補にする。"""
    flat = "".join(text.split())
    score = {tag: sum(flat.count(w) for w in words) for tag, words in _TAG_WORDS.items()}
    for tag in known:
        if tag and tag in flat:
            score[tag] = score.get(tag, 0) + 3
    return [t for t, n in sorted(score.items(), key=lambda x: -x[1]) if n > 0][:3]


def _suggest(text: str, known: set[str] | None = None, have: list[str] | None = None) -> Suggest:
    """OCRの文字から、タイトル・日付・期限・タグの候補を作る。"""
    title = next((ln.strip()[:40] for ln in text.splitlines() if len(ln.strip()) >= 2 and not ln.strip().isdigit()), None)
    found = None
    for m in _DATE.finditer(text):
        try:
            found = date(int(m[1]), int(m[2]), int(m[3]))
            break
        except ValueError:
            continue
    tags = [t for t in _tag_candidates(text, known or set()) if t not in (have or [])]
    return Suggest(title=title, date=found, due=_due(text), tags=tags)


def _known_tags(d: Document) -> set[str]:
    db = object_session(d)
    if db is None:
        return set()
    rows = db.scalars(select(Document.tags).where(Document.user_id == UID, Document.deleted_at.is_(None))).all()
    return {t for r in rows for t in r.split(",") if t}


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
        tags=[t for t in d.tags.split(",") if t], doc_date=d.doc_date, due_date=d.due_date,
        original_name=d.original_name, ocr_status=d.ocr_status, scan_status=d.scan_status,
        rev=d.rev, created_at=d.created_at, deleted_at=d.deleted_at,
        pages=[_page_out(p) for p in d.pages],
        ocr_text=d.ocr_text if with_text else "",
        snippet=_snippet(d.ocr_text, q) if q else "",
        suggest=_suggest(d.ocr_text, _known_tags(d), [t for t in d.tags.split(",") if t]) if with_text and d.ocr_text else None,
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
    refine_camera: bool = False,
) -> None:
    """原本(または補正済み画像)から補正済み画像を作り直す(DBのコミットは呼び出し側)。"""
    sat, con = _strength(saturation, contrast)
    if source == "processed" and p.processed_path:
        # 補正済み(向き・角度・色が整った)画像の全体から、さらに切り取る。色の補正は重ねてかけない
        full = [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]]
        out = scan.warp(scan.load_bgr(str(config.STORAGE_DIR / p.processed_path)), corners or full)
    else:
        used, out = scan.process(str(config.STORAGE_DIR / p.file_path), corners, sat, con, refine_camera=refine_camera)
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
            apply_scan(p, corners, saturation, contrast, refine_camera=True)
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


def _uploaded(db: Session, upload_id: str | None) -> Document | None:
    if not upload_id:
        return None
    return db.scalar(select(Document).join(Page).where(Page.user_id == UID, Page.upload_id == upload_id))


async def _save_shot(db: Session, background: BackgroundTasks, file: UploadFile,
                     doc: Document, given: ScanIn, upload_id: str | None):
    file_rel, thumb_rel, mime = await _read_image(file)
    page = Page(user_id=UID, position=len(doc.pages), mime=mime, file_path=file_rel,
                thumb_path=thumb_rel, upload_id=upload_id)
    doc.pages.append(page)
    if doc.id is not None:
        _sync(doc)
    db.add(doc)
    try:
        db.commit()
    except IntegrityError:
        # 別タブが先に同じ画像を保存した場合は、その結果を返す。
        db.rollback()
        storage.remove(file_rel, thumb_rel)
        saved = _uploaded(db, upload_id)
        if saved:
            return _out(saved)
        raise HTTPException(409, "upload conflict")
    background.add_task(run_pipeline, page.id, given.corners, given.saturation, given.contrast)
    return _out(doc)


@router.post("", response_model=DocumentOut, status_code=201)
async def upload(
    background: BackgroundTasks,
    file: UploadFile = File(...),
    directory_id: int | None = Form(None),
    title: str = Form(""),
    corners: str | None = Form(None),
    saturation: float | None = Form(None),
    contrast: float | None = Form(None),
    upload_id: str | None = Form(None, min_length=1, max_length=80),
    capture_group: str | None = Form(None, min_length=1, max_length=80),
    db: Session = Depends(get_db),
):
    saved = _uploaded(db, upload_id)
    if saved:
        return _out(saved)
    given = _scan_params(corners, saturation, contrast)
    if capture_group:
        existing = db.scalar(select(Document).where(Document.user_id == UID, Document.capture_group == capture_group))
        if existing:
            if existing.deleted_at:
                raise HTTPException(409, "document in trash")
            return await _save_shot(db, background, file, existing, given, upload_id)
    if directory_id is not None:
        dr = db.get(Directory, directory_id)
        if not dr or dr.user_id != UID:
            raise HTTPException(404, "directory not found")
    name = file.filename or ""
    doc = Document(
        user_id=UID, directory_id=directory_id, capture_group=capture_group,
        title=_unique_title(db, title.strip() or name.rsplit(".", 1)[0] or "untitled", directory_id),
        original_name=name, doc_date=date.today(),
    )
    return await _save_shot(db, background, file, doc, given, upload_id)


@router.post("/{doc_id}/pages", response_model=DocumentOut, status_code=201)
async def add_page(
    doc_id: int,
    background: BackgroundTasks,
    file: UploadFile = File(...),
    corners: str | None = Form(None),
    saturation: float | None = Form(None),
    contrast: float | None = Form(None),
    upload_id: str | None = Form(None, min_length=1, max_length=80),
    db: Session = Depends(get_db),
):
    saved = _uploaded(db, upload_id)
    if saved:
        return _out(saved)
    d = _get(db, doc_id)
    if d.deleted_at:
        raise HTTPException(409, "document in trash")
    given = _scan_params(corners, saturation, contrast)
    return await _save_shot(db, background, file, d, given, upload_id)


@router.get("", response_model=list[DocumentOut])
def list_documents(
    directory_id: int | None = None,
    root: bool = False,
    q: str | None = None,
    tag: str | None = None,
    trash: bool = False,
    due: bool = False,
    db: Session = Depends(get_db),
):
    stmt = select(Document).where(Document.user_id == UID)
    if trash:
        stmt = stmt.where(Document.deleted_at.is_not(None))
    else:
        stmt = stmt.where(Document.deleted_at.is_(None))
        if due:
            stmt = stmt.where(Document.due_date.is_not(None))
        elif directory_id is not None:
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
    if due and not trash:
        stmt = stmt.order_by(Document.due_date.asc(), Document.id.desc())
    else:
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
    if body.clear_due:
        d.due_date = None
    elif body.due_date is not None:
        d.due_date = body.due_date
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


@router.post("/merge", response_model=DocumentOut, status_code=201)
def merge_documents(body: MergeIn, db: Session = Depends(get_db)):
    """複数の書類を1つにまとめる。画像はコピーして新しい書類を作り、元の書類はゴミ箱に入れる(戻せる)。"""
    if len(set(body.ids)) < 2:
        raise HTTPException(422, "need at least two documents")
    docs = [_get(db, i) for i in dict.fromkeys(body.ids)]
    first = docs[0]
    tags = _tags([t for d in docs for t in d.tags.split(",")])
    now = datetime.now(timezone.utc)
    merged = Document(
        user_id=UID, directory_id=first.directory_id, title="", tags=tags, doc_date=first.doc_date,
        due_date=next((d.due_date for d in docs if d.due_date), None), original_name=first.original_name,
    )
    pos = 0
    for d in docs:
        for p in d.pages:
            f, t, pr = storage.duplicate(p.file_path, p.thumb_path, p.processed_path)
            merged.pages.append(Page(
                user_id=UID, position=pos, mime=p.mime, file_path=f, thumb_path=t, processed_path=pr,
                corners=p.corners, scan_status=p.scan_status, rev=p.rev, ocr_text=p.ocr_text,
                ocr_boxes=p.ocr_boxes, ocr_status=p.ocr_status,
            ))
            pos += 1
        d.deleted_at = now
    db.flush()  # 元の書類をゴミ箱に入れてから、重複しないタイトルを決める
    merged.title = _unique_title(db, first.title, first.directory_id)
    db.add(merged)
    db.flush()
    _sync(merged)
    db.commit()
    return _out(merged, with_text=True)


@router.post("/{doc_id}/split", response_model=DocumentOut, status_code=201)
def split_document(doc_id: int, body: SplitIn, db: Session = Depends(get_db)):
    """選んだページを、別の書類として抜き出す(画像は移すだけで、コピーしない)。"""
    d = _get(db, doc_id)
    picked = [p for p in d.pages if p.id in set(body.page_ids)]
    if not picked or len(picked) != len(set(body.page_ids)):
        raise HTTPException(422, "unknown pages")
    if len(picked) >= len(d.pages):
        raise HTTPException(409, "cannot take every page")
    new = Document(
        user_id=UID, directory_id=d.directory_id, title="", tags=d.tags, doc_date=d.doc_date,
        due_date=d.due_date, original_name=d.original_name,
    )
    db.add(new)
    db.flush()
    new.title = _unique_title(db, d.title, d.directory_id, exclude_id=new.id)
    for i, p in enumerate(picked):
        p.document_id, p.position = new.id, i
    rest = [p for p in d.pages if p not in picked]
    for i, p in enumerate(rest):
        p.position = i
    db.flush()
    db.expire(d, ["pages"])
    db.expire(new, ["pages"])
    _sync(d)
    _sync(new)
    db.commit()
    return _out(new, with_text=True)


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
