"""updater が書くログ(data/update.log)から、更新の実際の進み具合を読み取る。
時間の推定ではなく、完了した作業(取得・ビルドの各手順・コンテナの起動)を数える。"""
import re

# ビルドの手順の数(各 Dockerfile の命令数)。ログに出た数があれば、そちらを使う
EXPECTED_STEPS = {"backend": 7, "frontend build": 7, "frontend stage-1": 3, "updater": 3}
SERVICES = ("backend", "frontend", "updater")  # 作り直して起動するコンテナ

_RUN = re.compile(r"^== \S+Z update to (v\d+\.\d+)\s*$", re.M)
_STEP = re.compile(r"^#(\d+) \[(backend|updater|frontend build|frontend stage-1)\s+(\d+)/(\d+)\]")
_END = re.compile(r"^#(\d+) (DONE|CACHED)")
_STARTED = re.compile(r"Container simple-scanner-(backend|frontend|updater)-1\s+Started")
_FAILED = re.compile(r"^(?:ERROR|fatal:|error:)|failed to solve", re.M)

# 全体の中での各段階の割合(%)。ビルドが大部分を占める
FETCH, BUILD, RESTART = 5, 75, 20


def parse(log: str) -> dict:
    runs = list(_RUN.finditer(log))
    if not runs:
        return {"tag": None, "stage": "none", "percent": 0, "done": 0, "total": 0}
    tag, body = runs[-1][1], log[runs[-1].end():]

    totals = dict(EXPECTED_STEPS)
    ids: dict[str, tuple[str, str]] = {}  # BuildKit の番号 → (どのビルド, 何番目)
    finished: set[tuple[str, str]] = set()
    started: set[str] = set()
    for line in body.splitlines():
        if m := _STEP.match(line):
            ids[m[1]] = (m[2], m[3])
            totals[m[2]] = int(m[4])
        elif (m := _END.match(line)) and m[1] in ids:
            finished.add(ids[m[1]])
        elif m := _STARTED.search(line):
            started.add(m[1])

    total, done = sum(totals.values()), len(finished)
    if re.search(rf"^== done {re.escape(tag)}\s*$", body, re.M):
        return {"tag": tag, "stage": "done", "percent": 100, "done": total, "total": total}
    if "Recreate" in body or started:
        stage, percent = "restart", FETCH + BUILD + RESTART * len(started) // (len(SERVICES) + 1)
        done, total = len(started), len(SERVICES)
    elif ids:
        stage, percent = "build", FETCH + BUILD * done // total
    else:
        stage, percent = "fetch", 0
    if _FAILED.search(body):
        stage = "failed"
    return {"tag": tag, "stage": stage, "percent": percent, "done": done, "total": total}
