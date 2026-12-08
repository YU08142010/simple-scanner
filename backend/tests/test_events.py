import asyncio
import threading

from app import events


def test_publish_reaches_subscribers_from_another_thread():
    async def main():
        sub = events.subscribe()
        try:
            threading.Thread(target=events.publish).start()
            assert await asyncio.wait_for(sub[1].get(), 2) == "change"
            # 連続した通知は1つにまとまる
            events.publish()
            events.publish()
            await asyncio.sleep(0.1)
            assert sub[1].qsize() == 1
        finally:
            events.unsubscribe(sub)

    asyncio.run(main())


def test_changes_publish_but_reads_do_not(client, monkeypatch):
    calls = []
    monkeypatch.setattr(events, "publish", lambda: calls.append(1))
    client.get("/api/documents")
    assert calls == []
    client.post("/api/directories", json={"name": "x"})
    assert calls == [1]
    client.post("/api/directories", json={"name": "x"})  # 409 は通知しない
    assert calls == [1]
