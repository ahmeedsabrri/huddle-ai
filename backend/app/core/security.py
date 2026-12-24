import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import bcrypt
import jwt

from .config import settings

ALGORITHM = "HS256"


def hash_password(password: str) -> str:
    return bcrypt.hashpw(password.encode(), bcrypt.gensalt()).decode()


def verify_password(password: str, hashed: str) -> bool:
    try:
        return bcrypt.checkpw(password.encode(), hashed.encode())
    except ValueError:
        return False


def _encode(payload: dict[str, Any], secret: str, lifetime: timedelta) -> str:
    now = datetime.now(UTC)
    return jwt.encode({**payload, "iat": now, "exp": now + lifetime}, secret, ALGORITHM)


def create_access_token(user_id: uuid.UUID) -> str:
    return _encode(
        {"sub": str(user_id), "type": "access"},
        settings.secret_key,
        timedelta(minutes=settings.access_token_minutes),
    )


def create_refresh_token(user_id: uuid.UUID) -> tuple[str, str]:
    """Returns (token, jti). The jti is stored in Redis so tokens can be rotated/revoked."""
    jti = uuid.uuid4().hex
    token = _encode(
        {"sub": str(user_id), "type": "refresh", "jti": jti},
        settings.secret_key,
        timedelta(days=settings.refresh_token_days),
    )
    return token, jti


def create_room_token(user_id: uuid.UUID, name: str, meeting_id: uuid.UUID, host: bool) -> str:
    """Short-lived token the SFU verifies before letting a browser into a room."""
    return _encode(
        {"sub": str(user_id), "name": name, "meeting_id": str(meeting_id), "host": host},
        settings.room_token_secret,
        timedelta(minutes=2),
    )


def decode_token(token: str, expected_type: str) -> dict[str, Any] | None:
    try:
        payload = jwt.decode(token, settings.secret_key, algorithms=[ALGORITHM])
    except jwt.PyJWTError:
        return None
    return payload if payload.get("type") == expected_type else None
