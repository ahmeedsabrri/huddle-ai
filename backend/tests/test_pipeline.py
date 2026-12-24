"""End-to-end: audio WebSocket → VAD → transcription job → summary job → Q&A and search."""

import json
import uuid

from starlette.testclient import TestClient

from app.main import app
from app.models import Meeting, MeetingStatus, TranscriptSegment
from app.services import transcript as transcript_service
from app.worker import summarize_meeting_job, transcribe_segment_job

from .test_audio import silence, tone

LINES = [
    ("Alice", "Let's decide the launch date for the mobile app today."),
    ("Bob", "I need two weeks to finish the payments migration."),
    ("Alice", "Then we decided to launch on March seventeenth."),
    ("Bob", "I'll send the migration report by Friday."),
    ("Alice", "Who owns the release notes?"),
]


async def _live_meeting(alice, bob):
    meeting = (await alice.post("/api/meetings", json={"title": "Launch sync"})).json()
    await alice.post(f"/api/meetings/by-code/{meeting['code']}/join")
    await bob.post(f"/api/meetings/by-code/{meeting['code']}/join")
    return meeting


async def test_audio_stream_is_segmented_and_transcribed(alice, bob, arq, session, monkeypatch):
    meeting = await _live_meeting(alice, bob)
    published = []

    async def fake_publish(meeting_id, event_type, data):
        published.append((event_type, data))

    monkeypatch.setattr(transcript_service, "publish", fake_publish)

    pcm = silence(400) + tone(1500) + silence(1000) + tone(1000) + silence(900)
    with TestClient(app) as client:
        app.state.arq = arq  # TestClient's lifespan replaced it with a real pool
        client.cookies.set("huddle_access", bob.cookies.get("huddle_access"))
        with client.websocket_connect(f"/ws/meetings/{meeting['id']}/audio") as ws:
            for i in range(0, len(pcm), 3200):
                ws.send_bytes(pcm[i : i + 3200])

    jobs = [kwargs for name, _, kwargs in arq.jobs if name == "transcribe_segment_job"]
    assert len(jobs) == 2
    assert jobs[0]["speaker_name"] == "Bob" and jobs[0]["start_ms"] < jobs[1]["start_ms"]

    for job in jobs:
        await transcribe_segment_job({"job_try": 1}, **job)

    transcript = (await alice.get(f"/api/meetings/{meeting['id']}/transcript")).json()
    assert len(transcript) == 2
    assert transcript[0]["speaker_name"] == "Bob" and "offline mode" in transcript[0]["text"]
    assert [event for event, _ in published] == ["segment", "segment"]
    # Audio files are deleted once transcribed.
    assert not any(__import__("os").path.exists(job["wav_path"]) for job in jobs)


async def test_audio_socket_rejects_outsiders(alice, arq):
    meeting = (await alice.post("/api/meetings", json={"title": "Private"})).json()
    with TestClient(app) as client:
        try:
            with client.websocket_connect(f"/ws/meetings/{meeting['id']}/audio"):
                raise AssertionError("connection should have been refused")
        except Exception as exc:  # starlette raises WebSocketDisconnect on refusal
            assert "1008" in repr(exc) or "WebSocketDisconnect" in type(exc).__name__


async def _seed_transcript(session, meeting_id):
    from app.ai import get_provider

    vectors, _ = await get_provider().embed([text for _, text in LINES])
    for i, ((speaker, text), vector) in enumerate(zip(LINES, vectors, strict=True)):
        session.add(
            TranscriptSegment(
                meeting_id=uuid.UUID(meeting_id),
                speaker_name=speaker,
                start_ms=i * 15_000,
                end_ms=i * 15_000 + 5_000,
                text=text,
                embedding=vector,
            )
        )
    await session.commit()


async def test_summary_qa_and_search(alice, bob, arq, session, monkeypatch):
    meeting = await _live_meeting(alice, bob)
    await _seed_transcript(session, meeting["id"])
    await alice.post(f"/api/meetings/{meeting['id']}/end")

    import app.worker as worker

    async def no_publish(*args, **kwargs):
        return None

    monkeypatch.setattr(worker, "publish", no_publish)
    await summarize_meeting_job({"job_try": 1}, meeting["id"])

    detail = (await alice.get(f"/api/meetings/{meeting['id']}")).json()
    assert detail["status"] == "ready"
    summary = detail["summary"]
    assert any("March seventeenth" in d for d in summary["decisions"])
    assert summary["action_items"][0]["owner"] == "Bob"
    assert summary["open_questions"] == ["Who owns the release notes?"]

    answer = (
        await bob.post(
            f"/api/meetings/{meeting['id']}/ask", json={"question": "When is the launch date?"}
        )
    ).json()
    assert "March seventeenth" in answer["answer"]
    assert answer["citations"] and answer["citations"][0]["timestamp"].count(":") == 1

    hits = (await bob.get("/api/search", params={"q": "payments migration"})).json()
    assert hits[0]["meeting_title"] == "Launch sync" and "payments" in hits[0]["text"]

    usage = (await alice.get(f"/api/meetings/{meeting['id']}/usage")).json()
    assert {row["kind"] for row in usage["by_kind"]} >= {"chat"}


async def test_search_only_covers_accessible_meetings(alice, bob, arq, session):
    meeting = (await alice.post("/api/meetings", json={"title": "Secret"})).json()
    await _seed_transcript(session, meeting["id"])
    assert (await bob.get("/api/search", params={"q": "payments"})).json() == []
    assert (await alice.get("/api/search", params={"q": "payments"})).json()


async def test_empty_meeting_gets_a_placeholder_summary(alice, arq, session):
    meeting = (await alice.post("/api/meetings", json={"title": "Silent"})).json()
    await summarize_meeting_job({"job_try": 1}, meeting["id"])
    row = await session.get(Meeting, uuid.UUID(meeting["id"]))
    assert row.status == MeetingStatus.READY and "No speech" in row.summary["summary"]
    json.dumps(row.summary)
