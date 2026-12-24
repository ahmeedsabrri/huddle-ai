from redis.asyncio import Redis

from .config import settings

_redis: Redis | None = None


def get_redis() -> Redis:
    """One shared connection pool per process."""
    global _redis
    if _redis is None:
        _redis = Redis.from_url(settings.redis_url, decode_responses=True)
    return _redis
