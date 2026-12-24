"""
Offline provider so the app, the demo and CI run without any API key.
- transcribe: cannot understand audio, returns an honest placeholder
- embed: hashed bag-of-words vectors (lexical, deterministic)
- complete: extractive heuristics that produce well-formed summaries and answers
"""

import hashlib
import json
import math
import re

from app.core.config import settings

from .base import ChatMessage, Completion, Task, Transcription

WORD = re.compile(r"[a-z0-9]+")
STOP = set(
    [
        "a",
        "an",
        "and",
        "are",
        "as",
        "at",
        "be",
        "by",
        "can",
        "do",
        "does",
        "for",
        "from",
        "how",
        "i",
        "in",
        "is",
        "it",
        "of",
        "on",
        "or",
        "the",
        "this",
        "to",
        "what",
        "when",
        "where",
        "which",
        "who",
        "why",
        "will",
        "with",
        "you",
        "we",
        "our",
        "they",
        "was",
        "were",
        "that",
        "have",
        "has",
        "just",
        "so",
    ]
)
LINE = re.compile(r"^\[(\d\d:\d\d)\] ([^:]+): (.+)$", re.M)


def _terms(text: str) -> set[str]:
    return {w.rstrip("s") for w in WORD.findall(text.lower()) if w not in STOP and len(w) > 2}


class FakeProvider:
    name = "fake"
    stt_model = "fake-stt"
    chat_model = "fake-extractive"
    embedding_model = "fake-hash"

    async def transcribe(self, wav: bytes, duration_s: float) -> Transcription:
        return Transcription(
            text=f"(offline mode: {duration_s:.1f}s of speech — set AI_PROVIDER=openai "
            f"for real transcription)",
            duration_s=duration_s,
        )

    async def embed(self, texts: list[str]) -> tuple[list[list[float]], int]:
        vectors = []
        for text in texts:
            vec = [0.0] * settings.embedding_dim
            for term in _terms(text):
                digest = hashlib.md5(term.encode()).digest()
                vec[int.from_bytes(digest[:4], "little") % settings.embedding_dim] += 1.0
            norm = math.sqrt(sum(v * v for v in vec)) or 1.0
            vectors.append([v / norm for v in vec])
        return vectors, sum(len(t.split()) for t in texts)

    async def complete(
        self, messages: list[ChatMessage], *, json_mode: bool = False, task: Task = "answer"
    ) -> Completion:
        prompt = messages[-1].content
        lines = LINE.findall(prompt)
        if task in ("summary", "notes"):
            return Completion(json.dumps(self._summary(lines)))
        if task == "title":
            return Completion(lines[0][2][:60] if lines else "Meeting")
        return Completion(self._answer(prompt, lines))

    @staticmethod
    def _summary(lines: list[tuple[str, str, str]]) -> dict:
        def pick(pattern: str, limit: int) -> list[tuple[str, str, str]]:
            rx = re.compile(pattern, re.I)
            return [line for line in lines if rx.search(line[2])][:limit]

        actions = pick(
            r"\b(i'll|i will|we'll|will send|will prepare|by (monday|friday|tomorrow|next))", 6
        )
        return {
            "title": lines[0][2][:60] if lines else "Meeting",
            "summary": " ".join(text for _, _, text in lines[:3])[:600]
            or "No speech was transcribed.",
            "key_points": [text for _, _, text in lines[3:8]],
            "decisions": [
                text for _, _, text in pick(r"\b(decided|agree|let's go with|we'll go)", 4)
            ],
            "action_items": [
                {"task": text, "owner": speaker, "due": None} for _, speaker, text in actions
            ],
            "open_questions": [text for _, _, text in pick(r"\?$", 4)],
        }

    @staticmethod
    def _answer(prompt: str, lines: list[tuple[str, str, str]]) -> str:
        question = prompt.rsplit("Question:", 1)[-1]
        q = _terms(question)
        scored = sorted(lines, key=lambda line: -len(q & _terms(line[2])))
        best = [line for line in scored[:2] if q & _terms(line[2])]
        if not best:
            return "That wasn't discussed in this meeting."
        return " ".join(f'{speaker} said: "{text}" [{ts}]' for ts, speaker, text in best)
