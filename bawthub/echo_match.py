"""Recognize the bot's own reply coming back through the caller's mic (TASK-3782).

A phone on loudspeaker can feed the reply into its own mic. The recognizer then
"hears" the words the bot is saying, which used to cut the reply off and could
land in the caller's message. ``EchoMatcher`` knows which reply words are
playing at which moment, so a heard word that matches one of them around that
moment can be treated as echo. It only compares text and time; the handler
weighs that against whether the audio sounds like the caller.

Times are seconds on the handler's playback clock.
"""

from __future__ import annotations

import re
from collections import deque
from dataclasses import dataclass
from difflib import SequenceMatcher

# Word times are estimates (client buffering, Bluetooth, the phone's held
# pre-roll, the recognizer's own word times), so echo is looked for around them.
EARLY_SEC = 1.0
LAG_SEC = 2.0
# Once the reply is over, a caller's quick answer often repeats its last word
# ("...red or blue?" "Blue."). Echo comes back sooner than a person can answer.
LAG_AFTER_REPLY_SEC = 0.7
# Heard words this close together can be one run of the reply.
RUN_GAP_SEC = 2.5
RUN_SKIP = 3  # reply words a run may skip (the recognizer missed some)
KEEP_SEC = 15.0
CLOSE = 0.75
# In a run the next reply word is expected, so a mangled one still matches.
CLOSE_IN_RUN = 0.5
# Most of a multi-word result has to match for it to be echo.
MATCHED_SHARE = 0.6
RECENT_ECHO_SEC = 1.5
# How loud the echo gets, learned from the words that matched it. The caller is
# usually well above it; a sound this far over its loudest word isn't echo alone.
ECHO_LEVEL_WORDS = 8
ECHO_LEVEL_MIN_WORDS = 3
# Kept beyond those, so a sound can be compared with the words before it.
ECHO_LEVEL_KEEP = 32
OVER_ECHO_DB = 5.0

# Short words people use to cut in. One of these on its own is never treated as
# echo, only as part of a run the bot is speaking.
COMMANDS = frozenset(
    "stop wait no nope hold hey quit cancel pause enough yes yeah".split()
)

_WORD = re.compile(r"[^\W_]+(?:['’][^\W_]+)*")


def tokens(text: str) -> list[str]:
    return [w.lower().replace("’", "").replace("'", "") for w in _WORD.findall(text)]


def _clipped(heard: str, spoken: str) -> bool:
    """The recognizer dropped the end of a reply word: "holds" heard as "hold"."""
    return len(heard) >= 4 and spoken.startswith(heard)


def _close(heard: str, spoken: str, cutoff: float) -> bool:
    if heard == spoken:
        return True
    if heard in COMMANDS:
        return _clipped(heard, spoken)
    if len(heard) < 3 or len(spoken) < 3:
        return False
    if len(heard) >= 4 and heard in spoken:
        return True  # one reply word heard as two ("AdGuard", "ad guard")
    if min(len(heard), len(spoken)) < 4 and cutoff >= CLOSE:
        return False
    return SequenceMatcher(None, heard, spoken).ratio() >= cutoff


@dataclass
class _Spoken:
    index: int
    word: str
    play_at: float


@dataclass
class _Run:
    index: int = -1
    length: int = 0
    heard_at: float = float("-inf")


class EchoMatcher:
    def __init__(self) -> None:
        self._spoken: deque[_Spoken] = deque()
        self._next_index = 0
        self._run = _Run()
        self.last_echo_at = float("-inf")
        # (when the measured audio ended, its level)
        self._levels: deque[tuple[float, float]] = deque(maxlen=ECHO_LEVEL_KEEP)

    def add(self, text: str, play_at: float) -> None:
        """Reply words that finish playing at ``play_at``."""
        while self._spoken and self._spoken[0].play_at < play_at - KEEP_SEC:
            self._spoken.popleft()
        for word in tokens(text):
            self._spoken.append(_Spoken(self._next_index, word, play_at))
            self._next_index += 1

    def cut(self, now: float) -> None:
        """The reply stopped: words after ``now`` were never played."""
        while self._spoken and self._spoken[-1].play_at > now + 0.2:
            self._spoken.pop()

    def _around(self, heard_at: float, run: _Run) -> list[_Spoken]:
        if not self._spoken:
            return []
        over = heard_at > self._spoken[-1].play_at
        in_run = run.length > 0 and heard_at - run.heard_at <= RUN_GAP_SEC
        lag = LAG_AFTER_REPLY_SEC if over and not in_run else LAG_SEC
        return [
            s
            for s in self._spoken
            if heard_at - lag <= s.play_at <= heard_at + EARLY_SEC
        ]

    def playing(self, heard_at: float, lag_after_reply: float = LAG_SEC) -> bool:
        """Whether reply words could be in the mic audio at ``heard_at``.

        ``lag_after_reply`` is how long they still could be once it is over.
        """
        over = bool(self._spoken) and heard_at > self._spoken[-1].play_at
        lag = lag_after_reply if over else LAG_SEC
        return any(
            heard_at - lag <= s.play_at <= heard_at + EARLY_SEC for s in self._spoken
        )

    def _step(self, word: str, heard_at: float, run: _Run) -> tuple[bool, _Run]:
        around = self._around(heard_at, run)
        if run.length and heard_at - run.heard_at <= RUN_GAP_SEC:
            for s in around:
                if run.index < s.index <= run.index + RUN_SKIP:
                    if _close(word, s.word, CLOSE_IN_RUN if run.length > 1 else CLOSE):
                        return True, _Run(s.index, run.length + 1, heard_at)
        for s in around:
            if _close(word, s.word, CLOSE):
                return word not in COMMANDS, _Run(s.index, 1, heard_at)
        return False, run

    def match(self, text: str, heard_at: float, *, partial: bool = False) -> list[str]:
        """The heard words that are the reply's own, or [] when it isn't echo.

        ``partial`` text is revised until it is final, so it leaves no run.
        """
        words = tokens(text)
        if not words:
            return []
        run = _Run() if partial else self._run
        matched: list[str] = []
        for word in words:
            hit, run = self._step(word, heard_at, run)
            if hit:
                matched.append(word)
            elif word in COMMANDS:
                matched = []
                break
        if not partial:
            self._run = run
        if len(matched) < MATCHED_SHARE * len(words):
            return []
        return matched

    def command(self, text: str, heard_at: float) -> str | None:
        """A cut-in word ("stop") the bot isn't saying around this moment."""
        nearby = {s.word for s in self._around(heard_at, self._run)}
        for word in tokens(text):
            if word not in COMMANDS or word in nearby:
                continue
            if not any(_clipped(word, s) for s in nearby):
                return word
        return None

    def heard_echo(
        self,
        now: float,
        level_db: float | None = None,
        measured_until: float | None = None,
    ) -> None:
        self.last_echo_at = now
        if level_db is not None:
            until = now if measured_until is None else measured_until
            self._levels.append((until, level_db))

    def echo_level_db(self, before: float | None = None) -> float | None:
        """The loudest recent echo word in the mic, once a few were heard.

        ``before`` leaves out words measured after it: talking over the bot
        also raises the level around the bot's own words (TASK-3914).
        """
        levels = [
            lvl for until, lvl in self._levels if before is None or until <= before
        ]
        levels = levels[-ECHO_LEVEL_WORDS:]
        return max(levels) if len(levels) >= ECHO_LEVEL_MIN_WORDS else None

    @property
    def level_db(self) -> float | None:
        return self.echo_level_db()

    def db_over_echo(
        self, level_db: float, before: float | None = None
    ) -> float | None:
        """None while the echo's level isn't known."""
        echo = self.echo_level_db(before)
        return None if echo is None else level_db - echo

    def louder_than_echo(
        self, level_db: float, before: float | None = None
    ) -> bool | None:
        """None while the echo's level isn't known."""
        over = self.db_over_echo(level_db, before)
        return None if over is None else over >= OVER_ECHO_DB

    def echo_recently(self, now: float) -> bool:
        return now - self.last_echo_at <= RECENT_ECHO_SEC
