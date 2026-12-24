import uuid

from fastapi import Depends, HTTPException, Request, WebSocket, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import SessionLocal, get_session
from app.core.security import decode_token
from app.models import Meeting, Participant, User

ACCESS_COOKIE = "huddle_access"
REFRESH_COOKIE = "huddle_refresh"


async def _user_from_token(session: AsyncSession, token: str | None) -> User | None:
    payload = decode_token(token, "access") if token else None
    if not payload:
        return None
    return await session.get(User, uuid.UUID(payload["sub"]))


async def current_user(request: Request, session: AsyncSession = Depends(get_session)) -> User:
    user = await _user_from_token(session, request.cookies.get(ACCESS_COOKIE))
    if user is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Not authenticated")
    return user


async def ws_user(websocket: WebSocket) -> User | None:
    async with SessionLocal() as session:
        return await _user_from_token(session, websocket.cookies.get(ACCESS_COOKIE))


async def can_access(session: AsyncSession, meeting: Meeting, user: User) -> bool:
    if meeting.host_id == user.id:
        return True
    participant_id = await session.scalar(
        select(Participant.id).where(
            Participant.meeting_id == meeting.id, Participant.user_id == user.id
        )
    )
    return participant_id is not None


async def get_meeting_for_user(
    meeting_id: uuid.UUID,
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
) -> Meeting:
    meeting = await session.get(Meeting, meeting_id)
    # 404 rather than 403 so meeting ids can't be probed.
    if meeting is None or not await can_access(session, meeting, user):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Meeting not found")
    return meeting
