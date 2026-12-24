"use client";

import clsx from "clsx";
import { Check, Copy, Loader2, Mic, MicOff, PhoneOff, Square, Video, VideoOff } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { api } from "@/lib/api";
import type { Meeting, Segment, User } from "@/lib/types";
import { useMeetingEvents } from "@/lib/useMeetingEvents";
import { useRoom } from "@/lib/useRoom";

import { TranscriptPanel } from "./TranscriptPanel";
import { VideoTile } from "./VideoTile";

interface Props {
  meeting: Meeting;
  roomToken: string;
  localStream: MediaStream | null;
  user: User;
}

export function RoomView({ meeting, roomToken, localStream, user }: Props) {
  const router = useRouter();
  const [segments, setSegments] = useState<Segment[]>([]);
  const [copied, setCopied] = useState(false);
  const [ending, setEnding] = useState(false);
  const goToSummary = () => router.replace(`/meetings/${meeting.id}`);

  const room = useRoom({ meetingId: meeting.id, roomToken, localStream, onEnded: goToSummary });

  useEffect(() => {
    api.transcript(meeting.id).then(setSegments).catch(() => undefined);
  }, [meeting.id]);

  useMeetingEvents(meeting.id, {
    onSegment: (segment) =>
      setSegments((prev) =>
        prev.some((s) => s.id === segment.id)
          ? prev
          : [...prev, segment].sort((a, b) => a.start_ms - b.start_ms),
      ),
    onEnded: goToSummary,
  });

  const remote = Object.values(room.peers);
  const count = remote.length + 1;
  const grid = count <= 1 ? "grid-cols-1" : count <= 4 ? "grid-cols-2" : "grid-cols-3";

  async function copyInvite() {
    await navigator.clipboard.writeText(`${window.location.origin}/m/${meeting.code}`);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  async function end() {
    setEnding(true);
    await api.endMeeting(meeting.id).catch(() => setEnding(false));
  }

  const button = "grid size-11 place-items-center rounded-full transition";

  return (
    <div className="flex h-full">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-14 shrink-0 items-center justify-between px-5">
          <div className="min-w-0">
            <h1 className="truncate font-medium">{meeting.title}</h1>
            <p className="font-mono text-xs text-ink-500">{meeting.code}</p>
          </div>
          <button
            onClick={copyInvite}
            className="inline-flex items-center gap-2 rounded-lg border border-ink-700 px-3 py-1.5 text-xs hover:bg-ink-800"
          >
            {copied ? <Check className="size-3.5 text-accent" /> : <Copy className="size-3.5" />}
            {copied ? "Copied" : "Copy invite link"}
          </button>
        </div>

        <div className="flex min-h-0 flex-1 items-center justify-center p-4">
          {room.state === "error" ? (
            <p className="text-sm text-red-400">{room.error}</p>
          ) : room.state !== "connected" ? (
            <Loader2 className="size-6 animate-spin text-ink-500" />
          ) : (
            <div className={clsx("grid w-full max-w-6xl gap-3", grid)}>
              <VideoTile
                name={user.name}
                video={localStream?.getVideoTracks()[0]}
                videoOff={!room.camOn}
                muted={!room.micOn}
                speaking={room.activeSpeaker === room.myPeerId}
                isHost={meeting.is_host}
                isLocal
              />
              {remote.map((peer) => (
                <VideoTile
                  key={peer.id}
                  name={peer.name}
                  video={peer.video}
                  audio={peer.audio}
                  videoOff={peer.videoPaused}
                  muted={!peer.audio || peer.audioPaused}
                  speaking={room.activeSpeaker === peer.id}
                  isHost={peer.isHost}
                />
              ))}
            </div>
          )}
        </div>

        <div className="flex h-20 shrink-0 items-center justify-center gap-3">
          <button
            onClick={room.toggleMic}
            disabled={!localStream?.getAudioTracks().length}
            className={clsx(button, room.micOn ? "bg-ink-800 hover:bg-ink-700" : "bg-red-500/90 hover:bg-red-500")}
            title={room.micOn ? "Mute" : "Unmute"}
          >
            {room.micOn ? <Mic className="size-5" /> : <MicOff className="size-5" />}
          </button>
          <button
            onClick={room.toggleCam}
            disabled={!localStream?.getVideoTracks().length}
            className={clsx(button, room.camOn ? "bg-ink-800 hover:bg-ink-700" : "bg-red-500/90 hover:bg-red-500")}
            title={room.camOn ? "Turn camera off" : "Turn camera on"}
          >
            {room.camOn ? <Video className="size-5" /> : <VideoOff className="size-5" />}
          </button>
          <button
            onClick={() => router.push("/meetings")}
            className={clsx(button, "bg-ink-800 hover:bg-ink-700")}
            title="Leave"
          >
            <PhoneOff className="size-5" />
          </button>
          {meeting.is_host && (
            <button
              onClick={end}
              disabled={ending}
              className="ml-2 inline-flex h-11 items-center gap-2 rounded-full bg-red-500/90 px-5 text-sm font-medium hover:bg-red-500 disabled:opacity-60"
            >
              <Square className="size-3.5 fill-current" /> {ending ? "Ending…" : "End for everyone"}
            </button>
          )}
        </div>
      </div>
      <TranscriptPanel meetingId={meeting.id} segments={segments} />
    </div>
  );
}
