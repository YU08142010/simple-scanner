import datetime as dt
from datetime import date, datetime

from pydantic import BaseModel, ConfigDict, Field, field_validator


class DirectoryIn(BaseModel):
    name: str
    parent_id: int | None = None


class DirectoryPatch(BaseModel):
    name: str | None = None
    parent_id: int | None = None
    move: bool = False  # parent_id を変更する場合は true


class DirectoryOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    parent_id: int | None
    name: str


class DocumentPatch(BaseModel):
    title: str | None = None
    tags: list[str] | None = None
    doc_date: date | None = None
    clear_date: bool = False
    due_date: date | None = None
    clear_due: bool = False
    directory_id: int | None = None
    move: bool = False  # directory_id を変更する場合は true


class PageOut(BaseModel):
    id: int
    position: int
    rev: int
    has_processed: bool
    corners: list[list[float]] | None
    scan_status: str
    ocr_status: str


class Suggest(BaseModel):
    title: str | None = None
    date: dt.date | None = None
    due: dt.date | None = None
    tags: list[str] = []


class DocumentOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    directory_id: int | None
    title: str
    tags: list[str]
    doc_date: date | None
    due_date: date | None = None
    original_name: str
    ocr_status: str
    scan_status: str
    rev: int
    created_at: datetime
    deleted_at: datetime | None = None
    pages: list[PageOut] = []
    ocr_text: str = ""
    snippet: str = ""
    suggest: Suggest | None = None


class PageOrder(BaseModel):
    ids: list[int]


class RotateIn(BaseModel):
    degrees: int  # 90 / -90 / 180


class ScanIn(BaseModel):
    source: str = "original"  # original: 元画像の四隅から作り直す / processed: 補正済みの画像をさらに切り取る
    corners: list[list[float]] | None = None  # None なら自動検出
    saturation: float | None = Field(None, ge=0, le=1)  # None なら既定値
    contrast: float | None = Field(None, ge=0, le=1)

    @field_validator("corners")
    @classmethod
    def _check(cls, v):
        if v is None:
            return v
        if len(v) != 4 or any(len(p) != 2 or not all(0.0 <= x <= 1.0 for x in p) for p in v):
            raise ValueError("corners must be 4 points within 0..1")
        return v


class MergeIn(BaseModel):
    ids: list[int]  # 結合する書類(この順にページが並ぶ)


class SplitIn(BaseModel):
    page_ids: list[int]  # 別の書類に抜き出すページ
