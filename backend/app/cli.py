"""Developer commands: `python -m app.cli seed`."""

import asyncio
import json
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path

from sqlalchemy import select

from app.ai import get_provider
from app.core.db import SessionLocal
from app.core.security import hash_password
from app.models import Meeting, MeetingStatus, Participant, TranscriptSegment, User
from app.services.summarizer import summarize_meeting

DEMO_PASSWORD = "huddle-demo-2026"  # local demo accounts only
DEMO_FILE = Path(__file__).resolve().parent.parent / "demo" / "launch_planning.json"


async def _user(session, email: str, name: str) -> User:
    user = await session.scalar(select(User).where(User.email == email))
    if user is None:
        user = User(email=email, name=name, password_hash=hash_password(DEMO_PASSWORD))
        session.add(user)
        await session.flush()
    return user


async def seed() -> None:
    demo = json.loads(DEMO_FILE.read_text())
    async with SessionLocal() as session:
        users = {
            "demo": await _user(session, "demo@example.com", demo["speakers"]["demo"]),
            "sara": await _user(session, "sara@example.com", demo["speakers"]["sara"]),
            "omar": await _user(session, "omar@example.com", demo["speakers"]["omar"]),
        }
        host = users["demo"]
        if await session.scalar(select(Meeting.id).where(Meeting.title == demo["title"])):
            print("Demo data already exists.")
        else:
            started = datetime.now(UTC) - timedelta(days=1)
            meeting = Meeting(
                title=demo["title"],
                host_id=host.id,
                status=MeetingStatus.PROCESSING,
                started_at=started,
                ended_at=started + timedelta(minutes=12),
            )
            session.add(meeting)
            await session.flush()
            for user in users.values():
                session.add(Participant(meeting_id=meeting.id, user_id=user.id))

            texts = [f"{demo['speakers'][who]}: {text}" for who, text in demo["lines"]]
            vectors, _ = await get_provider().embed(texts)
            clock = 4_000
            for (who, text), vector in zip(demo["lines"], vectors, strict=True):
                duration = max(2_000, len(text.split()) * 380)
                session.add(
                    TranscriptSegment(
                        meeting_id=meeting.id,
                        speaker_id=users[who].id,
                        speaker_name=demo["speakers"][who],
                        start_ms=clock,
                        end_ms=clock + duration,
                        text=text,
                        embedding=vector,
                    )
                )
                clock += duration + 1_200
            await session.flush()
            meeting.summary = await summarize_meeting(session, meeting.id, meeting.title)
            meeting.status = MeetingStatus.READY
            session.add(Meeting(title="Weekly product sync", host_id=host.id))
            await session.commit()
            print(f"Created demo meeting '{demo['title']}' and 'Weekly product sync'.")
    print(
        f"Log in with demo@example.com / {DEMO_PASSWORD} "
        f"(also sara@example.com and omar@example.com)"
    )


if __name__ == "__main__":
    command = sys.argv[1] if len(sys.argv) > 1 else ""
    if command != "seed":
        sys.exit("usage: python -m app.cli seed")
    asyncio.run(seed())
