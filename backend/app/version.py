import re
from pathlib import Path

_FILE = Path(__file__).resolve().parent.parent / "VERSION"


def current() -> str:
    return _FILE.read_text().strip()


def parse(v: str | None) -> tuple[int, int] | None:
    m = re.fullmatch(r"v?(\d+)\.(\d+)", (v or "").strip())
    return (int(m[1]), int(m[2])) if m else None
