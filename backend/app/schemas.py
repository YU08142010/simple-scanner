from datetime import date, datetime

from pydantic import BaseModel, ConfigDict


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
    created_at: datetime
    ocr_text: str = ""
