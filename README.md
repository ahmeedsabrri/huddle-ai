<div align="center">

# Huddle

**Video meetings that take their own notes.**<br/>
Real-time video calls on a mediasoup SFU, live transcription per speaker, and when the meeting ends: an AI summary with decisions and action items, Q&A with timestamped citations, and semantic search across every meeting.

[![CI](https://github.com/ahmeedsabrri/huddle-ai/actions/workflows/ci.yml/badge.svg)](https://github.com/ahmeedsabrri/huddle-ai/actions/workflows/ci.yml)
![FastAPI](https://img.shields.io/badge/FastAPI-async-009688?logo=fastapi&logoColor=white)
![mediasoup](https://img.shields.io/badge/WebRTC-mediasoup%20SFU-333?logo=webrtc&logoColor=white)
![Next.js](https://img.shields.io/badge/Next.js-16-000000?logo=nextdotjs&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-pgvector-4169E1?logo=postgresql&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)
![License](https://img.shields.io/badge/license-MIT-green)

![Meeting room with live transcript](docs/room.jpg)

</div>

---

## Features

- **Multi-party video calls.** A Node.js **mediasoup SFU**: each participant uploads one stream, the server forwards it to everyone else. It uses a single UDP/TCP media port (`WebRtcServer`), highlights the active speaker, shows mute and camera state, and authenticates with short-lived room tokens.
- **Live transcription, labelled by speaker.** Each browser streams its own microphone as 16 kHz PCM, captured with an AudioWorklet. The server detects speech with a **voice activity detector (VAD)**, cuts the audio into utterances and sends each one to **Whisper**. Lines appear for everyone within seconds, and speaker labels come for free because each person has their own stream.
- **Event-driven pipeline.**
  - The WebSocket handler pushes each utterance to an **arq** job queue on Redis.
  - Workers run speech-to-text and embeddings, then publish the result on **Redis pub/sub**.
  - Every API replica fans it out to browsers, and the SFU listens on the same channel to close rooms when a meeting ends.
- **AI meeting summary with validated structured output.**
  - The summary includes key points, decisions, action items (owner and due date) and open questions.
  - The model's JSON is validated with **Pydantic**, and invalid output is retried once with the validation error.
  - Long meetings are summarised with **map-reduce**: each transcript chunk becomes notes, and the notes are merged into one summary.
- **"Ask the meeting".** Questions are answered from the transcript with `[mm:ss]` citations that jump to the exact line. Short meetings send the full transcript; long ones use vector retrieval with neighbouring lines added for context.
- **Semantic search across meetings.** pgvector (HNSW, cosine) over every utterance you have access to, with deep links into the transcript.
- **Privacy by design.** Audio is deleted as soon as it's transcribed; only the text is kept. Non-participants get a 404, and WebSockets check meeting membership.
- **Secure authentication.** JWT access tokens in httpOnly cookies. Refresh tokens are rotated through a Redis allow-list using atomic `GETDEL`, so each one works exactly once.
- **Cost and latency tracking.** Every speech-to-text, chat and embedding call is stored with audio seconds, tokens, latency and estimated cost.
- **Works with any model provider.** Each capability can use a different OpenAI-compatible provider, for example Groq for speech-to-text, OpenAI for chat and embeddings, or a local Whisper server. An **offline provider** runs the whole app and CI without API keys.

![AI summary page](docs/summary.jpg)

## Architecture

```mermaid
flowchart LR
    B[Browser<br/>Next.js 16] -->|HTTP · WebSockets :8080| N[nginx]
    B <-->|RTP media<br/>UDP/TCP :40000| S
    N -->|/ws/signal| S[mediasoup SFU<br/>Node · TypeScript]
    N -->|/api · /ws/meetings| A[FastAPI<br/>uvicorn]
    N -->|/| F[Next.js server]
    A -->|enqueue utterance| R[(Redis<br/>arq · pub/sub)]
    R --> W[arq worker]
    W -->|Whisper · LLM · embeddings| L[AI providers]
    W -->|segments + vectors| P[(PostgreSQL<br/>+ pgvector)]
    A --> P
    W -->|publish segment| R
    R -->|fan-out| A
    R -->|meeting.ended| S
```

nginx is the single entry point for every HTTP and WebSocket route. The SFU also publishes **one** UDP/TCP port, because WebRTC media goes directly from browsers to the media server.

### Life of a sentence

```
mic ─► AudioWorklet (48 kHz → 16 kHz PCM) ─► WS /ws/meetings/{id}/audio ─► nginx ─► FastAPI
FastAPI: VAD (adaptive noise floor, 700 ms silence, 15 s max, 240 ms pre-roll)
       ─► WAV on a shared volume ─► arq job
worker:  Whisper ─► drop known hallucinations ─► embed ─► INSERT segment ─► delete audio
       ─► PUBLISH meeting:{id}:events
FastAPI: every subscriber's WS /ws/meetings/{id}/events ─► live transcript in every browser
```

### When the host ends the meeting

1. The meeting status becomes `processing`, and `meeting.ended` is published.
2. Browsers redirect to the summary page, and the **SFU closes the room**.
3. The summary job is queued with a short delay so in-flight transcriptions land first.
4. The model returns JSON, Pydantic validates it (with one retry), the result is stored, and `summary.ready` is published.

## Tech stack

| Layer | Technology |
|---|---|
| Frontend | Next.js 16, React 19, TypeScript, Tailwind CSS 4, TanStack Query, mediasoup-client, AudioWorklet |
| Media server | Node.js 22, TypeScript, mediasoup 3 (SFU, WebRtcServer, ActiveSpeakerObserver), ws |
| API | Python 3.12, FastAPI (async), SQLAlchemy 2 (async), Alembic, Pydantic v2, PyJWT |
| AI | Whisper speech-to-text, LLM structured output, embeddings (OpenAI-compatible), numpy VAD |
| Data and messaging | PostgreSQL 16 with pgvector (HNSW), Redis 7 (arq queue, pub/sub, token allow-list) |
| Infrastructure | Docker, Docker Compose, nginx, Makefile, GitHub Actions |
| Quality | pytest (21 tests, real Postgres and Redis), ruff, tsc |

## Quick start

**Requirements:** Docker with Compose v2, and `make`.

```bash
git clone https://github.com/ahmeedsabrri/huddle-ai.git
cd huddle-ai
make up      # creates .env with random secrets, builds and starts everything
make seed    # optional: demo users + a finished meeting with transcript and AI summary
```

Open **http://localhost:8080** and sign in with `demo@example.com` / `huddle-demo-2026`.

**Try a real call:** open the invite link in a second browser (or a private window) signed in as `sara@example.com` (same password). A user who joins from a second tab replaces their first connection, on purpose.

> By default the app uses the offline `fake` provider: transcript lines are placeholders, and summaries are extractive. Add API keys (next section) for real transcription and summaries.

### Connect real AI models

Each capability can point at a different OpenAI-compatible provider in `.env`.

<details>
<summary><b>Groq for speech-to-text (free tier) + OpenAI for chat and embeddings</b></summary>

```env
AI_PROVIDER=openai
STT_BASE_URL=https://api.groq.com/openai/v1
STT_API_KEY=gsk_...
STT_MODEL=whisper-large-v3-turbo

LLM_BASE_URL=https://api.openai.com/v1
LLM_API_KEY=sk-...
CHAT_MODEL=gpt-4o-mini

EMBEDDING_BASE_URL=https://api.openai.com/v1
EMBEDDING_API_KEY=sk-...
EMBEDDING_MODEL=text-embedding-3-small
EMBEDDING_DIM=1536
```
</details>

<details>
<summary><b>OpenAI only</b></summary>

```env
AI_PROVIDER=openai
STT_API_KEY=sk-...
STT_MODEL=whisper-1
LLM_API_KEY=sk-...
EMBEDDING_API_KEY=sk-...
```
</details>

Run `make restart` afterwards, or `make reset-db` if you changed `EMBEDDING_DIM`. Check your provider's docs for current model names.

### Joining from other devices

Browsers send media directly to the SFU at `MEDIASOUP_ANNOUNCED_ADDRESS:RTC_PORT`. `127.0.0.1` only works on the same machine. To join from your phone or another laptop on the same network, set it to your LAN IP. On a server, set it to the public IP, open port `40000` for UDP and TCP, and serve the app over HTTPS (browsers only allow camera and mic access on secure origins).

## Make commands

| Command | What it does |
|---|---|
| `make up` | Build and start the full stack |
| `make dev` | Hot reload: `uvicorn --reload`, `next dev`, `tsx watch`, `arq --watch` |
| `make down` / `make restart` | Stop / restart |
| `make logs s=worker` | Follow logs for all services or one service |
| `make seed` | Demo users + a finished demo meeting |
| `make test` | Backend tests against real PostgreSQL and Redis |
| `make lint` | ruff + tsc for the API, the SFU and the frontend |
| `make migrate` / `make migration m="…"` | Apply / create Alembic migrations |
| `make shell` / `make dbshell` | Python shell / psql |
| `make reset-db` | Recreate the database (after changing `EMBEDDING_DIM`) |
| `make clean` | Stop everything and delete all volumes |

## Project structure

```
huddle-ai/
├── Makefile · docker-compose.yml · docker-compose.dev.yml · .env.example
├── nginx/                     # single entry point: HTTP, API, both WebSocket routes, headers
├── sfu/                       # mediasoup media server (TypeScript)
│   └── src/
│       ├── server.ts          # HTTP + WS signaling, room-token auth, Redis listener
│       ├── room.ts            # Room/Peer: transports, produce/consume, active speaker
│       └── config.ts          # codecs, announced address, ports
├── backend/                   # FastAPI
│   ├── app/
│   │   ├── api/               # auth, meetings, search, WebSockets (audio ingest + events)
│   │   ├── ai/                # provider interface, OpenAI-compatible + offline providers
│   │   ├── services/          # VAD segmenter, transcription, summarizer (map-reduce), Q&A
│   │   ├── models/            # SQLAlchemy models (pgvector column + HNSW index)
│   │   ├── worker.py          # arq jobs: transcribe_segment, summarize_meeting
│   │   └── cli.py             # demo seed
│   ├── alembic/               # migrations
│   ├── demo/                  # scripted demo meeting
│   └── tests/                 # VAD, summarizer, API, end-to-end pipeline
└── frontend/                  # Next.js
    ├── app/                   # meetings dashboard, lobby + room (/m/[code]), summary page
    ├── components/            # RoomView, VideoTile, TranscriptPanel…
    └── lib/                   # useRoom (mediasoup-client), AudioCapture (worklet), signaling
```

## API

REST endpoints live under `/api` (interactive docs at `/api/docs`). Authentication uses httpOnly cookies.

| Method | Endpoint | Notes |
|---|---|---|
| POST | `/auth/register` · `/auth/login` · `/auth/refresh` · `/auth/logout` | refresh rotation |
| GET | `/auth/me` | |
| GET / POST | `/meetings` | your meetings / create |
| GET | `/meetings/by-code/{code}` | lobby info |
| POST | `/meetings/by-code/{code}/join` | → short-lived **room token** for the SFU |
| GET | `/meetings/{id}` · `/meetings/{id}/transcript` · `/meetings/{id}/usage` | participants only |
| POST | `/meetings/{id}/end` · `/meetings/{id}/summarize` | host only |
| POST | `/meetings/{id}/ask` | Q&A with timestamp citations |
| GET | `/search?q=` | semantic search across your meetings |
| WS | `/ws/meetings/{id}/audio` | browser → server, 16 kHz PCM |
| WS | `/ws/meetings/{id}/events` | server → browser, live events |
| WS | `/ws/signal?token=` | mediasoup signaling (SFU) |

## Design decisions

- **SFU instead of a peer-to-peer mesh.** In a mesh, every participant uploads N−1 streams, which falls apart after 3 or 4 people. With an SFU, each person uploads once and the server forwards, so bandwidth grows linearly.
- **One audio stream per speaker instead of transcribing the mixed call.** Each person's audio arrives separately, so transcripts are labelled correctly with no diarization model, and overlapping speech doesn't get garbled.
- **VAD before speech-to-text.** Sending every 100 ms frame to Whisper would be slow, expensive and inaccurate. Cutting the audio at natural pauses gives Whisper complete sentences and skips silence entirely. The noise floor is the 5th percentile of recent loudness, so steady background noise (fans, hum) isn't mistaken for speech.
- **A queue between the WebSocket and the AI.** Audio ingest never waits on a model. A slow or failing provider delays transcripts but never drops audio, and jobs retry with backoff.
- **Redis pub/sub for fan-out.** The API stays stateless and can scale horizontally, and the SFU reacts to meeting events without the API calling it directly.
- **Structured output plus validation.** The JSON schema in the prompt, JSON mode, Pydantic validation and one repair retry make summaries reliable enough to render as UI, not just text.
- **Room tokens.** The SFU never touches the database. It trusts a 2-minute JWT signed by the API with a shared secret.

## Testing

```bash
make test   # 21 tests
make lint
```

- **VAD:** utterance splitting, click rejection, the max-length cut, noise robustness and WAV encoding.
- **Summarizer:** chunking, fenced-JSON parsing, and the retry-then-fail behaviour.
- **API:** the auth flow (including refresh-token replay protection), the meeting lifecycle and permissions.
- **End to end:** an audio WebSocket goes through the VAD, the queued jobs, transcription and the stored segments, then the summary, Q&A, search scoping and usage tracking.

## Roadmap

- [ ] TURN server (coturn) for users behind strict NATs
- [ ] Screen sharing and simulcast layers
- [ ] Streaming speech-to-text for word-by-word captions
- [ ] Export the summary to Notion / Slack / email
- [ ] Speaker talk-time analytics

## License

[MIT](LICENSE)
