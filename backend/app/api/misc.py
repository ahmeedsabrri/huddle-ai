from fastapi import APIRouter, Depends, Query
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_session
from app.models import User
from app.services.qa import search_meetings

from .deps import current_user

router = APIRouter(prefix="/api", tags=["misc"])


@router.get("/health")
async def health(session: AsyncSession = Depends(get_session)):
    await session.execute(text("SELECT 1"))
    return {"status": "ok"}


@router.get("/search")
async def search(
    q: str = Query(min_length=1, max_length=500),
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
):
    """Semantic search over every transcript the user has access to."""
    return await search_meetings(session, user.id, q)
