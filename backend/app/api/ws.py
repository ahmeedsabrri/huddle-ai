"""
Two WebSockets per participant:

/ws/meetings/{id}/audio   browser → server: raw 16 kHz mono PCM of the participant's mic.
                          The server cuts it into utterances (VAD) and queues each one for
                          speech-to-text. One stream per person = speaker labels for free.
/ws/meetings/{id}/events  server → browser: live transcript lines and meeting events,
                          fanned out through Redis pub/sub.
"""

import asyncio
import contextlib
import json
import logging
import uuid
from datetime import UTC, datetime
from pathlib import Path

from fastapi import APIRouter, WebSocket, WebSocketDisconnect, status

from app.core.config import settings
from app.core.db import SessionLocal
from app.core.redis import get_redis
from app.models import Meeting, MeetingStatus
from app.services.audio import SpeechSegment, SpeechSegmenter, encode_wav
from app.services.events import channel

from .deps import can_access, ws_user

router = APIRouter()
logger = logging.getLogger(__name__)


async def _authorize(websocket: WebSocket, meeting_id: uuid.UUID):
    user = await ws_user(websocket)
    if user is None:
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION, reason="Not authenticated")
        return None, None
    async with SessionLocal() as session:
        meeting = await session.get(Meeting, meeting_id)
        if meeting is None or not await can_access(session, meeting, user):
            await websocket.close(code=status.WS_1008_POLICY_VIOLATION, reason="No access")
            return None, None
    return user, meeting


@router.websocket("/ws/meetings/{meeting_id}/audio")
async def audio_stream(websocket: WebSocket, meeting_id: uuid.UUID):
    user, meeting = await _authorize(websocket, meeting_id)
    if user is None:
        return
    if meeting.status != MeetingStatus.LIVE or meeting.started_at is None:
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION, reason="Meeting is not live")
        return
    await websocket.accept()

    arq = websocket.app.state.arq
    segmenter = SpeechSegmenter()
    # Where this stream sits on the meeting timeline.
    offset_ms = int((datetime.now(UTC) - meeting.started_at).total_seconds() * 1000)
    folder = Path(settings.audio_dir) / str(meeting_id)
    folder.mkdir(parents=True, exist_ok=True)

    async def dispatch(segment: SpeechSegment) -> None:
        path = folder / f"{uuid.uuid4().hex}.wav"
        await asyncio.to_thread(path.write_bytes, encode_wav(segment.pcm))
        await arq.enqueue_job(
            "transcribe_segment_job",
            meeting_id=str(meeting_id),
            speaker_id=str(user.id),
            speaker_name=user.name,
            wav_path=str(path),
            start_ms=offset_ms + segment.start_ms,
            end_ms=offset_ms + segment.end_ms,
        )

    try:
        while True:
            message = await websocket.receive()
            if message["type"] == "websocket.disconnect":
                break
            if message.get("bytes"):
                for segment in segmenter.feed(message["bytes"]):
                    await dispatch(segment)
            elif message.get("text") == "flush" and (segment := segmenter.flush()):
                await dispatch(segment)  # "flush" is sent when the user mutes
    except WebSocketDisconnect:
        pass
    finally:
        if segment := segmenter.flush():
            with contextlib.suppress(Exception):
                await dispatch(segment)


@router.websocket("/ws/meetings/{meeting_id}/events")
async def meeting_events(websocket: WebSocket, meeting_id: uuid.UUID):
    user, _ = await _authorize(websocket, meeting_id)
    if user is None:
        return
    await websocket.accept()
    pubsub = get_redis().pubsub()
    await pubsub.subscribe(channel(meeting_id))

    async def forward() -> None:
        async for message in pubsub.listen():
            if message["type"] == "message":
                await websocket.send_text(message["data"])

    async def watch_client() -> None:
        with contextlib.suppress(WebSocketDisconnect):
            while True:
                await websocket.receive_text()  # we only care about the disconnect

    tasks = [asyncio.create_task(forward()), asyncio.create_task(watch_client())]
    try:
        await websocket.send_text(json.dumps({"type": "connected", "data": {}}))
        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
    finally:
        for task in tasks:
            task.cancel()
        await pubsub.unsubscribe(channel(meeting_id))
        await pubsub.aclose()
