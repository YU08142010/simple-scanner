from app.update_progress import parse

START = "== 2026-12-10T00:00:00Z update to v1.31\nUpdating aaa..bbb\n"


def test_no_log():
    assert parse("")["stage"] == "none"


def test_stages_follow_the_log():
    assert parse(START) | {} == {"tag": "v1.31", "stage": "fetch", "percent": 0, "done": 0, "total": 20}
    build = START + "#7 [backend 1/7] FROM python\n#7 DONE 0.0s\n#11 [updater 2/3] RUN apk\n#11 CACHED\n#16 [backend 5/7] RUN pip\n"
    p = parse(build)
    assert (p["stage"], p["done"], p["total"], p["percent"]) == ("build", 2, 20, 12)
    restart = build + " Container simple-scanner-backend-1  Recreate\n Container simple-scanner-backend-1  Started\n"
    p = parse(restart)
    assert (p["stage"], p["done"], p["percent"]) == ("restart", 1, 85)
    assert parse(restart + "== done v1.31\n")["percent"] == 100


def test_only_last_run_is_used():
    old = "== 2026-12-09T00:00:00Z update to v1.30\n== done v1.30\n"
    assert parse(old + START)["stage"] == "fetch"


def test_failure():
    assert parse(START + "#16 [backend 5/7] RUN pip\nERROR: failed to solve\n")["stage"] == "failed"
