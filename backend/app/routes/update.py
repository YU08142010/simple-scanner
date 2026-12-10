"""GitHub の最新リリースの確認と、updater サービスへの更新依頼。"""
import json
import os
import threading
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

from fastapi import APIRouter, HTTPException

from .. import update_progress, version

router = APIRouter(tags=["update"])

GITHUB_REPO = os.getenv("GITHUB_REPO", "YU08142010/simple-scanner")
UPDATER_URL = os.getenv("UPDATER_URL", "")
UPDATER_TOKEN = os.getenv("UPDATER_TOKEN", "")
CHECK_INTERVAL_SEC = 3600
UPDATE_LOG = Path(os.getenv("UPDATE_LOG", "/data/host/update.log"))

_state: dict = {"latest": None, "url": None, "checked_at": None, "error": None}
_lock = threading.Lock()


def _fetch_latest() -> tuple[str, str]:
    req = urllib.request.Request(
        f"https://api.github.com/repos/{GITHUB_REPO}/releases/latest",
        headers={"Accept": "application/vnd.github+json", "User-Agent": "simple-scanner"},
    )
    with urllib.request.urlopen(req, timeout=10) as r:
        data = json.load(r)
    return data["tag_name"], data.get("html_url", "")


def check() -> None:
    try:
        tag, url = _fetch_latest()
        err = None if version.parse(tag) else f"unexpected tag {tag}"
    except Exception as e:  # ネットワーク断やレート制限は次回に再試行する
        tag, url, err = None, None, str(e)
    with _lock:
        if err is None:
            _state.update(latest=tag.lstrip("v"), url=url)
        _state.update(error=err, checked_at=datetime.now(timezone.utc).isoformat())


def _loop() -> None:
    while True:
        check()
        time.sleep(CHECK_INTERVAL_SEC)


def start_checker() -> None:
    if os.getenv("UPDATE_CHECK", "1") == "1":
        threading.Thread(target=_loop, daemon=True).start()


def _payload() -> dict:
    cur, latest = version.current(), _state["latest"]
    newer = bool(latest and (version.parse(latest) or (0, 0)) > (version.parse(cur) or (0, 0)))
    return {
        "current": cur, "latest": latest, "update_available": newer,
        "can_update": bool(UPDATER_URL and UPDATER_TOKEN), "url": _state["url"],
        "checked_at": _state["checked_at"], "error": _state["error"],
    }


@router.get("/version")
def get_version():
    return _payload()


@router.post("/version/check")
def check_now():
    check()
    return _payload()


@router.get("/update/progress")
def progress():
    """いま(または直近)の更新の進み具合。ログの末尾だけを読む。"""
    try:
        with UPDATE_LOG.open("rb") as f:
            f.seek(max(0, UPDATE_LOG.stat().st_size - 300_000))
            log = f.read().decode(errors="replace")
    except OSError:
        log = ""
    return update_progress.parse(log)


@router.post("/update", status_code=202)
def run_update():
    p = _payload()
    if not p["update_available"]:
        raise HTTPException(409, "no update available")
    if not p["can_update"]:
        raise HTTPException(503, "updater is not configured")
    req = urllib.request.Request(
        f"{UPDATER_URL}/run", data=json.dumps({"tag": f"v{p['latest']}"}).encode(), method="POST",
        headers={"Content-Type": "application/json", "X-Token": UPDATER_TOKEN},
    )
    try:
        urllib.request.urlopen(req, timeout=10).read()
    except Exception as e:
        raise HTTPException(502, f"updater failed: {e}")
    return {"updating_to": p["latest"]}
