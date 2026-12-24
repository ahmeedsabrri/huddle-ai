"""
Turns a live stream of 16 kHz mono PCM into speech segments ready for speech-to-text.

Sending every 100 ms frame to Whisper would be slow, expensive and inaccurate. Instead an
energy-based voice activity detector (VAD) with an adaptive noise floor finds where speech
starts and stops, and each utterance becomes one segment:

  - speech starts when a 30 ms frame is clearly louder than the background noise
  - a segment ends after `silence_ms` of quiet, or is force-cut at `max_segment_ms`
  - `preroll_ms` of audio before the onset is kept so first syllables aren't clipped
  - blips shorter than `min_speech_ms` (coughs, clicks) are dropped
"""

import io
import wave
from collections import deque
from dataclasses import dataclass

import numpy as np

SAMPLE_RATE = 16_000
FRAME_MS = 30
FRAME_SAMPLES = SAMPLE_RATE * FRAME_MS // 1000  # 480


@dataclass
class SpeechSegment:
    pcm: bytes  # int16 little-endian
    start_ms: int  # relative to the start of the stream
    end_ms: int

    @property
    def duration_s(self) -> float:
        return (self.end_ms - self.start_ms) / 1000


class SpeechSegmenter:
    def __init__(
        self,
        *,
        silence_ms: int = 700,
        min_speech_ms: int = 300,
        max_segment_ms: int = 15_000,
        preroll_ms: int = 240,
        min_rms: float = 250.0,  # absolute floor (~ -42 dBFS) so silence never counts as speech
        noise_ratio: float = 3.0,  # speech must be this much louder than the noise floor
    ) -> None:
        self.silence_frames = silence_ms // FRAME_MS
        self.min_speech_frames = min_speech_ms // FRAME_MS
        self.max_frames = max_segment_ms // FRAME_MS
        self.min_rms = min_rms
        self.noise_ratio = noise_ratio

        self._buffer = np.empty(0, dtype=np.int16)
        self._preroll: deque[np.ndarray] = deque(maxlen=preroll_ms // FRAME_MS)
        self._frames: list[np.ndarray] = []
        self._speech_frames = 0
        self._silent_run = 0
        self._noise_floor = min_rms / noise_ratio
        # Rolling loudness history (~6 s). Its 5th percentile estimates the background noise:
        # natural speech has many quiet gaps, steady noise (fans, hum) does not.
        self._history: deque[float] = deque(maxlen=200)
        self._frame_index = 0  # frames consumed since the stream started
        self._segment_start = 0
        self.in_speech = False

    # ── public API ──────────────────────────────────────────────────
    def feed(self, pcm: bytes) -> list[SpeechSegment]:
        """Add raw int16 PCM; return any segments that finished."""
        samples = np.frombuffer(pcm[: len(pcm) - len(pcm) % 2], dtype=np.int16)
        self._buffer = np.concatenate([self._buffer, samples])
        done: list[SpeechSegment] = []
        while len(self._buffer) >= FRAME_SAMPLES:
            frame, self._buffer = self._buffer[:FRAME_SAMPLES], self._buffer[FRAME_SAMPLES:]
            segment = self._process(frame)
            if segment:
                done.append(segment)
        return done

    def flush(self) -> SpeechSegment | None:
        """Close the current segment, e.g. when the speaker mutes or disconnects."""
        return self._close() if self.in_speech else None

    # ── internals ───────────────────────────────────────────────────
    def _threshold(self) -> float:
        return max(self.min_rms, self._noise_floor * self.noise_ratio)

    def _process(self, frame: np.ndarray) -> SpeechSegment | None:
        rms = float(np.sqrt(np.mean(frame.astype(np.float32) ** 2)))
        self._history.append(rms)
        if len(self._history) >= 10:
            self._noise_floor = float(np.percentile(self._history, 5))
        # The first 300 ms only calibrate the noise floor.
        is_speech = len(self._history) >= 10 and rms > self._threshold()
        self._frame_index += 1

        if not self.in_speech:
            if is_speech:
                self.in_speech = True
                self._frames = list(self._preroll) + [frame]
                self._segment_start = self._frame_index - len(self._frames)
                self._speech_frames, self._silent_run = 1, 0
            else:
                self._preroll.append(frame)
            return None

        self._frames.append(frame)
        if is_speech:
            self._speech_frames += 1
            self._silent_run = 0
        else:
            self._silent_run += 1

        if self._silent_run >= self.silence_frames or len(self._frames) >= self.max_frames:
            return self._close()
        return None

    def _close(self) -> SpeechSegment | None:
        frames, speech = self._frames, self._speech_frames
        # Trim most of the trailing silence, keep a little tail.
        if self._silent_run > 3:
            frames = frames[: len(frames) - self._silent_run + 3]
        start = self._segment_start
        self.in_speech = False
        self._frames, self._speech_frames, self._silent_run = [], 0, 0
        self._preroll.clear()
        if speech < self.min_speech_frames:
            return None
        return SpeechSegment(
            pcm=np.concatenate(frames).tobytes(),
            start_ms=max(start, 0) * FRAME_MS,
            end_ms=(max(start, 0) + len(frames)) * FRAME_MS,
        )


def encode_wav(pcm: bytes, sample_rate: int = SAMPLE_RATE) -> bytes:
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(sample_rate)
        wav.writeframes(pcm)
    return buffer.getvalue()
