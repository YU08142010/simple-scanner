"""変更通知(SSE)。書類やフォルダが変わったら、接続中の全クライアントに知らせる。

単一プロセス前提のメモリ内の仕組み。通知は「何か変わった」だけで、受け取った側が一覧を取り直す。
"""
import asyncio
import threading

_lock = threading.Lock()
_subs: set[tuple[asyncio.AbstractEventLoop, asyncio.Queue]] = set()


def subscribe() -> tuple[asyncio.AbstractEventLoop, asyncio.Queue]:
    sub = (asyncio.get_running_loop(), asyncio.Queue(maxsize=1))
    with _lock:
        _subs.add(sub)
    return sub


def unsubscribe(sub: tuple[asyncio.AbstractEventLoop, asyncio.Queue]) -> None:
    with _lock:
        _subs.discard(sub)


def _put(q: asyncio.Queue) -> None:
    try:
        q.put_nowait("change")
    except asyncio.QueueFull:
        pass  # すでに通知待ちなので、まとめる


def publish() -> None:
    """どのスレッドからでも呼べる。"""
    with _lock:
        subs = list(_subs)
    for loop, q in subs:
        try:
            loop.call_soon_threadsafe(_put, q)
        except RuntimeError:
            pass  # ループが閉じている
