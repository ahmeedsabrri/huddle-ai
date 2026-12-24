import io
import wave

import numpy as np

from app.services.audio import SAMPLE_RATE, SpeechSegmenter, encode_wav


def tone(ms: int, amplitude: int = 6000) -> bytes:
    t = np.arange(SAMPLE_RATE * ms // 1000) / SAMPLE_RATE
    return (amplitude * np.sin(2 * np.pi * 220 * t)).astype(np.int16).tobytes()


def silence(ms: int, noise: int = 40) -> bytes:
    rng = np.random.default_rng(0)
    return rng.integers(-noise, noise, SAMPLE_RATE * ms // 1000, dtype=np.int16).tobytes()


def feed_in_chunks(segmenter: SpeechSegmenter, pcm: bytes, chunk: int = 3200):
    segments = []
    for i in range(0, len(pcm), chunk):  # 100 ms chunks, like the browser sends
        segments += segmenter.feed(pcm[i : i + chunk])
    return segments


def test_two_utterances_become_two_segments():
    pcm = silence(500) + tone(1200) + silence(1000) + tone(800) + silence(1000)
    segments = feed_in_chunks(SpeechSegmenter(), pcm)
    assert len(segments) == 2
    first, second = segments
    assert 200 <= first.start_ms <= 500  # includes pre-roll before the onset
    assert 1_100 <= first.duration_s * 1000 <= 1_800
    assert second.start_ms > first.end_ms


def test_short_click_is_ignored():
    pcm = silence(500) + tone(90) + silence(1000)
    assert feed_in_chunks(SpeechSegmenter(), pcm) == []


def test_long_speech_is_cut_at_max_length():
    segments = feed_in_chunks(
        SpeechSegmenter(max_segment_ms=3000), silence(500) + tone(7000) + silence(1000)
    )
    assert len(segments) >= 2
    assert all(s.duration_s <= 3.0 for s in segments)


def test_steady_background_noise_is_not_speech():
    rng = np.random.default_rng(1)
    noise = rng.normal(0, 400, SAMPLE_RATE * 5).astype(np.int16).tobytes()
    segmenter = SpeechSegmenter()
    segments = feed_in_chunks(segmenter, noise)
    assert segments == [] and not segmenter.in_speech


def test_flush_closes_open_segment():
    segmenter = SpeechSegmenter()
    feed_in_chunks(segmenter, silence(300) + tone(1000))
    segment = segmenter.flush()
    assert segment is not None and segment.duration_s > 0.9


def test_wav_encoding():
    data = encode_wav(tone(500))
    with wave.open(io.BytesIO(data)) as wav:
        assert (wav.getnchannels(), wav.getframerate(), wav.getsampwidth()) == (1, 16000, 2)
        assert wav.getnframes() == 8000
