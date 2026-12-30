"""Keeps a caller's audio within the rate a live speech service takes (TASK-4719).

A connection that stalls and catches up delivers seconds of speech at once. OpenAI
takes at most 5 s in a burst and 1.2x real time after that, and drops the rest. So
what doesn't fit waits its turn. A call that never stalls never waits.

To be level again soon, the pauses in what waits are shortened, so the wait is
usually over at the caller's next pause.
"""

from __future__ import annotations

import asyncio
import collections
import logging
from collections.abc import Awaitable, Callable

import numpy as np

from bawthub.constants import SAMPLE_RATE
from bawthub.live_voice.room_level import RoomLevel

logger = logging.getLogger(__name__)

# Under the service's own 5 s and 1.2x: our sends can bunch up on the way to it.
BURST_SEC = 4.0
RATE = 1.15
PIECE = SAMPLE_RATE  # the most sent at once
# What stays of a pause at each end, so words keep their edges.
PAUSE_EDGE_SEC = 0.3
# Speech without a pause can still pile up. Past this the oldest goes: an answer
# that comes later still is worse than one that missed the start.
MOST_WAITING_SEC = 15.0
WORTH_LOGGING_SEC = 0.5


def _sec(pcm: np.ndarray) -> float:
    return pcm.size / SAMPLE_RATE


class Pace:
    def __init__(self, send: Callable[[np.ndarray], Awaitable[None]]) -> None:
        self._send = send
        self._room = RoomLevel()
        self._heard_sec = 0.0
        # Seconds that may go out right now, as of ``_at``.
        self._allowed = BURST_SEC
        self._at = float("-inf")
        self._waiting: collections.deque[np.ndarray] = collections.deque()
        # The newest end of a pause; its middle is skipped.
        self._pause: collections.deque[np.ndarray] = collections.deque()
        self._quiet_sec = 0.0
        self._catching_up: asyncio.Task[None] | None = None
        self._most = self._skipped = self._lost = 0.0

    async def put(self, pcm: np.ndarray) -> None:
        """Send ``pcm`` now, or after what already waits. Never waits for that."""
        for start in range(0, pcm.size, PIECE):
            piece = pcm[start : start + PIECE]
            self._heard_sec += _sec(piece)
            sound = self._room.is_sound(self._heard_sec, piece)
            if self._catching_up is None and self._short_by(piece) <= 0:
                self._allowed -= _sec(piece)
                await self._send(piece)
                continue
            self._keep(piece, sound)
            if self._catching_up is None:
                self._catching_up = asyncio.create_task(self._catch_up())

    def stop(self) -> None:
        if self._catching_up is not None:
            self._catching_up.cancel()

    def _short_by(self, piece: np.ndarray) -> float:
        """Seconds of audio that must still be allowed before ``piece`` fits."""
        now = asyncio.get_running_loop().time()
        self._allowed = min(BURST_SEC, self._allowed + (now - self._at) * RATE)
        self._at = now
        return _sec(piece) - self._allowed

    def _keep(self, piece: np.ndarray, sound: bool) -> None:
        self._quiet_sec = 0.0 if sound else self._quiet_sec + _sec(piece)
        if sound:
            self._waiting.extend(self._pause)
            self._pause.clear()
        if self._quiet_sec <= PAUSE_EDGE_SEC:
            self._waiting.append(piece)
        else:
            self._pause.append(piece)
            while sum(map(_sec, self._pause)) - _sec(self._pause[0]) >= PAUSE_EDGE_SEC:
                self._skipped += _sec(self._pause.popleft())
        behind = sum(map(_sec, self._waiting))
        while behind > MOST_WAITING_SEC:
            gone = _sec(self._waiting.popleft())
            behind -= gone
            self._lost += gone
        self._most = max(self._most, behind)

    async def _catch_up(self) -> None:
        try:
            while queue := self._waiting or self._pause:
                if (short := self._short_by(queue[0])) > 0:
                    # Look again after it: the oldest may have been dropped.
                    await asyncio.sleep(short / RATE + 0.001)
                    continue
                piece = queue.popleft()
                self._allowed -= _sec(piece)
                await self._send(piece)
        except Exception as exc:  # the session's reader sees it end, and says so
            logger.warning("Live voice: caller's audio not sent: %s", exc)
            self._waiting.clear()
            self._pause.clear()
        finally:
            if self._most >= WORTH_LOGGING_SEC:
                logger.info(
                    "Live voice: caller's audio came in a burst, %.1f s waited; "
                    "skipped %.1f s of pauses and %.1f s of speech",
                    self._most,
                    self._skipped,
                    self._lost,
                )
            self._catching_up = None
            self._quiet_sec = self._most = self._skipped = self._lost = 0.0
