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
# TASK-4832: a microphone giving less than this is muted or sending digital
# silence (about 3 steps of 16-bit audio). No voice is this quiet, whoever it is.
NO_SOUND_DB = -80.0
# How much audio around a word's start counts as that word. The STT reports a
# start up to ~0.35 s after the word's sound begins.
WORD_WINDOW_BEFORE_SEC = 0.4
WORD_WINDOW_AFTER_SEC = 0.6
# Covers a recognizer that is played missed audio again (stt_link.REPLAY_MAX_SEC).
HISTORY_SEC = 45.0
# TASK-2865: the STT's word time is really when it wrote the word, less its
# fixed delay. It can hesitate over a sentence's last word until the silence
# after it (0.65 s past the end of the sound, measured), and a voice often
# trails off there. So a word followed by silence is judged by the sound that
# silence ended: at most this long, ending at most this long before the word.
ENDED_SOUND_SEC = 1.0
MAX_WORD_LATE_SEC = 1.5
# A gap this long after a word means the sound ended.
SILENCE_GAP_SEC = 0.2
# Looking back, sounds no further apart than this are one phrase ("my friend").
PHRASE_GAP_SEC = 0.5
# Silence is this far under the caller, or barely over the room's steady noise.
SILENCE_BELOW_CALLER_DB = 25.0
SILENCE_OVER_ROOM_DB = 6.0
ROOM_PERCENTILE = 10
# The room's noise is measured over the audio this close to the word.
ROOM_BEFORE_SEC = 9.0
ROOM_AFTER_SEC = 1.0
# TASK-2786: the reference is the median of the caller's recent accepted
# words, so one loud moment (a laugh, a bump, echo) can't set it.
REFERENCE_WORDS = 5
# With no accepted word for a while, the reference sinks slowly so a caller
# who got quieter is heard again. It sinks at most RECOVERY_MAX_DB, which keeps
# speech well below the caller (the TV case) rejected.
RECOVERY_AFTER_SEC = 2.0
RECOVERY_DB_PER_SEC = 2.0
RECOVERY_MAX_DB = 4.0
# TASK-5040: a bump or a loud stretch could put the reference 30 dB over the
# caller, too far to sink back, and their every word was dropped. Two clear
# matches of their voice, this far apart and with nothing loud in either, show
# that they are the quiet one. On 26 LibriSpeech speakers the caller was heard
# again after 1.2 s (median); a stranger managed it in 1% of 10 s stretches, and
# the voice filter still judges each word that follows.
MATCHES_APART_SEC = 1.0
MATCHES_WITHIN_SEC = 4.0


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
        self._relearning = False
        self._quiet_match_sec: float | None = None

    def start_over(self) -> None:
        """Forget old peaks but retain the background threshold until a match."""
        self._frames.clear()
        self._relearning = True

    def matched_caller(
        self, sec: float, window: tuple[float, float], clear: bool
    ) -> bool:
        """A word sounded like the caller; True if their volume is learned anew.

        ``window`` is the sound that was compared. After Start over any match
        will do.
        """
        if self.no_sound(sec):
            return False
        if not self._relearning:
            threshold = self.threshold_db(sec)
            # With the caller's old volume in the window, that may be what matched.
            if not clear or threshold is None or self.peak_db(*window) >= threshold:
                return False
            first = self._quiet_match_sec
            if first is None or not 0 <= sec - first <= MATCHES_WITHIN_SEC:
                self._quiet_match_sec = sec
                return False
            if sec - first < MATCHES_APART_SEC:
                return False
        self._word_levels.clear()
        self._last_accept_sec = None
        self._relearning = False
        self._quiet_match_sec = None
        return True

    def heard_someone_else(self) -> None:
        """The quiet voice isn't only the caller's: their matches start again."""
        self._quiet_match_sec = None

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

    def voice_in_last(self, seconds: float, now_sec: float) -> bool:
        """Audio at the caller's level arrived in the last ``seconds``; False
        while that level isn't known."""
        threshold = self.threshold_db(now_sec)
        return (
            threshold is not None
            and self.peak_db(now_sec - seconds, now_sec) >= threshold
        )

    def word_level_db(self, word_start_sec: float) -> float:
        return self.peak_db(
            word_start_sec - WORD_WINDOW_BEFORE_SEC,
            word_start_sec + WORD_WINDOW_AFTER_SEC,
        )

    def ended_sound(self, word_start_sec: float) -> tuple[float, float] | None:
        """The sound a word came from, when silence has followed it.

        None while sound goes on after the word (more speech, or a TV), or
        before the caller's level is known; the word's own time is used then.
        """
        reference = self.reference_db
        if reference is None:
            return None
        around = [
            lvl
            for t, lvl in self._frames
            if word_start_sec - ROOM_BEFORE_SEC <= t <= word_start_sec + ROOM_AFTER_SEC
        ]
        if not around:
            return None
        room = float(np.percentile(around, ROOM_PERCENTILE))
        silence = max(reference - SILENCE_BELOW_CALLER_DB, room + SILENCE_OVER_ROOM_DB)
        audible = [t for t, lvl in self._frames if lvl > silence]
        before = [t for t in audible if t <= word_start_sec + WORD_WINDOW_AFTER_SEC]
        if not before or before[-1] < word_start_sec - MAX_WORD_LATE_SEC:
            return None
        end = before[-1]
        # What came next: another sound, or the newest audio we have.
        after = audible[len(before)] if len(audible) > len(before) else None
        if (self._frames[-1][0] if after is None else after) - end < SILENCE_GAP_SEC:
            return None
        start = end
        for t in reversed(before):
            if start - t > PHRASE_GAP_SEC or end - t > ENDED_SOUND_SEC:
                break
            start = t
        return start, end

    def judged_level_db(self, word_start_sec: float) -> float:
        """The level a word is judged by."""
        level = self.word_level_db(word_start_sec)
        sound = self.ended_sound(word_start_sec)
        return level if sound is None else max(level, self.peak_db(*sound))

    def no_sound(self, word_start_sec: float) -> bool:
        """The recognizer made this word up: the mic gave nothing it could be.

        Needs no caller's level, so it also covers a call's first word. Looks
        back as far as a word reported late can have been said.
        """
        return (
            self.peak_db(
                word_start_sec - MAX_WORD_LATE_SEC - ENDED_SOUND_SEC,
                word_start_sec + WORD_WINDOW_AFTER_SEC,
            )
            < NO_SOUND_DB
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
        if self.no_sound(word_start_sec):
            return False
        level = self.judged_level_db(word_start_sec)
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
            self._quiet_match_sec = None
        return True

    def allows_barge_in(self, now_sec: float, window_sec: float = 0.3) -> bool:
        """VAD-only barge-in needs recent input at the caller's level."""
        threshold = self.threshold_db(now_sec)
        return (
            threshold is None
            or self.peak_db(now_sec - window_sec, now_sec) >= threshold
        )
