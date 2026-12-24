import uuid

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.db import get_session
from app.core.redis import get_redis
from app.core.security import (
    create_access_token,
    create_refresh_token,
    decode_token,
    hash_password,
    verify_password,
)
from app.models import User
from app.schemas import LoginIn, RegisterIn, UserOut

from .deps import ACCESS_COOKIE, REFRESH_COOKIE, current_user

router = APIRouter(prefix="/api/auth", tags=["auth"])
REFRESH_TTL = settings.refresh_token_days * 86400


async def _issue_tokens(response: Response, user_id: uuid.UUID) -> None:
    access = create_access_token(user_id)
    refresh, jti = create_refresh_token(user_id)
    # Allow-list of live refresh tokens: rotation and logout simply delete the key.
    await get_redis().set(f"refresh:{jti}", str(user_id), ex=REFRESH_TTL)
    common = {"httponly": True, "secure": settings.cookie_secure, "samesite": "lax"}
    response.set_cookie(
        ACCESS_COOKIE, access, max_age=settings.access_token_minutes * 60, path="/", **common
    )
    response.set_cookie(REFRESH_COOKIE, refresh, max_age=REFRESH_TTL, path="/api/auth", **common)


def _clear_tokens(response: Response) -> None:
    response.delete_cookie(ACCESS_COOKIE, path="/")
    response.delete_cookie(REFRESH_COOKIE, path="/api/auth")


@router.post("/register", response_model=UserOut, status_code=201)
async def register(
    body: RegisterIn, response: Response, session: AsyncSession = Depends(get_session)
):
    email = body.email.lower()
    if await session.scalar(select(User.id).where(User.email == email)):
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, "An account with this email already exists."
        )
    user = User(email=email, name=body.name.strip(), password_hash=hash_password(body.password))
    session.add(user)
    await session.commit()
    await _issue_tokens(response, user.id)
    return user


@router.post("/login", response_model=UserOut)
async def login(body: LoginIn, response: Response, session: AsyncSession = Depends(get_session)):
    user = await session.scalar(select(User).where(User.email == body.email.lower()))
    if user is None or not verify_password(body.password, user.password_hash):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid email or password.")
    await _issue_tokens(response, user.id)
    return user


@router.post("/refresh")
async def refresh(request: Request, response: Response):
    payload = decode_token(request.cookies.get(REFRESH_COOKIE) or "", "refresh")
    # GETDEL makes rotation atomic: a refresh token works exactly once.
    if not payload or not await get_redis().getdel(f"refresh:{payload['jti']}"):
        _clear_tokens(response)
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Session expired.")
    await _issue_tokens(response, uuid.UUID(payload["sub"]))
    return {"detail": "ok"}


@router.post("/logout", status_code=204)
async def logout(request: Request, response: Response):
    payload = decode_token(request.cookies.get(REFRESH_COOKIE) or "", "refresh")
    if payload:
        await get_redis().delete(f"refresh:{payload['jti']}")
    _clear_tokens(response)


@router.get("/me", response_model=UserOut)
async def me(user: User = Depends(current_user)):
    return user
