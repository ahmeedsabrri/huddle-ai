import jwt

from app.core.config import settings


async def test_auth_flow_with_refresh_rotation(alice):
    me = await alice.get("/api/auth/me")
    assert me.status_code == 200 and me.json()["name"] == "Alice"

    old_refresh = alice.cookies.get("huddle_refresh")
    assert (await alice.post("/api/auth/refresh")).status_code == 200
    # The old refresh token was consumed by rotation and can't be replayed.
    alice.cookies.set("huddle_refresh", old_refresh, path="/api/auth")
    assert (await alice.post("/api/auth/refresh")).status_code == 401

    assert (await alice.post("/api/auth/logout")).status_code == 204


async def test_login_rejects_wrong_password(alice):
    response = await alice.post(
        "/api/auth/login", json={"email": "alice@example.com", "password": "wrong-password"}
    )
    assert response.status_code == 401


async def test_requires_authentication(arq):
    from httpx import ASGITransport, AsyncClient

    from app.main import app

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://t") as anon:
        assert (await anon.get("/api/meetings")).status_code == 401


async def test_meeting_lifecycle(alice, bob, arq):
    created = (await alice.post("/api/meetings", json={"title": "Design review"})).json()
    assert created["status"] == "scheduled" and created["is_host"]
    meeting_id, code = created["id"], created["code"]

    # Bob can't see it until he joins with the code.
    assert (await bob.get(f"/api/meetings/{meeting_id}")).status_code == 404
    lobby = await bob.get(f"/api/meetings/by-code/{code}")
    assert lobby.json()["title"] == "Design review" and not lobby.json()["is_host"]

    joined = (await bob.post(f"/api/meetings/by-code/{code}/join")).json()
    assert joined["meeting"]["status"] == "live"
    claims = jwt.decode(joined["room_token"], settings.room_token_secret, algorithms=["HS256"])
    assert claims["meeting_id"] == meeting_id and claims["name"] == "Bob" and not claims["host"]

    assert (await bob.get(f"/api/meetings/{meeting_id}")).status_code == 200
    assert [m["id"] for m in (await bob.get("/api/meetings")).json()] == [meeting_id]

    # Only the host can end it; ending queues the AI summary.
    assert (await bob.post(f"/api/meetings/{meeting_id}/end")).status_code == 403
    ended = await alice.post(f"/api/meetings/{meeting_id}/end")
    assert ended.json()["status"] == "processing"
    assert arq.jobs == [("summarize_meeting_job", (meeting_id,), {})]

    assert (await bob.post(f"/api/meetings/by-code/{code}/join")).status_code == 409
    detail = (await alice.get(f"/api/meetings/{meeting_id}")).json()
    assert detail["participants"] == ["Bob"]


async def test_unknown_code_is_404(alice):
    assert (await alice.get("/api/meetings/by-code/zzz-zzzz-zzz")).status_code == 404
