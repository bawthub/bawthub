"""Level gate relative to the caller's own voice (TASK-2744).

The STT transcribes any speech it hears, including a quiet TV across the
room. This gate remembers how loud the caller's accepted speech has been and
ignores words, and VAD barge-in, whose mic level is well below it. It is
relative to the call itself, so it works across phone and desktop mics.

Times are seconds of input audio (the handler's ``audio_received_sec`` clock,
which the STT's word ``start_time`` shares).
"""

from __future__ import annotations

import math
import os
from collections import deque

import numpy as np

DEFAULT_MARGIN_DB = 15.0
ENV_MARGIN_DB = "VOICE_SPEAKER_GATE_DB"
SILENCE_DB = -100.0
# How much audio around a word's start counts as that word.
WORD_WINDOW_BEFORE_SEC = 0.1
WORD_WINDOW_AFTER_SEC = 0.6
HISTORY_SEC = 10.0
# The reference follows a louder voice at once and drifts down slowly, so a
# few quiet words never lower it to the TV's level.
REFERENCE_DECAY_DB = 0.5


def margin_from_env() -> float:
    """The gate margin in dB; 0 (or a negative/invalid value) turns it off."""
    raw = os.environ.get(ENV_MARGIN_DB, "").strip()
    if not raw:
        return DEFAULT_MARGIN_DB
    try:
        value = float(raw)
    except ValueError:
        return DEFAULT_MARGIN_DB
    return value if value > 0 and math.isfinite(value) else 0.0


def frame_level_db(samples: np.ndarray) -> float:
    if samples.size == 0:
        return SILENCE_DB
    rms = float(np.sqrt(np.mean(np.square(samples.astype(np.float64)))))
    return 20.0 * math.log10(rms) if rms > 1e-5 else SILENCE_DB


class SpeakerLevelGate:
    def __init__(self, margin_db: float | None = None) -> None:
        self.margin_db = margin_from_env() if margin_db is None else margin_db
        self.reference_db: float | None = None
        self._frames: deque[tuple[float, float]] = deque()

    @property
    def enabled(self) -> bool:
        return self.margin_db > 0

    def add_frame(self, end_sec: float, samples: np.ndarray) -> float:
        level = frame_level_db(samples)
        self._frames.append((end_sec, level))
        while self._frames and self._frames[0][0] < end_sec - HISTORY_SEC:
            self._frames.popleft()
        return level

    def peak_db(self, start_sec: float, end_sec: float) -> float:
        levels = [lvl for t, lvl in self._frames if start_sec <= t <= end_sec]
        return max(levels) if levels else SILENCE_DB

    def _passes(self, level: float) -> bool:
        if not self.enabled or self.reference_db is None:
            return True
        return level >= self.reference_db - self.margin_db

    def accept_word(self, word_start_sec: float) -> bool:
        """Decide whether a transcribed word is the caller; learn if it is."""
        level = self.peak_db(
            word_start_sec - WORD_WINDOW_BEFORE_SEC,
            word_start_sec + WORD_WINDOW_AFTER_SEC,
        )
        if not self._passes(level):
            return False
        if level > SILENCE_DB:
            if self.reference_db is None or level >= self.reference_db:
                self.reference_db = level
            else:
                self.reference_db = max(level, self.reference_db - REFERENCE_DECAY_DB)
        return True

    def allows_barge_in(self, now_sec: float, window_sec: float = 0.3) -> bool:
        """VAD-only barge-in needs recent input at the caller's level."""
        return self._passes(self.peak_db(now_sec - window_sec, now_sec))
