import os

# Must be set before the app is imported: tests use their own database and Redis DB.
os.environ["TESTING"] = "1"
os.environ["POSTGRES_DB"] = "huddle_test"
os.environ["AI_PROVIDER"] = "fake"
os.environ["REDIS_URL"] = (
    os.environ.get("REDIS_URL", "redis://redis:6379/0").rsplit("/", 1)[0] + "/15"
)

import asyncpg  # noqa: E402
import pytest  # noqa: E402
from httpx import ASGITransport, AsyncClient  # noqa: E402
from sqlalchemy import text  # noqa: E402

from app.core.config import settings  # noqa: E402
from app.core.db import Base, SessionLocal, engine  # noqa: E402
from app.core.redis import get_redis  # noqa: E402
from app.main import app  # noqa: E402


class FakeArq:
    """Records enqueued jobs instead of sending them to Redis."""

    def __init__(self) -> None:
        self.jobs: list[tuple[str, tuple, dict]] = []

    async def enqueue_job(self, name, *args, **kwargs):
        kwargs.pop("_defer_by", None)
        self.jobs.append((name, args, kwargs))


@pytest.fixture(scope="session", autouse=True)
async def database():
    conn = await asyncpg.connect(
        host=settings.postgres_host,
        port=settings.postgres_port,
        user=settings.postgres_user,
        password=settings.postgres_password,
        database="postgres",
    )
    if not await conn.fetchval("SELECT 1 FROM pg_database WHERE datname = 'huddle_test'"):
        await conn.execute("CREATE DATABASE huddle_test")
    await conn.close()
    async with engine.begin() as connection:
        await connection.execute(text("CREATE EXTENSION IF NOT EXISTS vector"))
        await connection.run_sync(Base.metadata.drop_all)
        await connection.run_sync(Base.metadata.create_all)
    yield
    await engine.dispose()


@pytest.fixture(autouse=True)
async def clean_state(tmp_path):
    settings.audio_dir = str(tmp_path / "audio")
    yield
    async with engine.begin() as connection:
        tables = ", ".join(t.name for t in Base.metadata.sorted_tables)
        await connection.execute(text(f"TRUNCATE {tables} RESTART IDENTITY CASCADE"))
    await get_redis().flushdb()


@pytest.fixture
def arq() -> FakeArq:
    app.state.arq = FakeArq()
    return app.state.arq


@pytest.fixture
async def session():
    async with SessionLocal() as s:
        yield s


async def make_client(email: str, name: str) -> AsyncClient:
    client = AsyncClient(transport=ASGITransport(app=app), base_url="http://test")
    response = await client.post(
        "/api/auth/register", json={"email": email, "name": name, "password": "password-123"}
    )
    assert response.status_code == 201, response.text
    return client


@pytest.fixture
async def alice(arq):
    client = await make_client("alice@example.com", "Alice")
    yield client
    await client.aclose()


@pytest.fixture
async def bob(arq):
    client = await make_client("bob@example.com", "Bob")
    yield client
    await client.aclose()
