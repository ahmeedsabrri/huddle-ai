"""Question answering over one meeting, and semantic search across all of a user's meetings."""

import time
import uuid

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai import ChatMessage, get_provider
from app.models import Meeting, Participant, TranscriptSegment

from .transcript import as_lines, fmt_ts, load_transcript, segment_dict
from .usage import record_ai_call

FULL_TRANSCRIPT_CHARS = 20_000  # small meetings: give the model everything
TOP_K = 8

ANSWER_SYSTEM = """You answer questions about a meeting using ONLY the transcript excerpts \
provided (lines are `[mm:ss] Speaker: text`). Cite the timestamps you used, like [12:04]. \
If the answer is not in the excerpts, say it wasn't discussed. Be concise."""


async def _embed_query(session, meeting_id, text: str) -> list[float]:
    provider = get_provider()
    started = time.perf_counter()
    vectors, tokens = await provider.embed([text])
    record_ai_call(
        session,
        meeting_id=meeting_id,
        kind="embedding",
        model=provider.embedding_model,
        latency_ms=int((time.perf_counter() - started) * 1000),
        prompt_tokens=tokens,
    )
    return vectors[0]


async def ask_meeting(session: AsyncSession, meeting: Meeting, question: str) -> dict:
    provider = get_provider()
    segments = await load_transcript(session, meeting.id)
    if not segments:
        return {"answer": "There is no transcript for this meeting yet.", "citations": []}

    full = as_lines(segments)
    if sum(len(line) for line in full) <= FULL_TRANSCRIPT_CHARS:
        context = segments
    else:
        # Retrieve the most relevant utterances, then add one neighbour on each side so the
        # model sees the surrounding conversation, not isolated sentences.
        vector = await _embed_query(session, meeting.id, question)
        hits = await session.scalars(
            select(TranscriptSegment.id)
            .where(TranscriptSegment.meeting_id == meeting.id)
            .order_by(TranscriptSegment.embedding.cosine_distance(vector))
            .limit(TOP_K)
        )
        index = {s.id: i for i, s in enumerate(segments)}
        keep = set()
        for hit in hits:
            i = index[hit]
            keep.update(range(max(i - 1, 0), min(i + 2, len(segments))))
        context = [segments[i] for i in sorted(keep)]

    started = time.perf_counter()
    completion = await provider.complete(
        [
            ChatMessage("system", ANSWER_SYSTEM),
            ChatMessage(
                "user",
                f"Meeting: {meeting.title}\n\nTranscript:\n"
                + "\n".join(as_lines(context))
                + f"\n\nQuestion: {question}",
            ),
        ],
        task="answer",
    )
    record_ai_call(
        session,
        meeting_id=meeting.id,
        kind="chat",
        model=provider.chat_model,
        latency_ms=int((time.perf_counter() - started) * 1000),
        prompt_tokens=completion.prompt_tokens,
        completion_tokens=completion.completion_tokens,
    )
    await session.commit()

    cited = {ts.strip("[]") for ts in _timestamps(completion.text)}
    citations = [segment_dict(s) for s in context if fmt_ts(s.start_ms) in cited]
    return {"answer": completion.text, "citations": citations}


def _timestamps(text: str) -> list[str]:
    import re

    return re.findall(r"\[\d\d:\d\d\]", text)


def accessible_meetings(user_id: uuid.UUID):
    participant = select(Participant.meeting_id).where(Participant.user_id == user_id)
    return select(Meeting.id).where(or_(Meeting.host_id == user_id, Meeting.id.in_(participant)))


async def search_meetings(
    session: AsyncSession, user_id: uuid.UUID, query: str, limit: int = 15
) -> list[dict]:
    vector = await _embed_query(session, None, query)
    await session.commit()
    rows = await session.execute(
        select(
            TranscriptSegment,
            Meeting.title,
            TranscriptSegment.embedding.cosine_distance(vector).label("distance"),
        )
        .join(Meeting, Meeting.id == TranscriptSegment.meeting_id)
        .where(TranscriptSegment.meeting_id.in_(accessible_meetings(user_id)))
        .order_by("distance")
        .limit(limit)
    )
    return [
        {
            **segment_dict(segment),
            "meeting_id": str(segment.meeting_id),
            "meeting_title": title,
            "score": round(1 - float(distance), 4),
        }
        for segment, title, distance in rows
    ]
