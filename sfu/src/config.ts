import type { types } from "mediasoup";

const env = (name: string, fallback: string) => process.env[name] ?? fallback;

export const config = {
  httpPort: Number(env("SFU_PORT", "4000")),
  roomTokenSecret: env("ROOM_TOKEN_SECRET", "insecure-room-secret"),
  redisUrl: env("REDIS_URL", "redis://redis:6379/0"),
  rtcPort: Number(env("RTC_PORT", "40000")),
  // The address browsers use to reach this server for media (RTP over UDP/TCP).
  announcedAddress: env("MEDIASOUP_ANNOUNCED_ADDRESS", "127.0.0.1"),
  logLevel: env("MEDIASOUP_LOG_LEVEL", "warn") as types.WorkerLogLevel,
};

export const mediaCodecs: types.RouterRtpCodecCapability[] = [
  { kind: "audio", mimeType: "audio/opus", clockRate: 48000, channels: 2 },
  {
    kind: "video",
    mimeType: "video/VP8",
    clockRate: 90000,
    parameters: { "x-google-start-bitrate": 800 },
  },
  {
    kind: "video",
    mimeType: "video/H264",
    clockRate: 90000,
    parameters: {
      "packetization-mode": 1,
      "profile-level-id": "42e01f",
      "level-asymmetry-allowed": 1,
    },
  },
];
