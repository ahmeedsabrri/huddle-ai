import uuid
from decimal import Decimal

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.models import AICall


def estimate_cost(kind: str, prompt: int, completion: int, audio_seconds: float) -> Decimal:
    if kind == "stt":
        cost = audio_seconds / 60 * settings.price_stt_per_minute
    elif kind == "embedding":
        cost = prompt * settings.price_embedding_per_1m / 1e6
    else:
        cost = (
            prompt * settings.price_input_per_1m + completion * settings.price_output_per_1m
        ) / 1e6
    return Decimal(str(round(cost, 6)))


def record_ai_call(
    session: AsyncSession,
    *,
    meeting_id: uuid.UUID | None,
    kind: str,
    model: str,
    latency_ms: int,
    prompt_tokens: int = 0,
    completion_tokens: int = 0,
    audio_seconds: float = 0.0,
) -> None:
    session.add(
        AICall(
            meeting_id=meeting_id,
            kind=kind,
            model=model,
            prompt_tokens=prompt_tokens,
            completion_tokens=completion_tokens,
            audio_seconds=audio_seconds,
            latency_ms=latency_ms,
            cost_usd=estimate_cost(kind, prompt_tokens, completion_tokens, audio_seconds),
        )
    )
