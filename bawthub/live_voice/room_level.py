"""Tells sound from the room's own noise, one stretch of microphone at a time."""

from __future__ import annotations

import collections

import numpy as np

# Sound is this far over the room's own level.
ROOM_FACTOR = 3.0
MIN_LEVEL = 0.003
ROOM_SEC = 5.0


class RoomLevel:
    def __init__(self) -> None:
        self._levels: collections.deque[tuple[float, float]] = collections.deque()

    def is_sound(self, end_sec: float, samples: np.ndarray) -> bool:
        level = float(np.sqrt(np.mean(np.square(samples)))) if samples.size else 0.0
        self._levels.append((end_sec, level))
        while self._levels[0][0] < end_sec - ROOM_SEC:
            self._levels.popleft()
        room = float(np.percentile([v for _, v in self._levels], 10))
        # Speech from the very first frame would otherwise count as the room.
        return level >= max(MIN_LEVEL, min(ROOM_FACTOR * room, 0.02))
