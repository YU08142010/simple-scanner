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

    assert client.delete(f"/api/documents/{doc['id']}").status_code == 204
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
    assert client.delete(f"/api/documents/{b['id']}").status_code == 204
    assert client.get(f"/api/documents/{a['id']}/file").status_code == 200
    assert client.post("/api/documents/9999/duplicate").status_code == 404
