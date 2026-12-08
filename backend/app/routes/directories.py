from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import config
from ..db import get_db
from ..models import Directory, Document
from ..schemas import DirectoryIn, DirectoryOut, DirectoryPatch

router = APIRouter(prefix="/directories", tags=["directories"])
UID = config.DEFAULT_USER_ID


def _get(db: Session, dir_id: int) -> Directory:
    d = db.get(Directory, dir_id)
    if not d or d.user_id != UID:
        raise HTTPException(404, "directory not found")
    return d


def _check_parent(db: Session, parent_id: int | None) -> None:
    if parent_id is not None:
        _get(db, parent_id)


def _unique(db: Session, name: str, parent_id: int | None, exclude: int | None = None) -> None:
    q = select(Directory.id).where(
        Directory.user_id == UID, Directory.parent_id == parent_id, Directory.name == name
    )
    if exclude is not None:
        q = q.where(Directory.id != exclude)
    if db.scalar(q) is not None:
        raise HTTPException(409, "name already exists")


def _clean(name: str) -> str:
    name = name.strip()
    if not name or "/" in name:
        raise HTTPException(422, "invalid name")
    return name


@router.get("", response_model=list[DirectoryOut])
def list_directories(db: Session = Depends(get_db)):
    return db.scalars(select(Directory).where(Directory.user_id == UID).order_by(Directory.name)).all()


@router.post("", response_model=DirectoryOut, status_code=201)
def create_directory(body: DirectoryIn, db: Session = Depends(get_db)):
    name = _clean(body.name)
    _check_parent(db, body.parent_id)
    _unique(db, name, body.parent_id)
    d = Directory(user_id=UID, parent_id=body.parent_id, name=name)
    db.add(d)
    db.commit()
    return d


@router.patch("/{dir_id}", response_model=DirectoryOut)
def update_directory(dir_id: int, body: DirectoryPatch, db: Session = Depends(get_db)):
    d = _get(db, dir_id)
    name = _clean(body.name) if body.name is not None else d.name
    parent_id = body.parent_id if body.move else d.parent_id
    if body.move:
        _check_parent(db, parent_id)
        cur = parent_id
        while cur is not None:  # 自身または子孫への移動を禁止
            if cur == d.id:
                raise HTTPException(422, "cannot move into itself")
            cur = db.get(Directory, cur).parent_id
    _unique(db, name, parent_id, exclude=d.id)
    d.name, d.parent_id = name, parent_id
    db.commit()
    return d


@router.delete("/{dir_id}", status_code=204)
def delete_directory(dir_id: int, db: Session = Depends(get_db)):
    d = _get(db, dir_id)
    has_child = db.scalar(select(Directory.id).where(Directory.parent_id == d.id).limit(1))
    has_doc = db.scalar(select(Document.id).where(Document.directory_id == d.id, Document.deleted_at.is_(None)).limit(1))
    if has_child or has_doc:
        raise HTTPException(409, "directory is not empty")
    for t in db.scalars(select(Document).where(Document.directory_id == d.id)).all():  # ゴミ箱の中身は一番上に戻す
        t.directory_id = None
    db.delete(d)
    db.commit()
