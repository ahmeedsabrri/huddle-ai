import asyncio
import time
import uuid
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai import get_provider
from app.models import TranscriptSegment

from .events import publish
from .usage import record_ai_call


def fmt_ts(ms: int) -> str:
    seconds = ms // 1000
    return f"{seconds // 60:02d}:{seconds % 60:02d}"


def segment_dict(segment: TranscriptSegment) -> dict:
    return {
        "id": segment.id,
        "speaker_id": str(segment.speaker_id) if segment.speaker_id else None,
        "speaker_name": segment.speaker_name,
        "start_ms": segment.start_ms,
        "end_ms": segment.end_ms,
        "timestamp": fmt_ts(segment.start_ms),
        "text": segment.text,
    }


def as_lines(segments: list[TranscriptSegment]) -> list[str]:
    """The canonical text form the LLM sees: `[mm:ss] Speaker: text`."""
    return [f"[{fmt_ts(s.start_ms)}] {s.speaker_name}: {s.text}" for s in segments]


async def load_transcript(session: AsyncSession, meeting_id: uuid.UUID) -> list[TranscriptSegment]:
    result = await session.scalars(
        select(TranscriptSegment)
        .where(TranscriptSegment.meeting_id == meeting_id)
        .order_by(TranscriptSegment.start_ms, TranscriptSegment.id)
    )
    return list(result)


async def transcribe_segment(
    session: AsyncSession,
    *,
    meeting_id: uuid.UUID,
    speaker_id: uuid.UUID,
    speaker_name: str,
    wav_path: str,
    start_ms: int,
    end_ms: int,
) -> TranscriptSegment | None:
    """Speech-to-text → embed → store → broadcast to everyone in the meeting."""
    provider = get_provider()
    path = Path(wav_path)
    try:
        wav = await asyncio.to_thread(path.read_bytes)
    except FileNotFoundError:  # already processed by an earlier (retried) delivery
        return None
    duration = (end_ms - start_ms) / 1000

    started = time.perf_counter()
    result = await provider.transcribe(wav, duration)
    record_ai_call(
        session,
        meeting_id=meeting_id,
        kind="stt",
        model=provider.stt_model,
        latency_ms=int((time.perf_counter() - started) * 1000),
        audio_seconds=duration,
    )
    text = result.text.strip()
    segment = None
    if text and not _is_hallucination(text):
        started = time.perf_counter()
        vectors, tokens = await provider.embed([f"{speaker_name}: {text}"])
        record_ai_call(
            session,
            meeting_id=meeting_id,
            kind="embedding",
            model=provider.embedding_model,
            latency_ms=int((time.perf_counter() - started) * 1000),
            prompt_tokens=tokens,
        )
        segment = TranscriptSegment(
            meeting_id=meeting_id,
            speaker_id=speaker_id,
            speaker_name=speaker_name,
            start_ms=start_ms,
            end_ms=end_ms,
            text=text,
            embedding=vectors[0],
        )
        session.add(segment)
    await session.commit()
    await asyncio.to_thread(path.unlink, missing_ok=True)  # audio is never kept

    if segment is not None:
        await publish(meeting_id, "segment", segment_dict(segment))
    return segment


# Whisper is known to "hear" these phrases in silence or noise.
_HALLUCINATIONS = {
    "thank you.",
    "thanks for watching!",
    "thank you for watching.",
    "you",
    ".",
    "subtitles by the amara.org community",
}


def _is_hallucination(text: str) -> bool:
    return text.lower().strip() in _HALLUCINATIONS
