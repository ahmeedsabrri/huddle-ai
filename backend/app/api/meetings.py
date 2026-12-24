from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import func, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_session
from app.core.security import create_room_token
from app.models import AICall, Meeting, MeetingStatus, Participant, User
from app.schemas import AskIn, JoinOut, MeetingCreate, MeetingDetail, MeetingOut
from app.services.events import publish
from app.services.qa import ask_meeting
from app.services.transcript import load_transcript, segment_dict

from .deps import current_user, get_meeting_for_user

router = APIRouter(prefix="/api/meetings", tags=["meetings"])
SUMMARY_DELAY_S = 6  # let in-flight transcription jobs land before summarising


def meeting_out(meeting: Meeting, user: User) -> MeetingOut:
    return MeetingOut(
        id=meeting.id,
        code=meeting.code,
        title=meeting.title,
        status=meeting.status,
        host_id=meeting.host_id,
        host_name=meeting.host.name,
        started_at=meeting.started_at,
        ended_at=meeting.ended_at,
        created_at=meeting.created_at,
        is_host=meeting.host_id == user.id,
    )


@router.post("", response_model=MeetingOut, status_code=201)
async def create_meeting(
    body: MeetingCreate,
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
):
    meeting = Meeting(title=body.title.strip(), host_id=user.id)
    session.add(meeting)
    await session.commit()
    await session.refresh(meeting, ["host", "created_at"])
    return meeting_out(meeting, user)


@router.get("", response_model=list[MeetingOut])
async def list_meetings(
    user: User = Depends(current_user), session: AsyncSession = Depends(get_session)
):
    joined = select(Participant.meeting_id).where(Participant.user_id == user.id)
    meetings = await session.scalars(
        select(Meeting)
        .where(or_(Meeting.host_id == user.id, Meeting.id.in_(joined)))
        .order_by(Meeting.created_at.desc())
        .limit(100)
    )
    return [meeting_out(m, user) for m in meetings]


@router.get("/by-code/{code}", response_model=MeetingOut)
async def meeting_by_code(
    code: str, user: User = Depends(current_user), session: AsyncSession = Depends(get_session)
):
    """Lobby info. Anyone signed in with the link can see the title (like a meeting invite)."""
    meeting = await session.scalar(select(Meeting).where(Meeting.code == code.lower()))
    if meeting is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No meeting with this code.")
    return meeting_out(meeting, user)


@router.post("/by-code/{code}/join", response_model=JoinOut)
async def join_meeting(
    code: str, user: User = Depends(current_user), session: AsyncSession = Depends(get_session)
):
    meeting = await session.scalar(select(Meeting).where(Meeting.code == code.lower()))
    if meeting is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No meeting with this code.")
    if meeting.status not in (MeetingStatus.SCHEDULED, MeetingStatus.LIVE):
        raise HTTPException(status.HTTP_409_CONFLICT, "This meeting has already ended.")

    if meeting.status == MeetingStatus.SCHEDULED:
        meeting.status = MeetingStatus.LIVE
        meeting.started_at = datetime.now(UTC)
    await session.execute(
        insert(Participant)
        .values(meeting_id=meeting.id, user_id=user.id)
        .on_conflict_do_nothing(constraint="uq_participant")
    )
    await session.commit()
    token = create_room_token(user.id, user.name, meeting.id, host=meeting.host_id == user.id)
    return JoinOut(meeting=meeting_out(meeting, user), room_token=token)


@router.get("/{meeting_id}", response_model=MeetingDetail)
async def meeting_detail(
    meeting: Meeting = Depends(get_meeting_for_user),
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
):
    names = await session.scalars(
        select(User.name)
        .join(Participant, Participant.user_id == User.id)
        .where(Participant.meeting_id == meeting.id)
        .order_by(Participant.joined_at)
    )
    return MeetingDetail(
        **meeting_out(meeting, user).model_dump(),
        summary=meeting.summary,
        error=meeting.error,
        participants=list(names),
    )


@router.get("/{meeting_id}/transcript")
async def transcript(
    meeting: Meeting = Depends(get_meeting_for_user), session: AsyncSession = Depends(get_session)
):
    return [segment_dict(s) for s in await load_transcript(session, meeting.id)]


@router.post("/{meeting_id}/end", response_model=MeetingOut)
async def end_meeting(
    request: Request,
    meeting: Meeting = Depends(get_meeting_for_user),
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
):
    if meeting.host_id != user.id:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only the host can end the meeting.")
    if meeting.status not in (MeetingStatus.SCHEDULED, MeetingStatus.LIVE):
        raise HTTPException(status.HTTP_409_CONFLICT, "Meeting already ended.")
    meeting.status = MeetingStatus.PROCESSING
    meeting.ended_at = datetime.now(UTC)
    await session.commit()
    # Tell browsers and the SFU, then summarise once pending transcriptions are done.
    await publish(meeting.id, "meeting.ended", {"meeting_id": str(meeting.id)})
    await request.app.state.arq.enqueue_job(
        "summarize_meeting_job", str(meeting.id), _defer_by=SUMMARY_DELAY_S
    )
    return meeting_out(meeting, user)


@router.post("/{meeting_id}/summarize", response_model=MeetingOut)
async def regenerate_summary(
    request: Request,
    meeting: Meeting = Depends(get_meeting_for_user),
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
):
    if meeting.host_id != user.id:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only the host can regenerate the summary.")
    if meeting.status not in (MeetingStatus.READY, MeetingStatus.FAILED):
        raise HTTPException(status.HTTP_409_CONFLICT, "The meeting must be finished first.")
    meeting.status = MeetingStatus.PROCESSING
    await session.commit()
    await request.app.state.arq.enqueue_job("summarize_meeting_job", str(meeting.id))
    return meeting_out(meeting, user)


@router.post("/{meeting_id}/ask")
async def ask(
    body: AskIn,
    meeting: Meeting = Depends(get_meeting_for_user),
    session: AsyncSession = Depends(get_session),
):
    return await ask_meeting(session, meeting, body.question)


@router.get("/{meeting_id}/usage")
async def usage(
    meeting: Meeting = Depends(get_meeting_for_user), session: AsyncSession = Depends(get_session)
):
    rows = await session.execute(
        select(
            AICall.kind,
            func.count(AICall.id),
            func.coalesce(func.sum(AICall.audio_seconds), 0),
            func.coalesce(func.sum(AICall.prompt_tokens + AICall.completion_tokens), 0),
            func.coalesce(func.avg(AICall.latency_ms), 0),
            func.coalesce(func.sum(AICall.cost_usd), 0),
        )
        .where(AICall.meeting_id == meeting.id)
        .group_by(AICall.kind)
        .order_by(AICall.kind)
    )
    by_kind = [
        {
            "kind": kind,
            "calls": calls,
            "audio_seconds": round(float(audio), 1),
            "tokens": int(tokens),
            "avg_latency_ms": round(float(latency)),
            "cost_usd": float(cost),
        }
        for kind, calls, audio, tokens, latency, cost in rows
    ]
    return {"by_kind": by_kind, "total_cost_usd": round(sum(r["cost_usd"] for r in by_kind), 6)}


@router.delete("/{meeting_id}", status_code=204)
async def delete_meeting(
    meeting: Meeting = Depends(get_meeting_for_user),
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
):
    if meeting.host_id != user.id:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only the host can delete the meeting.")
    if meeting.status == MeetingStatus.LIVE:
        await publish(meeting.id, "meeting.ended", {"meeting_id": str(meeting.id)})
    await session.delete(meeting)
    await session.commit()
