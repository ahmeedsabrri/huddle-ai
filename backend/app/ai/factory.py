from functools import lru_cache

from app.core.config import settings

from .base import AIProvider


@lru_cache(maxsize=1)
def get_provider() -> AIProvider:
    if settings.ai_provider == "fake":
        from .fake import FakeProvider

        return FakeProvider()
    if settings.ai_provider == "openai":
        from .openai_compat import OpenAICompatibleProvider

        return OpenAICompatibleProvider()
    raise ValueError(f"Unknown AI_PROVIDER: {settings.ai_provider!r}")
