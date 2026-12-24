import logging
from contextlib import asynccontextmanager

from arq import create_pool
from arq.connections import RedisSettings
from fastapi import FastAPI

from app.api import auth, meetings, misc, ws
from app.core.config import settings

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")


@asynccontextmanager
async def lifespan(app: FastAPI):
    pool = await create_pool(RedisSettings.from_dsn(settings.redis_url))
    app.state.arq = pool
    yield
    await pool.aclose()


app = FastAPI(
    title="Huddle API",
    description="Video meetings with live transcription, AI summaries and meeting search.",
    version="1.0.0",
    lifespan=lifespan,
    docs_url="/api/docs",
    openapi_url="/api/openapi.json",
)
app.include_router(auth.router)
app.include_router(meetings.router)
app.include_router(misc.router)
app.include_router(ws.router)
