"""Leading-silence trim for voice-clone reference recordings (TASK-1797).

A clone copies its reference's leading silence into every line it speaks, so
references are trimmed before preview and before registration; both then hear
and store the same bytes. Method from TASK-1792's measurements: mono-mixed,
20 ms non-overlapping RMS windows, speech begins at the first window above
0.01 amplitude (about -40 dBFS), keep 60 ms of pre-roll before it.
"""

from __future__ import annotations

import io

import numpy as np
import soundfile as sf

WINDOW_SECONDS = 0.020
SPEECH_RMS = 0.01
PRE_ROLL_SECONDS = 0.060


def speech_onset(samples: np.ndarray, sample_rate: int) -> int | None:
    """Index of the first sample of the first window louder than SPEECH_RMS."""
    mono = samples.mean(axis=1) if samples.ndim == 2 else samples
    window = max(1, int(round(sample_rate * WINDOW_SECONDS)))
    usable = mono[: len(mono) // window * window].astype(np.float64)
    if not usable.size:
        return None
    rms = np.sqrt(np.mean(usable.reshape(-1, window) ** 2, axis=1))
    loud = np.flatnonzero(rms > SPEECH_RMS)
    return int(loud[0]) * window if loud.size else None


def trim_leading_silence(reference: bytes) -> bytes:
    """Return the WAV with leading silence cut to the pre-roll.

    Unreadable, already-tight or silent recordings come back byte-identical:
    the cloning worker stays the one judge of whether a reference is usable.
    """
    try:
        samples, sample_rate = sf.read(io.BytesIO(reference), always_2d=True)
        info = sf.info(io.BytesIO(reference))
    except (RuntimeError, ValueError, TypeError):
        return reference
    onset = speech_onset(samples, sample_rate)
    start = (
        0
        if onset is None
        else max(0, onset - int(round(sample_rate * PRE_ROLL_SECONDS)))
    )
    if start == 0:
        return reference
    out = io.BytesIO()
    subtype = info.subtype if sf.check_format("WAV", info.subtype) else "PCM_16"
    sf.write(out, samples[start:], sample_rate, format="WAV", subtype=subtype)
    return out.getvalue()


__all__ = ["speech_onset", "trim_leading_silence"]
