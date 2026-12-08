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
    directory_id: int | None = None
    move: bool = False  # directory_id を変更する場合は true


class DocumentOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    directory_id: int | None
    title: str
    tags: list[str]
    doc_date: date | None
    original_name: str
    ocr_status: str
    scan_status: str
    has_processed: bool
    corners: list[list[float]] | None
    rev: int
    created_at: datetime
    ocr_text: str = ""


class ScanIn(BaseModel):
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
