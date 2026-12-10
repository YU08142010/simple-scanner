"""AI 機能のテスト。各社の API は、providers._send を差し替えてまねる。"""
import json

import pytest

from app.ai import providers
from test_api import upload

MODELS = {
    "claude": {"data": [{"id": "claude-opus-5-5"}, {"id": "claude-haiku-5-5"}]},
    "openai": {"data": [{"id": "gpt-5"}, {"id": "gpt-5.2"}, {"id": "gpt-5-audio"}, {"id": "dall-e-3"}]},
    "gemini": {"models": [{"name": "models/gemini-flash-latest", "supportedGenerationMethods": ["generateContent"]}]},
}


class Fake:
    """AI の返事を、順番に返す。"""

    def __init__(self, provider="claude"):
        self.provider = provider
        self.replies: list = []
        self.requests: list[dict] = []

    def __call__(self, method, url, headers, body=None):
        if method == "GET":
            if "bad" in str(headers):
                raise providers.AIError("401: invalid key")
            return MODELS[self.provider]
        self.requests.append(json.loads(json.dumps(body)))
        return self.replies.pop(0)


def claude_calls(*calls):
    return {
        "stop_reason": "tool_use",
        "content": [
            {"type": "thinking", "thinking": "", "signature": "sig"},
            *({"type": "tool_use", "id": f"t{i}", "name": n, "input": a} for i, (n, a) in enumerate(calls)),
        ],
    }


def claude_text(text):
    return {"stop_reason": "end_turn", "content": [{"type": "text", "text": text}]}


@pytest.fixture
def ai(client, monkeypatch):
    fake = Fake()
    monkeypatch.setattr(providers, "_send", fake)
    client.patch("/api/ai/config", json={"enabled": True})
    assert client.put("/api/ai/key", json={"provider": "claude", "key": "sk-test"}).status_code == 200
    return fake


def test_key_setup_reveal_delete(client, monkeypatch):
    monkeypatch.setattr(providers, "_send", Fake())
    assert client.get("/api/ai/config").json()["ready"] is False
    client.patch("/api/ai/config", json={"enabled": True})
    r = client.put("/api/ai/key", json={"provider": "claude", "key": "bad"})
    assert r.status_code == 400 and "invalid key" in r.json()["detail"]
    assert client.get("/api/ai/key/claude").status_code == 404  # 認証に失敗したキーは保存しない
    c = client.put("/api/ai/key", json={"provider": "claude", "key": " sk-test "}).json()
    assert c["ready"] and c["model"] == "claude-opus-5-5"
    assert "sk-test" not in json.dumps(c)
    assert client.get("/api/ai/key/claude").json()["key"] == "sk-test"
    assert client.patch("/api/ai/config", json={"model": "claude-haiku-5-5"}).json()["model"] == "claude-haiku-5-5"
    assert client.patch("/api/ai/config", json={"model": "nope"}).status_code == 422
    assert client.delete("/api/ai/key/claude").json()["ready"] is False


def test_changes_wait_for_approval_then_run_in_order(client, ai):
    doc = upload(client, title="レシート").json()
    ai.replies = [
        claude_calls(("search_documents", {"query": "レシート"})),
        claude_calls(("create_folder", {"name": "経費"})),
        claude_calls(
            ("move_document", {"document_id": str(doc["id"]), "folder_id": "new:1"}),
            ("rename_document", {"document_id": str(doc["id"]), "title": "電気料金"}),
        ),
        claude_text("まとめました"),
    ]
    r = client.post("/api/ai/chat", json={"message": "レシートを経費にまとめて"}).json()
    assert [p["tool"] for p in r["plan"]] == ["create_folder", "move_document", "rename_document"]
    assert r["plan"][1]["label"] == "「レシート」を「経費」へ移動"
    # 承認前は何も変わらない
    assert client.get("/api/directories").json() == []
    assert client.get(f"/api/documents/{doc['id']}").json()["title"] == "レシート"

    done = client.post("/api/ai/execute", json={"plan": r["plan"]}).json()
    assert [x["status"] for x in done["results"]] == ["done", "done", "done"]
    folder = client.get("/api/directories").json()[0]
    after = client.get(f"/api/documents/{doc['id']}").json()
    assert (after["title"], after["directory_id"]) == ("電気料金", folder["id"])
    assert f"new:1 is now id {folder['id']}" in done["note"]


def test_context_is_kept_between_requests(client, ai):
    doc = upload(client, title="A").json()
    ai.replies = [claude_calls(("get_document", {"document_id": str(doc["id"])})), claude_text("A です")]
    first = client.post("/api/ai/chat", json={"message": "Aを見て"}).json()
    ai.replies = [claude_calls(("trash_document", {"document_id": str(doc["id"])})), claude_text("削除します")]
    client.post("/api/ai/chat", json={"message": "それを削除して", "history": first["history"], "note": "cancelled"})
    sent = json.dumps(ai.requests[2]["messages"], ensure_ascii=False)
    assert "Aを見て" in sent and "A です" in sent and "それを削除して" in sent and "cancelled" in sent
    # 思考ブロックとツールの結果も、そのまま渡る
    assert ai.requests[2]["messages"][: len(first["history"])] == first["history"]
    assert "signature" in sent and "tool_result" in sent


def test_unknown_document_is_not_planned(client, ai):
    ai.replies = [claude_calls(("trash_document", {"document_id": "999"})), claude_text("見つかりません")]
    r = client.post("/api/ai/chat", json={"message": "消して"}).json()
    assert r["plan"] == []
    assert "not found" in json.dumps(ai.requests[1]["messages"])


def test_execution_stops_at_failure_and_never_erases(client, ai):
    a = upload(client, title="a").json()
    b = upload(client, title="b").json()
    client.delete(f"/api/documents/{a['id']}")  # a はゴミ箱
    plan = [
        {"tool": "trash_document", "args": {"document_id": str(a["id"])}, "label": "1"},
        {"tool": "trash_document", "args": {"document_id": str(b["id"])}, "label": "2"},
    ]
    r = client.post("/api/ai/execute", json={"plan": plan}).json()["results"]
    assert [x["status"] for x in r] == ["failed", "skipped"]
    assert client.get(f"/api/documents/{a['id']}").status_code == 200  # 完全には消えない
    assert client.get(f"/api/documents/{b['id']}").json()["deleted_at"] is None


def test_view_page_sends_image(client, ai):
    doc = upload(client).json()
    ai.replies = [claude_calls(("view_page", {"document_id": str(doc["id"])})), claude_text("白紙です")]
    client.post("/api/ai/chat", json={"message": "見て"})
    assert '"media_type": "image/jpeg"' in json.dumps(ai.requests[1]["messages"])


def test_endless_tool_use_is_stopped(client, ai):
    ai.replies = [claude_calls(("list_folders", {})) for _ in range(20)]
    assert client.post("/api/ai/chat", json={"message": "x"}).status_code == 502
    assert len(ai.requests) == 15


@pytest.mark.parametrize("provider", ["openai", "gemini"])
def test_other_providers_tool_loop(client, monkeypatch, provider):
    fake = Fake(provider)
    monkeypatch.setattr(providers, "_send", fake)
    client.patch("/api/ai/config", json={"enabled": True})
    c = client.put("/api/ai/key", json={"provider": provider, "key": "k"}).json()
    assert c["model"] == ("gpt-5.2" if provider == "openai" else "gemini-flash-latest")
    doc = upload(client, title="x").json()
    args = {"document_id": str(doc["id"])}
    if provider == "openai":
        call = lambda name: {"id": name, "type": "function", "function": {"name": name, "arguments": json.dumps(args)}}
        fake.replies = [
            {"choices": [{"message": {"content": None, "tool_calls": [call("view_page"), call("trash_document")]}}]},
            {"choices": [{"message": {"content": "ok"}}]},
        ]
    else:
        fake.replies = [
            {"candidates": [{"content": {"parts": [
                {"functionCall": {"name": "view_page", "args": args}, "thoughtSignature": "s"},
                {"functionCall": {"name": "trash_document", "args": args}},
            ]}}]},
            {"candidates": [{"content": {"parts": [{"text": "ok"}]}}]},
        ]
    r = client.post("/api/ai/chat", json={"message": "x"}).json()
    assert r["text"] == "ok" and [p["tool"] for p in r["plan"]] == ["trash_document"]
    sent = json.dumps(fake.requests[1])
    assert ("image_url" if provider == "openai" else "inlineData") in sent
    assert ('"role": "tool"' if provider == "openai" else "thoughtSignature") in sent


def test_every_change_tool_runs(client, ai):
    a = str(upload(client, title="a").json()["id"])
    b = str(upload(client, title="b").json()["id"])
    ai.replies = [
        claude_calls(
            ("create_folder", {"name": "f"}),
            ("create_folder", {"name": "g"}),
            ("rename_folder", {"folder_id": "new:2", "name": "h"}),
            ("move_folder", {"folder_id": "new:2", "parent_id": "new:1"}),
            ("delete_folder", {"folder_id": "new:2"}),
            ("set_tags", {"document_id": a, "tags": ["t1", "t2"]}),
            ("set_date", {"document_id": a, "date": "2026-01-02"}),
            ("set_due_date", {"document_id": a, "date": "2026-03-04"}),
            ("duplicate_document", {"document_id": a}),
            ("merge_documents", {"document_ids": [a, b]}),
            ("split_document", {"document_id": "new:4", "page_numbers": [2]}),
            ("move_document", {"document_id": "new:5", "folder_id": "new:1"}),
            ("trash_document", {"document_id": "new:3"}),
            ("restore_document", {"document_id": "new:3"}),
        ),
        claude_text("ok"),
    ]
    plan = client.post("/api/ai/chat", json={"message": "x", "lang": "en"}).json()["plan"]
    assert len(plan) == 14 and plan[0]["label"] == 'Create the folder "f" in "/"'
    results = client.post("/api/ai/execute", json={"plan": plan}).json()["results"]
    assert [(r["status"], r["error"]) for r in results] == [("done", "")] * 14


def test_busy_service_is_retried(monkeypatch):
    import httpx

    waits, codes = [], [503, 529, 200]
    monkeypatch.setattr(providers.time, "sleep", waits.append)
    monkeypatch.setattr(providers.httpx, "request", lambda *a, **k: httpx.Response(codes.pop(0), json={"ok": 1}))
    assert providers._send("POST", "https://example.invalid", {}, {}) == {"ok": 1}
    assert waits == [2, 5]

    codes.extend([503] * 4)
    with pytest.raises(providers.AIError, match="混み合っています"):
        providers._send("POST", "https://example.invalid", {}, {})
    assert codes == []


def test_model_list_is_refreshed_without_changing_the_choice(client, monkeypatch):
    listed = ["gemini-flash-latest", "gemini-old"]

    def send(method, url, headers, body=None):
        if not listed:
            raise providers.AIError("503")
        return {"models": [{"name": f"models/{n}", "supportedGenerationMethods": ["generateContent"]} for n in listed]}

    monkeypatch.setattr(providers, "_send", send)
    client.patch("/api/ai/config", json={"enabled": True})
    client.put("/api/ai/key", json={"provider": "gemini", "key": "k"})
    client.patch("/api/ai/config", json={"model": "gemini-old"})

    listed[:] = ["gemini-flash-latest", "gemini-9", "gemini-nano-banana-3", "gemini-transcribe-1",
                 "gemini-robotics-er-2", "gemini-2.5-computer-use-preview"]
    c = client.post("/api/ai/models/refresh").json()
    assert c["model"] == "gemini-old"
    assert c["models"] == ["gemini-old", "gemini-flash-latest", "gemini-9"]

    listed.clear()  # 取得に失敗しても、一覧は残る
    assert client.post("/api/ai/models/refresh").json()["models"] == c["models"]


def test_deleting_a_folder_with_contents_lists_each_deletion_first(client, ai):
    top = client.post("/api/directories", json={"name": "英語"}).json()["id"]
    sub = client.post("/api/directories", json={"name": "小テスト", "parent_id": top}).json()["id"]
    a = upload(client, title="提出物", directory_id=top).json()["id"]
    b = upload(client, title="単語", directory_id=sub).json()["id"]
    ai.replies = [claude_calls(("delete_folder", {"folder_id": str(top)})), claude_text("ok")]
    plan = client.post("/api/ai/chat", json={"message": "英語を消去して"}).json()["plan"]
    assert [p["label"] for p in plan] == [
        "「単語」を削除",
        "フォルダ「小テスト」を削除",
        "「提出物」を削除",
        "フォルダ「英語」を削除",
    ]
    results = client.post("/api/ai/execute", json={"plan": plan}).json()["results"]
    assert [r["status"] for r in results] == ["done"] * 4
    assert client.get("/api/directories").json() == []
    for doc in (a, b):  # ゴミ箱に残り、戻せる
        assert client.get(f"/api/documents/{doc}").json()["deleted_at"] is not None


def test_folder_delete_follows_earlier_planned_changes(client, ai):
    old = str(client.post("/api/directories", json={"name": "old"}).json()["id"])
    keep = str(upload(client, title="keep", directory_id=int(old)).json()["id"])
    drop = str(upload(client, title="drop", directory_id=int(old)).json()["id"])
    outside = str(upload(client, title="in").json()["id"])
    ai.replies = [
        claude_calls(
            ("move_document", {"document_id": keep, "folder_id": "root"}),  # 先に出したものは消さない
            ("move_document", {"document_id": outside, "folder_id": old}),  # 先に入れたものは消す
            ("duplicate_document", {"document_id": drop}),
            ("delete_folder", {"folder_id": old}),
            ("trash_document", {"document_id": drop}),  # 二重には積まない
            ("delete_folder", {"folder_id": old}),
        ),
        claude_text("ok"),
    ]
    plan = client.post("/api/ai/chat", json={"message": "x"}).json()["plan"]
    trashed = [p["args"]["document_id"] for p in plan if p["tool"] == "trash_document"]
    assert sorted(trashed) == sorted([drop, outside, "new:1"])
    assert [p["tool"] for p in plan].count("delete_folder") == 1
    results = client.post("/api/ai/execute", json={"plan": plan}).json()["results"]
    assert {r["status"] for r in results} == {"done"}
    assert client.get(f"/api/documents/{keep}").json()["deleted_at"] is None


def test_reading_a_document_sends_its_first_pages(client, ai):
    ids = [upload(client, title=str(i)).json()["id"] for i in range(4)]
    doc = client.post("/api/documents/merge", json={"ids": ids}).json()["id"]
    ai.replies = [claude_calls(("get_document", {"document_id": str(doc)})), claude_text("ok")]
    client.post("/api/ai/chat", json={"message": "読んで"})
    content = ai.requests[1]["messages"][-1]["content"][0]["content"]
    assert [c["type"] for c in content] == ["text", "image", "image", "image"]
    assert "pages 1-3 of 4" in content[0]["text"]


def test_images_per_request_are_limited(client, ai):
    doc = str(upload(client).json()["id"])
    ai.replies = [claude_calls(*[("get_document", {"document_id": doc})] * 12), claude_text("ok")]
    client.post("/api/ai/chat", json={"message": "読んで"})
    assert json.dumps(ai.requests[1]["messages"]).count('"image/jpeg"') == 10


def test_number_of_pages_to_read_is_configurable(client, ai):
    assert client.get("/api/ai/config").json()["pages"] == 3
    assert client.patch("/api/ai/config", json={"pages": 7}).status_code == 422
    assert client.patch("/api/ai/config", json={"pages": 5}).json()["pages"] == 5
    ids = [upload(client, title=str(i)).json()["id"] for i in range(6)]
    doc = client.post("/api/documents/merge", json={"ids": ids}).json()["id"]
    ai.replies = [claude_calls(("get_document", {"document_id": str(doc)})), claude_text("ok")]
    client.post("/api/ai/chat", json={"message": "読んで"})
    assert json.dumps(ai.requests[1]["messages"]).count('"image/jpeg"') == 5


def test_all_pages_can_be_read(client, ai):
    assert client.patch("/api/ai/config", json={"pages": 0}).json()["pages"] == 0  # 0 は「すべて」
    ids = [upload(client, title=str(i)).json()["id"] for i in range(12)]
    doc = client.post("/api/documents/merge", json={"ids": ids}).json()["id"]
    ai.replies = [claude_calls(("get_document", {"document_id": str(doc)})), claude_text("ok")]
    client.post("/api/ai/chat", json={"message": "読んで"})
    sent = json.dumps(ai.requests[1]["messages"])
    assert sent.count('"image/jpeg"') == 12 and "pages 1-12 of 12" in sent
