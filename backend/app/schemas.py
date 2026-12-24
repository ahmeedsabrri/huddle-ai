import uuid
from datetime import datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, EmailStr, Field

from app.models import MeetingStatus


class RegisterIn(BaseModel):
    email: EmailStr
    name: str = Field(min_length=1, max_length=120)
    password: str = Field(min_length=8, max_length=128)


class LoginIn(BaseModel):
    email: EmailStr
    password: str


class UserOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: uuid.UUID
    email: str
    name: str


class MeetingCreate(BaseModel):
    title: str = Field(default="Untitled meeting", min_length=1, max_length=200)


class MeetingOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: uuid.UUID
    code: str
    title: str
    status: MeetingStatus
    host_id: uuid.UUID
    host_name: str
    started_at: datetime | None
    ended_at: datetime | None
    created_at: datetime
    is_host: bool = False


class MeetingDetail(MeetingOut):
    summary: dict[str, Any] | None
    error: str
    participants: list[str]


class JoinOut(BaseModel):
    meeting: MeetingOut
    room_token: str
    signal_url: str = "/ws/signal"


class AskIn(BaseModel):
    question: str = Field(min_length=1, max_length=2000)
