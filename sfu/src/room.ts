import type { types } from "mediasoup";
import type { WebSocket } from "ws";

import { mediaCodecs } from "./config.js";
import { notify } from "./protocol.js";

export type Source = "mic" | "webcam" | "screen";

export class Peer {
  readonly transports = new Map<string, types.WebRtcTransport>();
  readonly producers = new Map<string, types.Producer>();
  readonly consumers = new Map<string, types.Consumer>();
  rtpCapabilities?: types.RtpCapabilities;
  joined = false;

  constructor(
    readonly id: string,
    readonly userId: string,
    readonly name: string,
    readonly isHost: boolean,
    readonly ws: WebSocket,
  ) {}

  info() {
    return {
      id: this.id,
      userId: this.userId,
      name: this.name,
      isHost: this.isHost,
      producers: [...this.producers.values()].map((p) => ({
        id: p.id,
        kind: p.kind,
        paused: p.paused,
        source: p.appData.source,
      })),
    };
  }

  close() {
    for (const transport of this.transports.values()) transport.close(); // closes producers/consumers too
    this.transports.clear();
    this.producers.clear();
    this.consumers.clear();
  }
}

/** One meeting = one mediasoup Router. Every peer sends once and receives everyone else (SFU). */
export class Room {
  readonly peers = new Map<string, Peer>();
  private closed = false;

  private constructor(
    readonly id: string,
    readonly router: types.Router,
    private readonly webRtcServer: types.WebRtcServer,
    private readonly speakerObserver: types.ActiveSpeakerObserver,
    private readonly onEmpty: (room: Room) => void,
  ) {
    // Tell everyone who is talking, so the UI can highlight the active speaker.
    speakerObserver.on("dominantspeaker", ({ producer }) => {
      const peer = [...this.peers.values()].find((p) => p.producers.has(producer.id));
      if (peer) this.broadcast("activeSpeaker", { peerId: peer.id });
    });
  }

  static async create(
    id: string,
    worker: types.Worker,
    webRtcServer: types.WebRtcServer,
    onEmpty: (room: Room) => void,
  ) {
    const router = await worker.createRouter({ mediaCodecs });
    const observer = await router.createActiveSpeakerObserver({ interval: 400 });
    return new Room(id, router, webRtcServer, observer, onEmpty);
  }

  broadcast(method: string, data: unknown, except?: Peer) {
    for (const peer of this.peers.values()) {
      if (peer !== except && peer.joined) notify(peer.ws, method, data);
    }
  }

  addPeer(peer: Peer) {
    // The same user opening a second tab replaces the old connection (no ghost tiles).
    for (const other of this.peers.values()) {
      if (other.userId === peer.userId) {
        notify(other.ws, "replaced", {});
        other.ws.close(4000, "Joined from another tab");
        this.removePeer(other);
      }
    }
    this.peers.set(peer.id, peer);
  }

  removePeer(peer: Peer) {
    if (!this.peers.delete(peer.id)) return;
    peer.close();
    this.broadcast("peerLeft", { peerId: peer.id });
    if (this.peers.size === 0) this.close();
  }

  async createTransport(peer: Peer) {
    const transport = await this.router.createWebRtcTransport({
      webRtcServer: this.webRtcServer,
      enableUdp: true,
      enableTcp: true,
      preferUdp: true,
      initialAvailableOutgoingBitrate: 1_000_000,
    });
    transport.on("dtlsstatechange", (state) => {
      if (state === "failed" || state === "closed") transport.close();
    });
    peer.transports.set(transport.id, transport);
    return {
      id: transport.id,
      iceParameters: transport.iceParameters,
      iceCandidates: transport.iceCandidates,
      dtlsParameters: transport.dtlsParameters,
    };
  }

  async produce(peer: Peer, transportId: string, kind: types.MediaKind, rtpParameters: types.RtpParameters, source: Source) {
    const transport = this.transport(peer, transportId);
    const producer = await transport.produce({ kind, rtpParameters, appData: { source } });
    peer.producers.set(producer.id, producer);
    producer.on("transportclose", () => peer.producers.delete(producer.id));
    if (kind === "audio") await this.speakerObserver.addProducer({ producerId: producer.id });

    this.broadcast(
      "newProducer",
      { peerId: peer.id, producerId: producer.id, kind, source, paused: producer.paused },
      peer,
    );
    return producer.id;
  }

  async consume(peer: Peer, transportId: string, producerId: string) {
    if (!peer.rtpCapabilities || !this.router.canConsume({ producerId, rtpCapabilities: peer.rtpCapabilities })) {
      throw new Error("Cannot consume this producer");
    }
    const owner = [...this.peers.values()].find((p) => p.producers.has(producerId));
    const transport = this.transport(peer, transportId);
    // Start paused: the client resumes once its track is wired up, avoiding a lost keyframe.
    const consumer = await transport.consume({ producerId, rtpCapabilities: peer.rtpCapabilities, paused: true });
    peer.consumers.set(consumer.id, consumer);

    const forget = () => peer.consumers.delete(consumer.id);
    consumer.on("transportclose", forget);
    consumer.on("producerclose", () => {
      forget();
      notify(peer.ws, "consumerClosed", { consumerId: consumer.id });
    });
    consumer.on("producerpause", () => notify(peer.ws, "consumerPaused", { consumerId: consumer.id }));
    consumer.on("producerresume", () => notify(peer.ws, "consumerResumed", { consumerId: consumer.id }));

    return {
      id: consumer.id,
      producerId,
      kind: consumer.kind,
      rtpParameters: consumer.rtpParameters,
      producerPaused: consumer.producerPaused,
      peerId: owner?.id,
      source: owner?.producers.get(producerId)?.appData.source,
    };
  }

  transport(peer: Peer, id: string) {
    const transport = peer.transports.get(id);
    if (!transport) throw new Error(`Unknown transport ${id}`);
    return transport;
  }

  producer(peer: Peer, id: string) {
    const producer = peer.producers.get(id);
    if (!producer) throw new Error(`Unknown producer ${id}`);
    return producer;
  }

  /** Close the room, e.g. when the host ends the meeting. */
  close(reason?: string) {
    if (this.closed) return;
    this.closed = true;
    for (const peer of this.peers.values()) {
      if (reason) notify(peer.ws, "meetingEnded", { reason });
      peer.close();
      peer.ws.close(4001, reason ?? "Room closed");
    }
    this.peers.clear();
    this.router.close();
    this.onEmpty(this);
  }
}


