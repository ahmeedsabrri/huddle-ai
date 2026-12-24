/**
 * Huddle SFU: mediasoup media server + WebSocket signaling.
 *
 * Browsers connect to /ws/signal?token=<room token>. The token is a short-lived JWT signed by
 * the API, so only people the API admitted can join a room. Media (RTP) flows over a single
 * UDP/TCP port through mediasoup's WebRtcServer.
 */
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";

import { Redis } from "ioredis";
import jwt from "jsonwebtoken";
import * as mediasoup from "mediasoup";
import type { types } from "mediasoup";
import { WebSocketServer, type WebSocket } from "ws";

import { config } from "./config.js";
import { fail, respond, type Request } from "./protocol.js";
import { Peer, Room, type Source } from "./room.js";

interface RoomClaims {
  sub: string;
  name: string;
  meeting_id: string;
  host: boolean;
}

const rooms = new Map<string, Room>();
const pendingRooms = new Map<string, Promise<Room>>();
let worker: types.Worker;
let webRtcServer: types.WebRtcServer;

async function startMediasoup() {
  worker = await mediasoup.createWorker({ logLevel: config.logLevel });
  worker.on("died", () => {
    console.error("mediasoup worker died, exiting so Docker restarts the container");
    process.exit(1);
  });
  webRtcServer = await worker.createWebRtcServer({
    listenInfos: [
      { protocol: "udp", ip: "0.0.0.0", announcedAddress: config.announcedAddress, port: config.rtcPort },
      { protocol: "tcp", ip: "0.0.0.0", announcedAddress: config.announcedAddress, port: config.rtcPort },
    ],
  });
  console.log(`mediasoup ready · media on ${config.announcedAddress}:${config.rtcPort} (udp+tcp)`);
}

/** Create rooms once even if two people connect at the same moment. */
async function getRoom(id: string): Promise<Room> {
  const existing = rooms.get(id);
  if (existing) return existing;
  let pending = pendingRooms.get(id);
  if (!pending) {
    pending = Room.create(id, worker, webRtcServer, (room) => rooms.delete(room.id)).then((room) => {
      rooms.set(id, room);
      pendingRooms.delete(id);
      return room;
    });
    pendingRooms.set(id, pending);
  }
  return pending;
}

async function handle(room: Room, peer: Peer, req: Request): Promise<unknown> {
  const d = req.data ?? {};
  switch (req.method) {
    case "getRouterRtpCapabilities":
      return room.router.rtpCapabilities;

    case "join": {
      peer.rtpCapabilities = d.rtpCapabilities;
      peer.joined = true;
      const others = [...room.peers.values()].filter((p) => p !== peer && p.joined);
      room.broadcast("peerJoined", peer.info(), peer);
      return { peerId: peer.id, peers: others.map((p) => p.info()) };
    }

    case "createTransport":
      return room.createTransport(peer);

    case "connectTransport":
      await room.transport(peer, d.transportId).connect({ dtlsParameters: d.dtlsParameters });
      return {};

    case "produce":
      return { id: await room.produce(peer, d.transportId, d.kind, d.rtpParameters, d.source as Source) };

    case "consume":
      return room.consume(peer, d.transportId, d.producerId);

    case "resumeConsumer": {
      const consumer = peer.consumers.get(d.consumerId);
      if (consumer) await consumer.resume();
      return {};
    }

    case "pauseProducer": {
      const producer = room.producer(peer, d.producerId);
      await producer.pause();
      room.broadcast("producerPaused", { peerId: peer.id, producerId: producer.id }, peer);
      return {};
    }

    case "resumeProducer": {
      const producer = room.producer(peer, d.producerId);
      await producer.resume();
      room.broadcast("producerResumed", { peerId: peer.id, producerId: producer.id }, peer);
      return {};
    }

    case "closeProducer": {
      const producer = room.producer(peer, d.producerId);
      producer.close(); // consumers get "producerclose" → clients drop the tile
      peer.producers.delete(producer.id);
      return {};
    }

    default:
      throw new Error(`Unknown method ${req.method}`);
  }
}

async function onConnection(ws: WebSocket, url: URL) {
  let claims: RoomClaims;
  try {
    claims = jwt.verify(url.searchParams.get("token") ?? "", config.roomTokenSecret) as RoomClaims;
  } catch {
    ws.close(4401, "Invalid or expired room token");
    return;
  }

  // Register handlers synchronously: the client sends its first request the moment the socket
  // opens, before the (async) room setup has finished. Messages wait for `ready` instead of
  // being dropped.
  const ready = getRoom(claims.meeting_id).then((room) => {
    const peer = new Peer(randomUUID(), claims.sub, claims.name, claims.host, ws);
    room.addPeer(peer);
    return { room, peer };
  });

  let alive = true;
  ws.on("pong", () => (alive = true));
  const heartbeat = setInterval(() => {
    if (!alive) return ws.terminate();
    alive = false;
    ws.ping();
  }, 20_000);

  ws.on("message", async (raw) => {
    let req: Request;
    try {
      req = JSON.parse(raw.toString());
    } catch {
      return;
    }
    try {
      const { room, peer } = await ready;
      respond(ws, req.id, await handle(room, peer, req));
    } catch (err) {
      fail(ws, req.id, err instanceof Error ? err.message : String(err));
    }
  });

  ws.on("close", () => {
    clearInterval(heartbeat);
    ready.then(({ room, peer }) => room.removePeer(peer)).catch(() => undefined);
  });

  await ready;
}

/** The API publishes meeting events to Redis; when the host ends a meeting we close its room. */
function listenForMeetingEvents() {
  const sub = new Redis(config.redisUrl);
  sub.psubscribe("meeting:*:events");
  sub.on("pmessage", (_pattern, channel, message) => {
    try {
      const event = JSON.parse(message);
      if (event.type !== "meeting.ended") return;
      const meetingId = channel.split(":")[1];
      rooms.get(meetingId)?.close("The host ended the meeting");
    } catch (err) {
      console.error("Bad meeting event", err);
    }
  });
}

async function main() {
  await startMediasoup();
  listenForMeetingEvents();

  const server = createServer((req, res) => {
    if (req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "ok", rooms: rooms.size }));
      return;
    }
    res.writeHead(404).end();
  });

  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname !== "/ws/signal") return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => {
      onConnection(ws, url).catch((err) => {
        console.error("Connection setup failed", err);
        ws.close(1011, "Server error");
      });
    });
  });

  server.listen(config.httpPort, () => console.log(`signaling on :${config.httpPort}/ws/signal`));

  const shutdown = () => {
    for (const room of rooms.values()) room.close("Server restarting");
    worker.close();
    server.close(() => process.exit(0));
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

