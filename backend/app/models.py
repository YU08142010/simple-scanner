from datetime import date, datetime, timezone

from sqlalchemy import Boolean, Date, DateTime, ForeignKey, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .db import Base


def _now() -> datetime:
    return datetime.now(timezone.utc)


class Directory(Base):
    __tablename__ = "directories"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(Integer, index=True)
    parent_id: Mapped[int | None] = mapped_column(ForeignKey("directories.id"), nullable=True, index=True)
    name: Mapped[str] = mapped_column(String(255))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class Document(Base):
    __tablename__ = "documents"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(Integer, index=True)
    capture_group: Mapped[str | None] = mapped_column(String(80), nullable=True)
    directory_id: Mapped[int | None] = mapped_column(ForeignKey("directories.id"), nullable=True, index=True)
    title: Mapped[str] = mapped_column(String(255))
    tags: Mapped[str] = mapped_column(String(1000), default="")
    doc_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    due_date: Mapped[date | None] = mapped_column(Date, nullable=True)  # 期限(支払い・更新など)
    original_name: Mapped[str] = mapped_column(String(255), default="")
    mime: Mapped[str] = mapped_column(String(100), default="image/jpeg")
    # 旧版の列(1書類1画像だった頃)。今は Page を使う。起動時の移行でだけ読む
    file_path: Mapped[str] = mapped_column(String(500), default="")
    thumb_path: Mapped[str] = mapped_column(String(500), default="")
    processed_path: Mapped[str | None] = mapped_column(String(500), nullable=True)
    corners: Mapped[str | None] = mapped_column(String(500), nullable=True)
    scan_status: Mapped[str] = mapped_column(String(20), default="pending")
    rev: Mapped[int] = mapped_column(Integer, default=0)
    ocr_text: Mapped[str] = mapped_column(Text, default="")
    ocr_status: Mapped[str] = mapped_column(String(20), default="pending")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True, index=True)
    pages: Mapped[list["Page"]] = relationship(
        back_populates="document", order_by="Page.position", cascade="all, delete-orphan"
    )


class Page(Base):
    """書類の1ページ。画像と、その補正・OCRの状態を持つ。"""

    __tablename__ = "pages"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(Integer, index=True)
    upload_id: Mapped[str | None] = mapped_column(String(80), nullable=True)
    document_id: Mapped[int] = mapped_column(ForeignKey("documents.id"), index=True)
    position: Mapped[int] = mapped_column(Integer, default=0)
    mime: Mapped[str] = mapped_column(String(100), default="image/jpeg")
    file_path: Mapped[str] = mapped_column(String(500))
    thumb_path: Mapped[str] = mapped_column(String(500))
    processed_path: Mapped[str | None] = mapped_column(String(500), nullable=True)
    corners: Mapped[str | None] = mapped_column(String(500), nullable=True)
    scan_status: Mapped[str] = mapped_column(String(20), default="pending")
    rev: Mapped[int] = mapped_column(Integer, default=0)
    ocr_text: Mapped[str] = mapped_column(Text, default="")
    ocr_boxes: Mapped[str] = mapped_column(Text, default="")  # [[文字, x0, y0, x1, y1], ...](0〜1)
    ocr_status: Mapped[str] = mapped_column(String(20), default="pending")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    document: Mapped[Document] = relationship(back_populates="pages")


class AiSetting(Base):
    """AI 機能の設定。キーはサービスごとに data(JSON)に持つ。"""

    __tablename__ = "ai_settings"

    user_id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=False)
    enabled: Mapped[bool] = mapped_column(Boolean, default=False)
    provider: Mapped[str] = mapped_column(String(20), default="claude")
    data: Mapped[str] = mapped_column(Text, default="{}")  # {サービス: {key, model, models}}
