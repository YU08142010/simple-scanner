from contextlib import asynccontextmanager

from fastapi import FastAPI

from . import config
from .db import Base, engine, ensure_columns
from .routes import detect, directories, documents, update


@asynccontextmanager
async def lifespan(_: FastAPI):
    config.STORAGE_DIR.mkdir(parents=True, exist_ok=True)
    if config.DATABASE_URL.startswith("sqlite"):
        from pathlib import Path
        Path(config.DATABASE_URL.removeprefix("sqlite:///")).parent.mkdir(parents=True, exist_ok=True)
    Base.metadata.create_all(engine)
    ensure_columns()
    update.start_checker()
    yield


app = FastAPI(lifespan=lifespan)
app.include_router(directories.router, prefix="/api")
app.include_router(documents.router, prefix="/api")
app.include_router(detect.router, prefix="/api")
app.include_router(update.router, prefix="/api")


@app.get("/api/health")
def health():
    return {"status": "ok"}
