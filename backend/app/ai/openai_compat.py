"""Any OpenAI-compatible API: OpenAI, Groq, Gemini, Together, a local faster-whisper server..."""

from openai import APIError, AsyncOpenAI

from app.core.config import settings

from .base import AIError, ChatMessage, Completion, Task, Transcription


class OpenAICompatibleProvider:
    name = "openai"

    def __init__(self) -> None:
        def client(base_url: str, key: str) -> AsyncOpenAI:
            return AsyncOpenAI(
                base_url=base_url,
                api_key=key or settings.llm_api_key or "none",
                timeout=60,
                max_retries=2,
            )

        self.stt = client(settings.stt_base_url, settings.stt_api_key)
        self.llm = client(settings.llm_base_url, settings.llm_api_key)
        self.emb = client(settings.embedding_base_url, settings.embedding_api_key)
        self.stt_model = settings.stt_model
        self.chat_model = settings.chat_model
        self.embedding_model = settings.embedding_model

    async def transcribe(self, wav: bytes, duration_s: float) -> Transcription:
        kwargs = {"language": settings.stt_language} if settings.stt_language else {}
        try:
            result = await self.stt.audio.transcriptions.create(
                model=self.stt_model, file=("segment.wav", wav, "audio/wav"), **kwargs
            )
        except APIError as exc:
            raise AIError(f"Transcription failed: {exc}") from exc
        return Transcription(text=(result.text or "").strip(), duration_s=duration_s)

    async def embed(self, texts: list[str]) -> tuple[list[list[float]], int]:
        try:
            response = await self.emb.embeddings.create(model=self.embedding_model, input=texts)
        except APIError as exc:
            raise AIError(f"Embedding failed: {exc}") from exc
        vectors = [d.embedding for d in sorted(response.data, key=lambda d: d.index)]
        if vectors and len(vectors[0]) != settings.embedding_dim:
            raise AIError(
                f"Embedding model returned {len(vectors[0])} dims, EMBEDDING_DIM is "
                f"{settings.embedding_dim}. Fix .env and run `make reset-db`."
            )
        return vectors, response.usage.total_tokens if response.usage else 0

    async def complete(
        self, messages: list[ChatMessage], *, json_mode: bool = False, task: Task = "answer"
    ) -> Completion:
        kwargs = {"response_format": {"type": "json_object"}} if json_mode else {}
        try:
            response = await self.llm.chat.completions.create(
                model=self.chat_model,
                messages=[{"role": m.role, "content": m.content} for m in messages],
                temperature=0.2,
                **kwargs,
            )
        except APIError as exc:
            raise AIError(f"Chat completion failed: {exc}") from exc
        usage = response.usage
        return Completion(
            text=response.choices[0].message.content or "",
            prompt_tokens=usage.prompt_tokens if usage else 0,
            completion_tokens=usage.completion_tokens if usage else 0,
        )
