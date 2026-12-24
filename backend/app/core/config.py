from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """All configuration comes from environment variables (see .env.example)."""

    model_config = SettingsConfigDict(env_file=None, extra="ignore")

    secret_key: str = "insecure-dev-secret"
    room_token_secret: str = "insecure-room-secret"
    cookie_secure: bool = False
    access_token_minutes: int = 15
    refresh_token_days: int = 7

    postgres_db: str = "huddle"
    postgres_user: str = "huddle"
    postgres_password: str = "huddle"
    postgres_host: str = "db"
    postgres_port: int = 5432
    redis_url: str = "redis://redis:6379/0"

    audio_dir: str = "/data/audio"

    ai_provider: str = "fake"
    stt_base_url: str = "https://api.openai.com/v1"
    stt_api_key: str = ""
    stt_model: str = "whisper-1"
    stt_language: str = ""
    llm_base_url: str = "https://api.openai.com/v1"
    llm_api_key: str = ""
    chat_model: str = "gpt-4o-mini"
    embedding_base_url: str = "https://api.openai.com/v1"
    embedding_api_key: str = ""
    embedding_model: str = "text-embedding-3-small"
    embedding_dim: int = 1536

    price_stt_per_minute: float = 0.0
    price_input_per_1m: float = 0.0
    price_output_per_1m: float = 0.0
    price_embedding_per_1m: float = 0.0

    @property
    def database_url(self) -> str:
        return (
            f"postgresql+asyncpg://{self.postgres_user}:{self.postgres_password}"
            f"@{self.postgres_host}:{self.postgres_port}/{self.postgres_db}"
        )


@lru_cache
def get_settings() -> Settings:
    return Settings()


settings = get_settings()
