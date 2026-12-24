"use client";

import { Device } from "mediasoup-client";
import type { Consumer, Producer, Transport } from "mediasoup-client/types";
import { useCallback, useEffect, useRef, useState } from "react";

import { wsUrl } from "./api";
import { AudioCapture } from "./audioCapture";
import { Signaling } from "./signaling";

export interface RemotePeer {
  id: string;
  name: string;
  isHost: boolean;
  audio?: MediaStreamTrack;
  video?: MediaStreamTrack;
  audioPaused: boolean;
  videoPaused: boolean;
}

interface PeerInfo {
  id: string;
  name: string;
  isHost: boolean;
  producers: { id: string; kind: "audio" | "video"; paused: boolean }[];
}

export type RoomState = "idle" | "connecting" | "connected" | "ended" | "error";

interface Options {
  meetingId: string;
  roomToken: string;
  localStream: MediaStream | null;
  onEnded: () => void;
}

/**
 * Joins a mediasoup room: one send transport for our mic/camera, one receive transport for
 * everyone else. Also streams our mic to the transcription service.
 */
export function useRoom({ meetingId, roomToken, localStream, onEnded }: Options) {
  const [state, setState] = useState<RoomState>("idle");
  const [error, setError] = useState<string | null>(null);
  const [peers, setPeers] = useState<Record<string, RemotePeer>>({});
  const [activeSpeaker, setActiveSpeaker] = useState<string | null>(null);
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(true);
  const [myPeerId, setMyPeerId] = useState<string | null>(null);

  const signal = useRef<Signaling | null>(null);
  const producers = useRef<{ audio?: Producer; video?: Producer }>({});
  const consumers = useRef(new Map<string, { consumer: Consumer; peerId: string }>());
  const capture = useRef<AudioCapture | null>(null);
  const onEndedRef = useRef(onEnded);
  onEndedRef.current = onEnded;

  const patchPeer = (id: string, patch: Partial<RemotePeer>) =>
    setPeers((prev) => (prev[id] ? { ...prev, [id]: { ...prev[id], ...patch } } : prev));

  useEffect(() => {
    if (!roomToken) return;
    let disposed = false;
    const s = new Signaling(wsUrl(`/ws/signal?token=${encodeURIComponent(roomToken)}`));
    signal.current = s;
    setState("connecting");

    let recvTransport: Transport;
    let sendTransport: Transport | undefined;
    const device = new Device();

    async function consume(producerId: string, peerId: string) {
      const data = await s.request("consume", { transportId: recvTransport.id, producerId });
      const consumer = await recvTransport.consume({
        id: data.id,
        producerId: data.producerId,
        kind: data.kind,
        rtpParameters: data.rtpParameters,
      });
      consumers.current.set(consumer.id, { consumer, peerId });
      const kind = consumer.kind as "audio" | "video";
      patchPeer(peerId, {
        [kind]: consumer.track,
        [kind === "audio" ? "audioPaused" : "videoPaused"]: data.producerPaused,
      });
      await s.request("resumeConsumer", { consumerId: consumer.id });
    }

    function wireTransport(transport: Transport) {
      transport.on("connect", ({ dtlsParameters }, callback, errback) => {
        s.request("connectTransport", { transportId: transport.id, dtlsParameters })
          .then(callback)
          .catch(errback);
      });
    }

    async function join() {
      await s.ready;
      await device.load({ routerRtpCapabilities: await s.request("getRouterRtpCapabilities") });

      recvTransport = device.createRecvTransport(await s.request("createTransport"));
      wireTransport(recvTransport);

      const tracks = localStream?.getTracks() ?? [];
      if (tracks.length && device.canProduce("audio")) {
        sendTransport = device.createSendTransport(await s.request("createTransport"));
        wireTransport(sendTransport);
        sendTransport.on("produce", ({ kind, rtpParameters, appData }, callback, errback) => {
          s.request("produce", {
            transportId: sendTransport!.id,
            kind,
            rtpParameters,
            source: appData.source,
          })
            .then(callback)
            .catch(errback);
        });
      }

      const joined = await s.request<{ peerId: string; peers: PeerInfo[] }>("join", {
        rtpCapabilities: device.rtpCapabilities,
      });
      if (disposed) return;
      setMyPeerId(joined.peerId);
      setPeers(
        Object.fromEntries(
          joined.peers.map((p) => [
            p.id,
            { id: p.id, name: p.name, isHost: p.isHost, audioPaused: false, videoPaused: false },
          ]),
        ),
      );

      // Publish our tracks, then subscribe to everyone already here.
      const audio = localStream?.getAudioTracks()[0];
      const video = localStream?.getVideoTracks()[0];
      if (sendTransport && audio) {
        producers.current.audio = await sendTransport.produce({
          track: audio,
          appData: { source: "mic" },
          codecOptions: { opusDtx: true, opusFec: true },
        });
      }
      if (sendTransport && video) {
        producers.current.video = await sendTransport.produce({
          track: video,
          appData: { source: "webcam" },
          encodings: [{ maxBitrate: 900_000 }],
        });
      }
      for (const peer of joined.peers) {
        for (const producer of peer.producers) await consume(producer.id, peer.id);
      }

      if (audio) {
        capture.current = new AudioCapture();
        await capture.current.start(audio, wsUrl(`/ws/meetings/${meetingId}/audio`));
      }
      setState("connected");
    }

    s.on("peerJoined", (p: PeerInfo) =>
      setPeers((prev) => ({
        ...prev,
        [p.id]: { id: p.id, name: p.name, isHost: p.isHost, audioPaused: false, videoPaused: false },
      })),
    );
    s.on("peerLeft", ({ peerId }) =>
      setPeers((prev) => {
        const next = { ...prev };
        delete next[peerId];
        return next;
      }),
    );
    s.on("newProducer", ({ producerId, peerId }) => {
      consume(producerId, peerId).catch((err) => console.error("consume failed", err));
    });
    s.on("consumerClosed", ({ consumerId }) => {
      const entry = consumers.current.get(consumerId);
      if (!entry) return;
      consumers.current.delete(consumerId);
      entry.consumer.close();
      patchPeer(entry.peerId, { [entry.consumer.kind]: undefined });
    });
    const setPaused = (consumerId: string, paused: boolean) => {
      const entry = consumers.current.get(consumerId);
      if (!entry) return;
      patchPeer(entry.peerId, {
        [entry.consumer.kind === "audio" ? "audioPaused" : "videoPaused"]: paused,
      });
    };
    s.on("consumerPaused", ({ consumerId }) => setPaused(consumerId, true));
    s.on("consumerResumed", ({ consumerId }) => setPaused(consumerId, false));
    s.on("activeSpeaker", ({ peerId }) => setActiveSpeaker(peerId));
    s.on("meetingEnded", () => {
      setState("ended");
      onEndedRef.current();
    });
    s.onClose = (event) => {
      if (disposed) return;
      if (event.code === 4001) {
        setState("ended");
        onEndedRef.current();
      } else {
        setState("error");
        setError(event.code === 4000 ? "You joined from another tab." : "Disconnected from the meeting.");
      }
    };

    join().catch((err: Error) => {
      if (disposed) return;
      setState("error");
      setError(err.message);
    });

    return () => {
      disposed = true;
      capture.current?.stop();
      capture.current = null;
      for (const { consumer } of consumers.current.values()) consumer.close();
      consumers.current.clear();
      producers.current = {};
      sendTransport?.close();
      recvTransport?.close();
      s.close();
    };
  }, [meetingId, roomToken, localStream]);

  const toggleMic = useCallback(async () => {
    const producer = producers.current.audio;
    if (!producer) return;
    const next = !micOn;
    if (next) {
      producer.resume();
      await signal.current?.request("resumeProducer", { producerId: producer.id });
    } else {
      producer.pause();
      await signal.current?.request("pauseProducer", { producerId: producer.id });
    }
    capture.current?.setEnabled(next);
    setMicOn(next);
  }, [micOn]);

  const toggleCam = useCallback(async () => {
    const producer = producers.current.video;
    if (!producer) return;
    const next = !camOn;
    if (producer.track) producer.track.enabled = next;
    if (next) {
      producer.resume();
      await signal.current?.request("resumeProducer", { producerId: producer.id });
    } else {
      producer.pause();
      await signal.current?.request("pauseProducer", { producerId: producer.id });
    }
    setCamOn(next);
  }, [camOn]);

  return { state, error, peers, activeSpeaker, myPeerId, micOn, camOn, toggleMic, toggleCam };
}
