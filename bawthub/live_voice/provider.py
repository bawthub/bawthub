"""What a call needs from a live speech model, whoever makes it (TASK-4246)."""

from __future__ import annotations

from collections.abc import AsyncIterator
from dataclasses import dataclass
from typing import Protocol

import numpy as np


@dataclass(frozen=True)
class SpokenAudio:
    """The next stretch of the voice, silence included, at SAMPLE_RATE."""

    pcm: np.ndarray


@dataclass(frozen=True)
class HeardText:
    text: str


@dataclass(frozen=True)
class SpokenText:
    text: str


@dataclass(frozen=True)
class WorkRequested:
    """The voice wants the bot to handle what the caller just said."""

    work_id: str


@dataclass(frozen=True)
class Usage:
    """Billed seconds of the session so far."""

    seconds: float


LiveEvent = SpokenAudio | HeardText | SpokenText | WorkRequested | Usage


class LiveVoice(Protocol):
    async def open(self) -> None:
        """Connect; raises when the session can't start."""
        ...

    async def send_audio(self, pcm: np.ndarray) -> None: ...

    async def tell(self, text: str, work_id: str | None = None) -> None:
        """Give it something to say to the caller in its own words."""
        ...

    async def note(self, text: str, work_id: str | None = None) -> None:
        """Let it know something without speaking."""
        ...

    def events(self) -> AsyncIterator[LiveEvent]:
        """Everything it does, until the session ends. Read by one reader."""
        ...

    async def close(self) -> None:
        """End the session, leaving the reader time to see the final usage."""
        ...
