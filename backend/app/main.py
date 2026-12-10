from contextlib import asynccontextmanager

import asyncio

from fastapi import FastAPI, Request
from fastapi.responses import StreamingResponse

from . import config, events
from .db import Base, engine, ensure_columns, migrate_pages
from .routes import ai, detect, directories, documents, storage_info, update
import threading


def _purge_loop() -> None:
    import time

    while True:
        try:
            documents.purge_trash()
        except Exception:
            pass
        time.sleep(6 * 3600)


@asynccontextmanager
async def lifespan(_: FastAPI):
    config.STORAGE_DIR.mkdir(parents=True, exist_ok=True)
    if config.DATABASE_URL.startswith("sqlite"):
        from pathlib import Path
        Path(config.DATABASE_URL.removeprefix("sqlite:///")).parent.mkdir(parents=True, exist_ok=True)
    Base.metadata.create_all(engine)
    ensure_columns()
    migrate_pages()
    threading.Thread(target=_purge_loop, daemon=True).start()
    update.start_checker()
    yield


app = FastAPI(lifespan=lifespan)
app.include_router(directories.router, prefix="/api")
app.include_router(documents.router, prefix="/api")
app.include_router(detect.router, prefix="/api")
app.include_router(update.router, prefix="/api")
app.include_router(storage_info.router, prefix="/api")
app.include_router(ai.router, prefix="/api")


@app.middleware("http")
async def notify_changes(request: Request, call_next):
    response = await call_next(request)
    if request.method != "GET" and response.status_code < 400 and request.url.path.startswith(("/api/documents", "/api/directories")):
        events.publish()
    return response


@app.get("/api/events")
async def stream_events(request: Request):
    sub = events.subscribe()
    q = sub[1]

    async def gen():
        try:
            yield "retry: 3000\n\n"
            while not await request.is_disconnected():
                try:
                    await asyncio.wait_for(q.get(), timeout=15)
                    yield "data: change\n\n"
                except asyncio.TimeoutError:
                    yield ": ping\n\n"
        finally:
            events.unsubscribe(sub)

    return StreamingResponse(
        gen(), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"}
    )


@app.get("/api/health")
def health():
    return {"status": "ok"}
