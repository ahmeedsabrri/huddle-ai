"""Live meeting events go through Redis pub/sub so any API replica (and the SFU) can see them."""

import json
import uuid
from typing import Any

from app.core.redis import get_redis


def channel(meeting_id: uuid.UUID | str) -> str:
    return f"meeting:{meeting_id}:events"


async def publish(meeting_id: uuid.UUID | str, event_type: str, data: dict[str, Any]) -> None:
    payload = json.dumps({"type": event_type, "data": data}, default=str)
    await get_redis().publish(channel(meeting_id), payload)
