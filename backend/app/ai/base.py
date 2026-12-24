from dataclasses import dataclass
from typing import Literal, Protocol

Task = Literal["summary", "notes", "answer", "title"]


class AIError(Exception):
    """The model provider failed (network, auth, rate limit, bad output)."""


@dataclass
class ChatMessage:
    role: Literal["system", "user", "assistant"]
    content: str


@dataclass
class Completion:
    text: str
    prompt_tokens: int = 0
    completion_tokens: int = 0


@dataclass
class Transcription:
    text: str
    duration_s: float


class AIProvider(Protocol):
    name: str
    stt_model: str
    chat_model: str
    embedding_model: str

    async def transcribe(self, wav: bytes, duration_s: float) -> Transcription: ...

    async def embed(self, texts: list[str]) -> tuple[list[list[float]], int]: ...

    async def complete(
        self, messages: list[ChatMessage], *, json_mode: bool = False, task: Task = "answer"
    ) -> Completion: ...
