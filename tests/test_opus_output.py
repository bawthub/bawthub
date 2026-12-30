"""What a page hears is close to what the voice engine made (TASK-4742)."""

import numpy as np
import sphn

from bawthub.constants import SAMPLE_RATE
from bawthub.tts.opus_output import FRAME_SAMPLES, OpusOutput


def _voice_like(seconds: float = 3.0) -> np.ndarray:
    """A hummed note with hiss on top, as in a spoken "s"."""
    n = int(seconds * SAMPLE_RATE)
    t = np.arange(n) / SAMPLE_RATE
    hum = sum(np.sin(2 * np.pi * 140 * k * t) / k for k in range(1, 20))
    hiss = np.fft.rfft(np.random.default_rng(1).standard_normal(n))
    freqs = np.fft.rfftfreq(n, 1 / SAMPLE_RATE)
    hiss[(freqs < 4500) | (freqs > 8000)] = 0
    beat = np.sin(2 * np.pi * 3 * t) > 0
    return (0.08 * hum + 0.08 * np.fft.irfft(hiss, n) * beat).astype(np.float32)


def _band_db(audio: np.ndarray, low: int, high: int) -> float:
    power = np.abs(np.fft.rfft(audio)) ** 2
    freqs = np.fft.rfftfreq(len(audio), 1 / SAMPLE_RATE)
    return 10 * np.log10(power[(freqs >= low) & (freqs < high)].sum())


def _heard(pcm: np.ndarray, step: int) -> np.ndarray:
    writer, reader = OpusOutput(), sphn.OpusStreamReader(SAMPLE_RATE)
    heard = []
    for at in range(0, len(pcm), step):
        if pages := writer.append_pcm(pcm[at : at + step]):
            heard.append(reader.append_bytes(pages))
    return np.concatenate(heard)


def test_the_hiss_of_a_voice_arrives_at_full_strength():
    pcm = _voice_like()
    heard = _heard(pcm, 1920)
    assert len(heard) == len(pcm)
    assert abs(_band_db(heard, 5000, 8000) - _band_db(pcm, 5000, 8000)) < 1


def test_any_chunk_size_gives_the_same_sound():
    pcm = _voice_like(1.0)
    assert np.array_equal(_heard(pcm, 1920), _heard(pcm, 500))


def test_nothing_goes_out_until_a_frame_is_full():
    writer = OpusOutput()
    assert writer.append_pcm(np.zeros(FRAME_SAMPLES - 1, dtype=np.float32)) == b""
    pages = writer.append_pcm(np.zeros(1, dtype=np.float32))
    assert pages.count(b"OggS") == 3  # two headers, one frame
    assert pages[5] & 2
