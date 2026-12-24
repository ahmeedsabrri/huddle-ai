"use client";

import clsx from "clsx";
import { MicOff } from "lucide-react";
import { useEffect, useRef } from "react";

interface Props {
  name: string;
  video?: MediaStreamTrack;
  audio?: MediaStreamTrack;
  videoOff?: boolean;
  muted?: boolean;
  speaking?: boolean;
  isLocal?: boolean;
  isHost?: boolean;
}

export function VideoTile({ name, video, audio, videoOff, muted, speaking, isLocal, isHost }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);

  useEffect(() => {
    if (videoRef.current) videoRef.current.srcObject = video ? new MediaStream([video]) : null;
  }, [video]);

  useEffect(() => {
    // Never play our own audio back (echo); remote audio plays through a hidden <audio>.
    if (audioRef.current && !isLocal) {
      audioRef.current.srcObject = audio ? new MediaStream([audio]) : null;
    }
  }, [audio, isLocal]);

  const showVideo = video && !videoOff;
  return (
    <div
      className={clsx(
        "relative aspect-video overflow-hidden rounded-xl bg-ink-850 transition-shadow",
        speaking && !muted && "speaking",
      )}
    >
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        className={clsx("h-full w-full object-cover", isLocal && "-scale-x-100", !showVideo && "hidden")}
      />
      {!isLocal && <audio ref={audioRef} autoPlay />}
      {!showVideo && (
        <div className="absolute inset-0 grid place-items-center">
          <span className="grid size-16 place-items-center rounded-full bg-ink-700 text-2xl font-semibold">
            {name.charAt(0).toUpperCase()}
          </span>
        </div>
      )}
      <div className="absolute bottom-2 left-2 flex items-center gap-1.5 rounded-md bg-black/55 px-2 py-1 text-xs backdrop-blur">
        {muted && <MicOff className="size-3 text-red-400" />}
        <span>
          {name}
          {isLocal && " (you)"}
          {isHost && " · host"}
        </span>
      </div>
    </div>
  );
}
