import json

import pytest

from app.ai import AIError, Completion
from app.ai.fake import FakeProvider
from app.services import summarizer
from app.services.summarizer import chunk_lines, parse_summary

VALID = {
    "title": "Sync",
    "summary": "We talked.",
    "key_points": [],
    "decisions": ["Ship it"],
    "action_items": [{"task": "Write notes", "owner": "Alice", "due": None}],
    "open_questions": [],
}


def test_chunk_lines_respects_budget():
    lines = [f"[00:{i:02d}] A: " + "word " * 20 for i in range(30)]
    chunks = chunk_lines(lines, max_chars=500)
    assert len(chunks) > 1
    assert sum(len(c) for c in chunks) == 30
    assert all(sum(len(line) for line in c) <= 500 + 120 for c in chunks)


def test_parse_summary_accepts_fenced_json():
    parsed = parse_summary("Here you go:\n```json\n" + json.dumps(VALID) + "\n```")
    assert parsed.decisions == ["Ship it"]
    assert parsed.action_items[0].owner == "Alice"


def test_parse_summary_rejects_garbage():
    with pytest.raises(ValueError):
        parse_summary("sorry, I can't do that")


class ScriptedProvider(FakeProvider):
    def __init__(self, outputs):
        self.outputs = list(outputs)
        self.calls = []

    async def complete(self, messages, *, json_mode=False, task="answer"):
        self.calls.append(task)
        return Completion(self.outputs.pop(0))


async def test_invalid_json_is_retried_with_the_error(session, monkeypatch):
    provider = ScriptedProvider(["not json", json.dumps(VALID)])
    monkeypatch.setattr(summarizer, "get_provider", lambda: provider)
    result = await summarizer._structured_call(session, None, "sys", "user", "summary")
    assert result.title == "Sync" and len(provider.calls) == 2


async def test_gives_up_after_two_invalid_outputs(session, monkeypatch):
    provider = ScriptedProvider(["nope", '{"title": 5}'])
    monkeypatch.setattr(summarizer, "get_provider", lambda: provider)
    with pytest.raises(AIError):
        await summarizer._structured_call(session, None, "sys", "user", "summary")
