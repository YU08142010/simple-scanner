import os
import tempfile

_tmp = tempfile.mkdtemp()
os.environ["DATABASE_URL"] = f"sqlite:///{_tmp}/test.db"
os.environ["UPDATE_CHECK"] = "0"
os.environ["STORAGE_DIR"] = f"{_tmp}/files"

import pytest
from fastapi.testclient import TestClient

from app import ocr
from app.db import Base, engine
from app.main import app


@pytest.fixture(autouse=True)
def fake_ocr(monkeypatch):
    monkeypatch.setattr(ocr, "extract", lambda path: ("請求書 invoice 12345", [["請求書", 0.1, 0.1, 0.3, 0.15]]))


@pytest.fixture()
def client():
    Base.metadata.drop_all(engine)
    with TestClient(app) as c:
        yield c
