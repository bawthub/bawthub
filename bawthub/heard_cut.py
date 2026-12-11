"""Keep only the heard part of an interrupted spoken reply (TASK-2992).

The voice pipeline speaks rechunked words (URLs stripped, spaces collapsed),
so a spoken word's position differs from its position in the stored reply.
``HeardTracker`` maps each spoken word to its end offset in the raw reply text
and records TTS word timings against the audio sent, so an interrupt can name
the character offset of the last word the caller actually heard. llm-bawt
truncates the stored reply there (``POST /v1/history/{id}/heard``).
"""

from __future__ import annotations

import logging
from bisect import bisect_right
from typing import AsyncIterator

import httpx

from bawthub.connections import ServiceTokenError, read_service_token
from bawthub.constants import LLM_SERVER

logger = logging.getLogger(__name__)


class HeardTracker:
    """Raw-text offsets of spoken words and when each finished playing."""

    def __init__(self, message_id: str, bot_id: str | None, user_id: str | None):
        self.message_id = message_id
        self.bot_id = bot_id
        self.user_id = user_id
        self.raw = ""
        self._cursor = 0
        self.word_ends: list[int] = []
        self._timing_stops: list[float] = []
        self._timed_words = 0
        self.audio_s = 0.0

    async def capture(self, stream: AsyncIterator[str]) -> AsyncIterator[str]:
        """Pass the raw LLM stream through, keeping its text."""
        async for delta in stream:
            self.raw += delta
            yield delta

    def add_word(self, word: str) -> None:
        """A rechunked word: find it in the raw text, forward only."""
        token = word.strip()
        if not token:
            return
        at = self.raw.find(token, self._cursor)
        if at < 0:
            # Rewritten by the rechunker; credit it up to what we have.
            end = len(self.raw)
        else:
            end = at + len(token)
        self._cursor = end
        self.word_ends.append(end)

    def add_timing(self, text: str, stop_s: float) -> None:
        """A TTS word timing; one entry per whitespace-separated word."""
        for _ in text.split():
            self._timing_stops.append(stop_s)
            self._timed_words += 1

    def add_audio(self, seconds: float) -> None:
        self.audio_s += seconds

    def heard_offset(self, unplayed_s: float) -> int:
        """Raw-text offset after the last word fully played."""
        played = max(0.0, self.audio_s - max(0.0, unplayed_s))
        words = bisect_right(self._timing_stops, played)
        if words <= 0 or not self.word_ends:
            return 0
        return self.word_ends[min(words, len(self.word_ends)) - 1]


async def post_heard_cut(tracker: HeardTracker, offset: int) -> None:
    """Ask llm-bawt to keep only ``offset`` characters of the stored reply."""
    try:
        token = read_service_token()
    except ServiceTokenError as exc:
        logger.warning("heard cut skipped: %s", exc)
        return
    if not token:
        logger.warning("heard cut skipped: no service token")
        return
    body = {"char_offset": offset, "bot_id": tracker.bot_id, "user_id": tracker.user_id}
    url = f"{LLM_SERVER}/v1/history/{tracker.message_id}/heard"
    try:
        async with httpx.AsyncClient(timeout=10) as client:
            res = await client.post(
                url, json=body, headers={"Authorization": f"Bearer {token}"}
            )
        res.raise_for_status()
        logger.info(
            "heard cut %s at %d: %s",
            tracker.message_id,
            offset,
            res.json().get("applied"),
        )
    except httpx.HTTPError as exc:
        logger.warning("heard cut failed for %s: %s", tracker.message_id, exc)
