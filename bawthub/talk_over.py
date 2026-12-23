"""TASK-3811: notice when someone talks over a reply and nothing comes of it.

Every rule that keeps a sound from cutting a reply used to return silently, so
"I was talking and it ignored me" left nothing to look at. This adds up the
loud mic audio heard while a reply plays; if the reply is still going a moment
later, or ended first, the call logs one line saying what held it back.
"""

from __future__ import annotations

from dataclasses import dataclass

# This much loud audio is talking, not a click.
MIN_LOUD_SEC = 0.4
# A sound normally cuts within this long of starting.
ACT_WITHIN_SEC = 1.5
# This much quiet ends one attempt to talk.
QUIET_SEC = 1.0
# At most one line per this long.
REPEAT_SEC = 5.0


@dataclass(frozen=True)
class Missed:
    """Talking over a reply that didn't cut it, on the input-audio clock."""

    start_sec: float
    end_sec: float
    peak: float
    blocker: str


class TalkOverWatch:
    def __init__(self) -> None:
        self._start = 0.0
        self._last_loud = 0.0
        self._loud_sec = 0.0
        self._peak = 0.0
        self._blocker = ""
        self._quiet_until = float("-inf")

    def reset(self) -> None:
        """The reply was cut, or the talking is over."""
        self._loud_sec = 0.0
        self._peak = 0.0
        self._blocker = ""

    def frame(
        self, now_sec: float, frame_sec: float, level: float, loud: bool, blocker: str
    ) -> Missed | None:
        """A mic frame heard while the reply plays."""
        if loud:
            if not self._loud_sec:
                self._start = now_sec - frame_sec
            self._loud_sec += frame_sec
            self._last_loud = now_sec
            self._peak = max(self._peak, level)
        elif not self._loud_sec:
            return None
        # The pause score trails the sound, so what holds it back after the
        # first loud frame counts too.
        self._blocker = blocker or self._blocker
        if now_sec - self._start >= ACT_WITHIN_SEC and self._loud_sec >= MIN_LOUD_SEC:
            return self._missed(now_sec, self._blocker)
        if now_sec - self._last_loud >= QUIET_SEC:
            self.reset()
        return None

    def reply_ended(self, now_sec: float) -> Missed | None:
        """The reply stopped playing on its own."""
        if self._loud_sec < MIN_LOUD_SEC:
            self.reset()
            return None
        return self._missed(now_sec, f"the reply ended first ({self._blocker})")

    def _missed(self, now_sec: float, blocker: str) -> Missed | None:
        missed = Missed(self._start, self._last_loud, self._peak, blocker)
        self.reset()
        if now_sec < self._quiet_until:
            return None
        self._quiet_until = now_sec + REPEAT_SEC
        return missed
