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
# TASK-2865: the STT reports a word's start up to ~0.35 s after its sound
# begins. With a short look-back the window held only the tail of a sentence's
# last word (falling, then silence), so the gate dropped it as background.
WORD_WINDOW_BEFORE_SEC = 0.4
WORD_WINDOW_AFTER_SEC = 0.6
HISTORY_SEC = 10.0
# TASK-2786: the reference is the median of the caller's recent accepted
# words, so one loud moment (a laugh, a bump, echo) can't set it.
REFERENCE_WORDS = 5
# With no accepted word for a while, the reference sinks slowly so a caller
# who got quieter is heard again. It sinks at most RECOVERY_MAX_DB, which keeps
# speech well below the caller (the TV case) rejected.
RECOVERY_AFTER_SEC = 2.0
RECOVERY_DB_PER_SEC = 2.0
RECOVERY_MAX_DB = 4.0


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
        self._word_levels: deque[float] = deque(maxlen=REFERENCE_WORDS)
        self._last_accept_sec: float | None = None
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

    @property
    def reference_db(self) -> float | None:
        """Median level of the caller's recent accepted words."""
        if not self._word_levels:
            return None
        return float(np.median(np.fromiter(self._word_levels, dtype=np.float64)))

    def threshold_db(self, now_sec: float) -> float | None:
        reference = self.reference_db
        if not self.enabled or reference is None:
            return None
        idle = now_sec - (self._last_accept_sec or 0.0) - RECOVERY_AFTER_SEC
        recovery = min(RECOVERY_MAX_DB, max(0.0, idle) * RECOVERY_DB_PER_SEC)
        return reference - recovery - self.margin_db

    def word_level_db(self, word_start_sec: float) -> float:
        return self.peak_db(
            word_start_sec - WORD_WINDOW_BEFORE_SEC,
            word_start_sec + WORD_WINDOW_AFTER_SEC,
        )

    def accept_word(self, word_start_sec: float) -> bool:
        """Decide whether a transcribed word is the caller; learn if it is."""
        if not any(
            word_start_sec - WORD_WINDOW_BEFORE_SEC
            <= t
            <= word_start_sec + WORD_WINDOW_AFTER_SEC
            for t, _ in self._frames
        ):
            # TASK-2826: no input recorded around this word means its time
            # doesn't line up with ours; with no level to judge, let it in.
            return True
        level = self.word_level_db(word_start_sec)
        threshold = self.threshold_db(word_start_sec)
        if threshold is not None and level < threshold:
            return False
        if level > SILENCE_DB:
            reference = self.reference_db
            # A word let in only by the recovery allowance doesn't restart the
            # recovery clock; it moves the median instead, so a quieter caller
            # stays heard while the reference catches up.
            if reference is None or level >= reference - self.margin_db:
                self._last_accept_sec = word_start_sec
            self._word_levels.append(level)
        return True

    def allows_barge_in(self, now_sec: float, window_sec: float = 0.3) -> bool:
        """VAD-only barge-in needs recent input at the caller's level."""
        threshold = self.threshold_db(now_sec)
        return (
            threshold is None
            or self.peak_db(now_sec - window_sec, now_sec) >= threshold
        )
