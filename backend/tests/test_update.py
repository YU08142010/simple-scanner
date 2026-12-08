import pytest

from app import version
from app.routes import update


def test_parse_versions():
    assert version.parse("v1.10") == (1, 10) and version.parse("2.0") == (2, 0)
    assert version.parse("1.2.3") is None and version.parse("latest") is None
    assert version.parse("v1.10") > version.parse("v1.9")  # 数値で比べる


def test_version_payload_and_update_flow(client, monkeypatch):
    monkeypatch.setattr(update, "_fetch_latest", lambda: ("v1.1", "https://example.test/r"))
    monkeypatch.setattr(version, "current", lambda: "1.0")
    p = client.post("/api/version/check").json()
    assert p["current"] == "1.0" and p["latest"] == "1.1" and p["update_available"] is True
    assert p["can_update"] is False
    assert client.post("/api/update").status_code == 503  # updater 未設定

    calls = []
    monkeypatch.setattr(update, "UPDATER_URL", "http://updater:8081")
    monkeypatch.setattr(update, "UPDATER_TOKEN", "t")
    monkeypatch.setattr(update.urllib.request, "urlopen", lambda req, timeout: calls.append((req.full_url, req.data, req.headers)) or type("R", (), {"read": lambda s: b""})())
    r = client.post("/api/update")
    assert r.status_code == 202 and r.json() == {"updating_to": "1.1"}
    url, data, headers = calls[0]
    assert url == "http://updater:8081/run" and b'"v1.1"' in data and headers["X-token"] == "t"

    monkeypatch.setattr(version, "current", lambda: "1.1")  # 最新なら更新できない
    assert client.get("/api/version").json()["update_available"] is False
    assert client.post("/api/update").status_code == 409


def test_check_failure_keeps_previous_result(client, monkeypatch):
    monkeypatch.setattr(update, "_fetch_latest", lambda: ("v1.4", ""))
    update.check()
    monkeypatch.setattr(update, "_fetch_latest", lambda: (_ for _ in ()).throw(OSError("offline")))
    update.check()
    p = client.get("/api/version").json()
    assert p["latest"] == "1.4" and p["error"] == "offline"
