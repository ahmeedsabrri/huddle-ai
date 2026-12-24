"""
Meeting summary with structured output.

Short meetings are summarised in one call. Long ones use map-reduce: the transcript is split
into chunks that fit the context window, each chunk is condensed into notes (map), and the
notes are merged into the final summary (reduce). The model must return JSON that is
validated with Pydantic; invalid output is retried once with the validation error.
"""

import json
import re
import time
import uuid

from pydantic import BaseModel, Field, ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai import AIError, ChatMessage, get_provider
from app.ai.base import Task

from .transcript import as_lines, load_transcript
from .usage import record_ai_call

MAX_CHARS_PER_CALL = 24_000  # ~6k tokens of transcript per request


class ActionItem(BaseModel):
    task: str
    owner: str | None = None
    due: str | None = None


class MeetingSummary(BaseModel):
    title: str = Field(max_length=120)
    summary: str
    key_points: list[str] = []
    decisions: list[str] = []
    action_items: list[ActionItem] = []
    open_questions: list[str] = []


SCHEMA_HINT = """Return JSON only, with exactly these keys:
{"title": "short meeting title", "summary": "3-5 sentence overview",
 "key_points": ["..."], "decisions": ["..."],
 "action_items": [{"task": "...", "owner": "person name or null", "due": "when, or null"}],
 "open_questions": ["..."]}"""

SUMMARY_SYSTEM = f"""You are an expert meeting note-taker. You receive a transcript where each \
line is `[mm:ss] Speaker: text`. Transcripts come from speech recognition and may contain errors.

Rules:
- Only include what was actually said. Never invent decisions, owners or dates.
- An action item is a concrete commitment to do something; use the speaker's name as owner \
when they committed to it.
- Keep every list item to one short sentence. Use empty lists when nothing applies.

{SCHEMA_HINT}"""

NOTES_SYSTEM = f"""You condense one part of a longer meeting transcript into notes that will \
later be merged with notes from the other parts. Keep names, numbers, decisions and \
commitments. Same rules: never invent anything.

{SCHEMA_HINT}"""

MERGE_SYSTEM = f"""You merge partial notes from consecutive parts of ONE meeting into a single \
summary. Remove duplicates, keep chronological order, keep every decision and action item.

{SCHEMA_HINT}"""


def chunk_lines(lines: list[str], max_chars: int = MAX_CHARS_PER_CALL) -> list[list[str]]:
    chunks: list[list[str]] = [[]]
    size = 0
    for line in lines:
        if size + len(line) > max_chars and chunks[-1]:
            chunks.append([])
            size = 0
        chunks[-1].append(line)
        size += len(line) + 1
    return chunks


def parse_summary(text: str) -> MeetingSummary:
    """Accept raw JSON or JSON wrapped in a ```json fence."""
    match = re.search(r"\{.*\}", text, re.S)
    if not match:
        raise ValueError("no JSON object in model output")
    return MeetingSummary.model_validate(json.loads(match.group(0)))


async def _structured_call(
    session: AsyncSession, meeting_id: uuid.UUID, system: str, user: str, task: Task
) -> MeetingSummary:
    provider = get_provider()
    messages = [ChatMessage("system", system), ChatMessage("user", user)]
    last_error = ""
    for _ in range(2):
        started = time.perf_counter()
        completion = await provider.complete(messages, json_mode=True, task=task)
        record_ai_call(
            session,
            meeting_id=meeting_id,
            kind="chat",
            model=provider.chat_model,
            latency_ms=int((time.perf_counter() - started) * 1000),
            prompt_tokens=completion.prompt_tokens,
            completion_tokens=completion.completion_tokens,
        )
        try:
            return parse_summary(completion.text)
        except (ValueError, ValidationError) as exc:
            last_error = str(exc)[:500]
            messages += [
                ChatMessage("assistant", completion.text),
                ChatMessage(
                    "user", f"That JSON was invalid: {last_error}. Return valid JSON only."
                ),
            ]
    raise AIError(f"Model returned invalid summary JSON twice: {last_error}")


async def summarize_meeting(session: AsyncSession, meeting_id: uuid.UUID, title: str) -> dict:
    segments = await load_transcript(session, meeting_id)
    lines = as_lines(segments)
    if not lines:
        return MeetingSummary(
            title=title, summary="No speech was transcribed during this meeting."
        ).model_dump()

    chunks = chunk_lines(lines)
    if len(chunks) == 1:
        result = await _structured_call(
            session,
            meeting_id,
            SUMMARY_SYSTEM,
            f"Meeting: {title}\n\nTranscript:\n" + "\n".join(lines),
            "summary",
        )
    else:
        notes = []
        for i, chunk in enumerate(chunks, 1):  # map
            part = await _structured_call(
                session,
                meeting_id,
                NOTES_SYSTEM,
                f"Meeting: {title} — part {i} of {len(chunks)}\n\nTranscript:\n" + "\n".join(chunk),
                "notes",
            )
            notes.append(part.model_dump())
        result = await _structured_call(  # reduce
            session,
            meeting_id,
            MERGE_SYSTEM,
            f"Meeting: {title}\n\nPartial notes in order:\n{json.dumps(notes, indent=1)}",
            "summary",
        )
    data = result.model_dump()
    data["parts"] = len(chunks)
    return data
