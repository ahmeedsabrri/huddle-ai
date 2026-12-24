"""Background jobs (arq on Redis): speech-to-text per utterance, and the meeting summary."""

import logging
import uuid

from arq import Retry
from arq.connections import RedisSettings

from app.ai import AIError
from app.core.config import settings
from app.core.db import SessionLocal
from app.models import Meeting, MeetingStatus
from app.services.events import publish
from app.services.summarizer import summarize_meeting
from app.services.transcript import transcribe_segment

logger = logging.getLogger(__name__)


async def transcribe_segment_job(ctx, **kwargs) -> None:
    try:
        async with SessionLocal() as session:
            await transcribe_segment(
                session,
                meeting_id=uuid.UUID(kwargs["meeting_id"]),
                speaker_id=uuid.UUID(kwargs["speaker_id"]),
                speaker_name=kwargs["speaker_name"],
                wav_path=kwargs["wav_path"],
                start_ms=kwargs["start_ms"],
                end_ms=kwargs["end_ms"],
            )
    except AIError as exc:
        if ctx["job_try"] < 4:
            raise Retry(defer=ctx["job_try"] * 2) from exc
        logger.error("Giving up on segment %s: %s", kwargs["wav_path"], exc)


async def summarize_meeting_job(ctx, meeting_id: str) -> None:
    mid = uuid.UUID(meeting_id)
    async with SessionLocal() as session:
        meeting = await session.get(Meeting, mid)
        if meeting is None:
            return
        try:
            summary = await summarize_meeting(session, mid, meeting.title)
        except AIError as exc:
            if ctx["job_try"] < 3:
                await session.commit()  # keep usage records of the failed attempt
                raise Retry(defer=ctx["job_try"] * 5) from exc
            meeting.status, meeting.error = MeetingStatus.FAILED, str(exc)[:2000]
            await session.commit()
            await publish(mid, "summary.failed", {"error": meeting.error})
            return
        meeting.summary = summary
        if meeting.title in ("Untitled meeting", "") and summary.get("title"):
            meeting.title = summary["title"]
        meeting.status, meeting.error = MeetingStatus.READY, ""
        await session.commit()
    await publish(mid, "summary.ready", {"meeting_id": meeting_id})


class WorkerSettings:
    functions = [transcribe_segment_job, summarize_meeting_job]
    redis_settings = RedisSettings.from_dsn(settings.redis_url)
    max_jobs = 8
    job_timeout = 300
    max_tries = 5
