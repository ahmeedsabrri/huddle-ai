#!/bin/sh
set -e

# Wait for PostgreSQL
python - <<'PY'
import asyncio, os, sys
import asyncpg

async def wait():
    for _ in range(60):
        try:
            conn = await asyncpg.connect(
                host=os.environ.get("POSTGRES_HOST", "db"),
                port=int(os.environ.get("POSTGRES_PORT", "5432")),
                user=os.environ.get("POSTGRES_USER", "huddle"),
                password=os.environ.get("POSTGRES_PASSWORD", "huddle"),
                database=os.environ.get("POSTGRES_DB", "huddle"),
                timeout=2,
            )
            await conn.close()
            return
        except Exception:
            await asyncio.sleep(1)
    sys.exit("PostgreSQL is not reachable")

asyncio.run(wait())
PY

if [ "$RUN_MIGRATIONS" = "1" ]; then
    alembic upgrade head
fi

exec "$@"
