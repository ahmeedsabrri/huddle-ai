"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { Loader2, Mic, MicOff, Video, VideoOff } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { Header } from "@/components/Header";
import { RoomView } from "@/components/RoomView";
import { api, ApiError } from "@/lib/api";
import { useMe } from "@/lib/useMe";

async function getMedia(): Promise<MediaStream | null> {
  const audio = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
  const video = { width: { ideal: 1280 }, height: { ideal: 720 } };
  for (const constraints of [{ audio, video }, { audio }] as MediaStreamConstraints[]) {
    try {
      return await navigator.mediaDevices.getUserMedia(constraints);
    } catch {
      /* try the next option */
    }
  }
  return null;
}

export default function MeetingRoomPage() {
  const { code } = useParams<{ code: string }>();
  const router = useRouter();
  const me = useMe();
  const meeting = useQuery({
    queryKey: ["by-code", code],
    queryFn: () => api.meetingByCode(code),
    enabled: !!me.data,
    retry: false,
  });

  const [stream, setStream] = useState<MediaStream | null>(null);
  const [mediaReady, setMediaReady] = useState(false);
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(true);
  const preview = useRef<HTMLVideoElement>(null);
  const roomStream = useRef<MediaStream | null>(null);
  const join = useMutation({ mutationFn: () => api.join(code) });

  // Ask for camera + microphone once, in the lobby.
  useEffect(() => {
    let active = true;
    let acquired: MediaStream | null = null;
    getMedia().then((s) => {
      acquired = s;
      if (!active) {
        s?.getTracks().forEach((t) => t.stop());
        return;
      }
      setStream(s);
      setMediaReady(true);
    });
    return () => {
      active = false;
      acquired?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  useEffect(() => {
    if (preview.current) preview.current.srcObject = stream;
  }, [stream, join.data]);

  // Finished meetings go straight to their summary.
  useEffect(() => {
    const m = meeting.data;
    if (m && !["scheduled", "live"].includes(m.status)) router.replace(`/meetings/${m.id}`);
  }, [meeting.data, router]);

  const toggle = (kind: "audio" | "video") => {
    const track = kind === "audio" ? stream?.getAudioTracks()[0] : stream?.getVideoTracks()[0];
    if (!track) return;
    track.enabled = !track.enabled;
    (kind === "audio" ? setMicOn : setCamOn)(track.enabled);
  };

  /** Only the tracks the user left on in the lobby get published. */
  function joinedStream(): MediaStream | null {
    if (!stream) return null;
    const tracks = stream.getTracks().filter((t) => t.enabled);
    return tracks.length ? new MediaStream(tracks) : null;
  }

  if (join.data && me.data) {
    return (
      <RoomView
        meeting={join.data.meeting}
        roomToken={join.data.room_token}
        localStream={roomStream.current}
        user={me.data}
      />
    );
  }

  return (
    <div className="flex min-h-full flex-col">
      <Header user={me.data} />
      <main className="grid flex-1 place-items-center px-4 py-10">
        {meeting.error ? (
          <div className="text-center">
            <p className="text-ink-300">{meeting.error instanceof ApiError ? meeting.error.message : "Meeting not found."}</p>
            <Link href="/meetings" className="mt-4 inline-block text-sm text-accent hover:underline">
              Back to meetings
            </Link>
          </div>
        ) : !meeting.data ? (
          <Loader2 className="size-6 animate-spin text-ink-500" />
        ) : (
          <div className="grid w-full max-w-4xl items-center gap-10 md:grid-cols-[1.4fr_1fr]">
            <div className="relative aspect-video overflow-hidden rounded-2xl bg-ink-850">
              <video ref={preview} autoPlay playsInline muted className={clsx("h-full w-full -scale-x-100 object-cover", !camOn && "invisible")} />
              {!mediaReady && <Loader2 className="absolute inset-0 m-auto size-6 animate-spin text-ink-500" />}
              {mediaReady && !stream && (
                <p className="absolute inset-0 grid place-items-center px-6 text-center text-sm text-ink-300">
                  No camera or microphone available. You can still join and follow the transcript.
                </p>
              )}
              <div className="absolute inset-x-0 bottom-4 flex justify-center gap-3">
                <button onClick={() => toggle("audio")} disabled={!stream?.getAudioTracks().length}
                  className={clsx("grid size-11 place-items-center rounded-full", micOn ? "bg-ink-800/90" : "bg-red-500/90")}>
                  {micOn ? <Mic className="size-5" /> : <MicOff className="size-5" />}
                </button>
                <button onClick={() => toggle("video")} disabled={!stream?.getVideoTracks().length}
                  className={clsx("grid size-11 place-items-center rounded-full", camOn ? "bg-ink-800/90" : "bg-red-500/90")}>
                  {camOn ? <Video className="size-5" /> : <VideoOff className="size-5" />}
                </button>
              </div>
            </div>

            <div>
              <p className="text-sm text-ink-500">{meeting.data.status === "live" ? "Meeting in progress" : "Ready to start"}</p>
              <h1 className="mt-1 text-2xl font-semibold">{meeting.data.title}</h1>
              <p className="mt-1 text-sm text-ink-300">Hosted by {meeting.data.host_name}</p>
              <p className="mt-6 text-xs leading-relaxed text-ink-500">
                This meeting is transcribed. Your microphone audio is sent for speech-to-text and
                deleted right after; only the text is kept.
              </p>
              <button
                onClick={() => {
                  roomStream.current = joinedStream();
                  join.mutate();
                }}
                disabled={!mediaReady || join.isPending}
                className="mt-6 w-full rounded-lg bg-accent-strong px-4 py-3 text-sm font-medium text-white hover:bg-accent disabled:opacity-50"
              >
                {join.isPending ? "Joining…" : meeting.data.status === "live" ? "Join now" : "Start meeting"}
              </button>
              {join.error && <p className="mt-3 text-sm text-red-400">{join.error.message}</p>}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
