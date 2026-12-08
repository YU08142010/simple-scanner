import io

from PIL import Image


def png_bytes(color="white"):
    buf = io.BytesIO()
    Image.new("RGB", (800, 1000), color).save(buf, "PNG")
    return buf.getvalue()


def upload(client, name="scan.png", directory_id=None, title=""):
    data = {"title": title}
    if directory_id is not None:
        data["directory_id"] = str(directory_id)
    return client.post("/api/documents", files={"file": (name, png_bytes(), "image/png")}, data=data)


def test_directory_nesting_and_rules(client):
    a = client.post("/api/directories", json={"name": "a"}).json()
    b = client.post("/api/directories", json={"name": "b", "parent_id": a["id"]}).json()
    assert client.post("/api/directories", json={"name": "a"}).status_code == 409
    assert client.post("/api/directories", json={"name": "x/y"}).status_code == 422
    # 自身の子孫への移動は不可
    r = client.patch(f"/api/directories/{a['id']}", json={"move": True, "parent_id": b["id"]})
    assert r.status_code == 422
    r = client.patch(f"/api/directories/{b['id']}", json={"name": "c"})
    assert r.json()["name"] == "c"
    r = client.patch(f"/api/directories/{b['id']}", json={"move": True, "parent_id": None})
    assert r.json()["parent_id"] is None
    # 空でなければ削除不可
    upload(client, directory_id=a["id"])
    assert client.delete(f"/api/directories/{a['id']}").status_code == 409
    assert client.delete(f"/api/directories/{b['id']}").status_code == 204


def test_document_lifecycle(client):
    d = client.post("/api/directories", json={"name": "docs"}).json()
    r = upload(client, directory_id=d["id"], title="領収書")
    assert r.status_code == 201
    doc = r.json()
    assert doc["title"] == "領収書"

    got = client.get(f"/api/documents/{doc['id']}").json()
    assert got["ocr_status"] == "done"
    assert "invoice" in got["ocr_text"]

    assert client.get(f"/api/documents/{doc['id']}/file").status_code == 200
    assert client.get(f"/api/documents/{doc['id']}/thumb").headers["content-type"] == "image/jpeg"
    dl = client.get(f"/api/documents/{doc['id']}/file?download=true")
    assert "attachment" in dl.headers["content-disposition"]

    # 検索(OCR本文・タイトル)とタグ
    assert len(client.get("/api/documents?q=invoice").json()) == 1
    assert len(client.get("/api/documents?q=領収").json()) == 1
    assert client.get("/api/documents?q=zzz").json() == []
    client.patch(f"/api/documents/{doc['id']}", json={"tags": ["tax", "2026", "tax"]})
    assert client.get(f"/api/documents/{doc['id']}").json()["tags"] == ["tax", "2026"]
    assert len(client.get("/api/documents?tag=tax").json()) == 1
    assert client.get("/api/documents?tag=ta").json() == []

    # ディレクトリ絞り込みと移動
    assert len(client.get(f"/api/documents?directory_id={d['id']}").json()) == 1
    client.patch(f"/api/documents/{doc['id']}", json={"move": True, "directory_id": None})
    assert client.get(f"/api/documents?directory_id={d['id']}").json() == []
    assert len(client.get("/api/documents?root=true").json()) == 1

    assert client.delete(f"/api/documents/{doc['id']}").status_code == 204  # ゴミ箱へ
    assert client.get("/api/documents?root=true").json() == []
    assert client.delete(f"/api/documents/{doc['id']}").status_code == 204  # ゴミ箱の中なら完全に消す
    assert client.get(f"/api/documents/{doc['id']}").status_code == 404


def test_rejects_non_image(client):
    r = client.post("/api/documents", files={"file": ("a.txt", b"hello", "text/plain")})
    assert r.status_code == 415


def test_titles_are_unique_per_directory(client):
    t = lambda r: r.json()["title"]
    assert t(upload(client, name="image.png")) == "image"
    assert t(upload(client, name="image.png")) == "image (2)"
    assert t(upload(client, name="image.png")) == "image (3)"
    d = client.post("/api/directories", json={"name": "d"}).json()
    other = upload(client, name="image.png", directory_id=d["id"]).json()
    assert other["title"] == "image"  # 別フォルダなら重複しない

    # 同じ名前への変更は番号が付き、自分自身の名前はそのまま保てる
    r = client.patch(f"/api/documents/{other['id']}", json={"move": True, "directory_id": None})
    assert r.json()["title"] == "image (4)"
    r = client.patch(f"/api/documents/{other['id']}", json={"title": "image (4)"})
    assert r.json()["title"] == "image (4)"
    first = client.get("/api/documents").json()
    ids = {d["title"]: d["id"] for d in first}
    r = client.patch(f"/api/documents/{ids['image (3)']}", json={"title": "image"})
    assert r.json()["title"] == "image (3)"  # image と image (2) は使用済み。自分の元の名前が空く
    assert len({d["title"] for d in client.get("/api/documents?root=true").json()}) == 4


def test_duplicate_document(client, tmp_path):
    a = upload(client, title="memo").json()
    b = client.post(f"/api/documents/{a['id']}/duplicate")
    assert b.status_code == 201
    b = b.json()
    assert b["id"] != a["id"] and b["title"] == "memo (2)"
    # 複製を消しても元の画像は残る
    assert client.delete(f"/api/documents/{b['id']}?permanent=true").status_code == 204
    assert client.get(f"/api/documents/{a['id']}/file").status_code == 200
    assert client.post("/api/documents/9999/duplicate").status_code == 404


def test_trash_restore_and_purge(client):
    from datetime import datetime, timedelta, timezone

    from app.db import SessionLocal
    from app.models import Document
    from app.routes import documents

    a = upload(client, title="memo").json()
    client.delete(f"/api/documents/{a['id']}")
    assert client.get("/api/documents?root=true").json() == []
    assert [d["id"] for d in client.get("/api/documents?trash=true").json()] == [a["id"]]
    assert client.get("/api/documents?q=invoice").json() == []  # 検索にも出ない
    b = upload(client, title="memo").json()  # ゴミ箱の名前は使用済みにならない
    assert b["title"] == "memo"
    r = client.post(f"/api/documents/{a['id']}/restore").json()
    assert r["title"] == "memo (2)" and r["deleted_at"] is None
    # 期限を過ぎたゴミ箱は消える
    client.delete(f"/api/documents/{a['id']}")
    with SessionLocal() as db:
        db.get(Document, a["id"]).deleted_at = datetime.now(timezone.utc) - timedelta(days=31)
        db.commit()
    documents.purge_trash()
    assert client.get(f"/api/documents/{a['id']}").status_code == 404
    assert client.post("/api/documents/trash/empty").status_code == 204


def test_multi_page_document(client):
    doc = upload(client, title="contract").json()
    r = client.post(f"/api/documents/{doc['id']}/pages", files={"file": ("2.png", png_bytes("gray"), "image/png")})
    assert r.status_code == 201
    got = client.get(f"/api/documents/{doc['id']}").json()
    ids = [p["id"] for p in got["pages"]]
    assert len(ids) == 2 and got["ocr_status"] == "done"
    assert client.get(f"/api/documents/{doc['id']}/pages/{ids[1]}/file").status_code == 200
    assert client.get(f"/api/documents/{doc['id']}/pages/{ids[1]}/thumb").status_code == 200
    # 並べ替え
    r = client.post(f"/api/documents/{doc['id']}/pages/order", json={"ids": ids[::-1]}).json()
    assert [p["id"] for p in r["pages"]] == ids[::-1]
    assert client.post(f"/api/documents/{doc['id']}/pages/order", json={"ids": ids[:1]}).status_code == 422
    # 複製は全ページをコピーする
    cp = client.post(f"/api/documents/{doc['id']}/duplicate").json()
    assert len(cp["pages"]) == 2 and not set(p["id"] for p in cp["pages"]) & set(ids)
    # PDF(検索用の文字を重ねる)
    pdf = client.get(f"/api/documents/{doc['id']}/pdf")
    assert pdf.status_code == 200 and pdf.content.startswith(b"%PDF") and pdf.content.count(b"/Type /Page\n") >= 2
    # ページ削除。最後の1ページは消せない
    r = client.delete(f"/api/documents/{doc['id']}/pages/{ids[0]}").json()
    assert len(r["pages"]) == 1 and r["pages"][0]["position"] == 0
    assert client.delete(f"/api/documents/{doc['id']}/pages/{ids[1]}").status_code == 409


def test_rotate_page_swaps_dimensions(client):
    import io as _io

    from PIL import Image as _I

    doc = upload(client, title="r").json()
    pid = doc["pages"][0]["id"]
    before = _I.open(_io.BytesIO(client.get(f"/api/documents/{doc['id']}/pages/{pid}/file?original=true").content)).size
    r = client.post(f"/api/documents/{doc['id']}/pages/{pid}/rotate", json={"degrees": 90})
    assert r.status_code == 200
    after = _I.open(_io.BytesIO(client.get(f"/api/documents/{doc['id']}/pages/{pid}/file?original=true").content)).size
    assert after == before[::-1]
    assert client.post(f"/api/documents/{doc['id']}/pages/{pid}/rotate", json={"degrees": 45}).status_code == 422


def test_search_snippet_and_suggestions(client, monkeypatch):
    from app import ocr

    text = "請求書\n発行日 2026年3月5日\n合計 12,000円 の請求です"
    monkeypatch.setattr(ocr, "extract", lambda path: (text, []))
    d = upload(client, title="x").json()
    hit = client.get("/api/documents?q=合計").json()[0]
    assert "合計 12,000円" in hit["snippet"]
    got = client.get(f"/api/documents/{d['id']}").json()
    assert got["suggest"]["title"] == "請求書" and got["suggest"]["date"] == "2026-03-05"


def test_legacy_documents_get_a_page(client):
    from app.db import SessionLocal, migrate_pages
    from app.models import Document, Page
    from sqlalchemy import select

    with SessionLocal() as db:
        db.add(Document(user_id=1, title="old", file_path="originals/aa/x.jpg", thumb_path="thumbs/aa/x.jpg"))
        db.commit()
    migrate_pages()
    migrate_pages()  # 2回目は増えない
    with SessionLocal() as db:
        assert len(db.scalars(select(Page)).all()) == 1
