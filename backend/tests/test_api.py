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


def test_merge_documents(client):
    a = upload(client, title="A").json()
    b = upload(client, title="B").json()
    client.post(f"/api/documents/{b['id']}/pages", files={"file": ("p.png", png_bytes(), "image/png")})
    client.patch(f"/api/documents/{a['id']}", json={"tags": ["x"]})
    client.patch(f"/api/documents/{b['id']}", json={"tags": ["y", "x"]})
    assert client.post("/api/documents/merge", json={"ids": [a["id"]]}).status_code == 422
    r = client.post("/api/documents/merge", json={"ids": [a["id"], b["id"]]})
    assert r.status_code == 201
    m = r.json()
    assert m["title"] == "A"
    assert len(m["pages"]) == 3
    assert m["tags"] == ["x", "y"]
    # 元の書類はゴミ箱に入り、戻せる
    assert [d["id"] for d in client.get("/api/documents").json()] == [m["id"]]
    assert {d["id"] for d in client.get("/api/documents", params={"trash": True}).json()} == {a["id"], b["id"]}
    assert client.get(f"/api/documents/{m['id']}/pages/{m['pages'][0]['id']}/file").status_code == 200


def test_split_document(client):
    d = upload(client, title="Doc").json()
    for _ in range(2):
        client.post(f"/api/documents/{d['id']}/pages", files={"file": ("p.png", png_bytes(), "image/png")})
    d = client.get(f"/api/documents/{d['id']}").json()
    ids = [p["id"] for p in d["pages"]]
    assert client.post(f"/api/documents/{d['id']}/split", json={"page_ids": ids}).status_code == 409
    assert client.post(f"/api/documents/{d['id']}/split", json={"page_ids": [9999]}).status_code == 422
    r = client.post(f"/api/documents/{d['id']}/split", json={"page_ids": [ids[0], ids[2]]})
    assert r.status_code == 201
    new = r.json()
    assert [p["id"] for p in new["pages"]] == [ids[0], ids[2]]
    assert new["title"] == "Doc (2)"
    rest = client.get(f"/api/documents/{d['id']}").json()
    assert [p["id"] for p in rest["pages"]] == [ids[1]]
    assert client.get(f"/api/documents/{new['id']}/pages/{ids[0]}/file").status_code == 200


def test_suggest_tags_and_due():
    from datetime import date

    from app.routes.documents import _due, _suggest

    text = "領収書\nご請求金額 税込 1,000円\nお支払期限 2027年3月5日\n"
    s = _suggest(text, {"家"}, ["請求書"])
    assert "領収書" in s.tags and "請求書" not in s.tags
    assert s.due == date(2027, 3, 5)
    assert _due("締切: 12月25日", date(2026, 12, 9)) == date(2026, 12, 25)
    assert _due("締切: 1月5日", date(2026, 12, 9)) == date(2027, 1, 5)  # 年がなければ直近の日付
    assert _due("ただの文章", date(2026, 12, 9)) is None
    assert "家" in _suggest("うちの家の書類", {"家"}).tags


def test_due_date_and_list(client):
    a = upload(client, title="A").json()
    b = upload(client, title="B").json()
    client.patch(f"/api/documents/{a['id']}", json={"due_date": "2027-01-10"})
    client.patch(f"/api/documents/{b['id']}", json={"due_date": "2027-01-05"})
    r = client.get("/api/documents", params={"due": True}).json()
    assert [d["title"] for d in r] == ["B", "A"]
    assert r[0]["due_date"] == "2027-01-05"
    client.patch(f"/api/documents/{b['id']}", json={"clear_due": True})
    assert [d["title"] for d in client.get("/api/documents", params={"due": True}).json()] == ["A"]


def test_storage_info(client):
    upload(client)
    r = client.get("/api/storage").json()
    assert r["documents"] == 1 and r["images_bytes"] > 0 and r["disk_total"] >= r["disk_used"]


def test_retried_shots_and_resumed_multi_page_capture(client):
    def send(upload_id, group=None, target=None):
        data = {"upload_id": upload_id}
        if group:
            data["capture_group"] = group
        path = "/api/documents" + (f"/{target}/pages" if target else "")
        response = client.post(path, files={"file": ("p.png", png_bytes(), "image/png")}, data=data)
        assert response.status_code == 201
        return response.json()

    first = send("shot1", "batch")
    assert send("shot1", "batch")["id"] == first["id"]
    second = send("shot2", "batch")
    assert second["id"] == first["id"] and len(second["pages"]) == 2
    assert len(send("shot2", "batch")["pages"]) == 2
    for _ in range(2):
        assert len(send("shot3", target=first["id"])["pages"]) == 3
    assert len(client.get("/api/documents").json()) == 1
    assert send("shot4", "another")["id"] != first["id"]


def test_upgrade_existing_upload_tables(monkeypatch):
    from sqlalchemy import create_engine, inspect
    from app import db

    existing = create_engine("sqlite://")
    monkeypatch.setattr(db, "engine", existing)
    with existing.begin() as conn:
        for table in ["documents", "pages"]:
            conn.exec_driver_sql(f"CREATE TABLE {table} (id INTEGER PRIMARY KEY, user_id INTEGER)")
            conn.exec_driver_sql(f"INSERT INTO {table} VALUES (1, 1), (2, 1)")
    db.ensure_columns()
    db.ensure_columns()
    for table, field in [("documents", "capture_group"), ("pages", "upload_id")]:
        assert any(i["unique"] and i["column_names"] == ["user_id", field]
                   for i in inspect(existing).get_indexes(table))
        with existing.connect() as conn:
            assert conn.exec_driver_sql(f"SELECT count(*) FROM {table} WHERE {field} IS NULL").scalar() == 2
