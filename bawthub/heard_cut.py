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
import time
from bisect import bisect_right
from typing import AsyncIterator

from bawthub.connections import service_headers
from bawthub.llm_client import FAILURES, request_json

logger = logging.getLogger(__name__)


class HeardTracker:
    """Raw-text offsets of spoken words and when each finished playing."""

    def __init__(self, message_id: str, bot_id: str | None, user_id: str | None):
        self.message_id = message_id
        self.bot_id = bot_id
        self.user_id = user_id
        self.raw = ""
        self.all_written = False
        self.written_at = 0.0  # when the last of it came
        # TASK-4751: the part of ``raw`` that is a short version of the reply.
        self.told_from: int | None = None  # None: not begun
        self.told_to: int | None = None  # None: to the end
        self._cursor = 0
        self.word_ends: list[int] = []
        self._timing_stops: list[float] = []
        self._timed_words = 0
        self.audio_s = 0.0

    async def capture(self, stream: AsyncIterator[str]) -> AsyncIterator[str]:
        """Pass the raw LLM stream through, keeping its text."""
        async for delta in stream:
            self.raw += delta
            self.written_at = time.time()
            yield delta
        self.all_written = True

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

    def end_segment(self) -> None:
        """A speech session has sent all its audio, so its words end within it.

        TASK-4833: Moshi puts the end of a session's last word a second or two
        past its audio, so that word never counted as heard.
        """
        for i in range(len(self._timing_stops) - 1, -1, -1):
            if self._timing_stops[i] <= self.audio_s:
                break
            self._timing_stops[i] = self.audio_s

    def played_s(self, unplayed_s: float) -> float:
        return max(0.0, self.audio_s - max(0.0, unplayed_s))

    def heard_offset(self, unplayed_s: float) -> int:
        """Raw-text offset after the last word fully played."""
        return self.offset_after(
            bisect_right(self._timing_stops, self.played_s(unplayed_s))
        )

    def offset_after(self, words: int) -> int:
        """Raw-text offset after this many spoken words."""
        if words <= 0 or not self.word_ends:
            return 0
        return self.word_ends[min(words, len(self.word_ends)) - 1]

    def timed_offset(self) -> int:
        """Raw-text offset after the last word timed."""
        return self.offset_after(self._timed_words)

    def next_word_is_told(self) -> bool:
        """Whether the next word to be timed belongs to the short version."""
        if self.told_from is None:
            return False
        end = self.offset_after(self._timed_words + 1)
        return self.told_from < end and (self.told_to is None or end <= self.told_to)

    def told_text(self, start: int, end: int) -> str:
        """What is there of the short version from ``start`` to ``end``."""
        if self.told_to is not None:
            end = min(end, self.told_to)
        return " ".join(self.raw[start:end].split())

    def rest_after(self, words: int) -> int | None:
        """The same, for a caller who heard ``words``; None if nothing is left
        or the voice didn't say which words it spoke."""
        if self.audio_s and not self._timing_stops:
            return None
        if self.all_written and words >= len(self.word_ends):
            return None
        return self.offset_after(words)


async def post_heard_cut(tracker: HeardTracker, offset: int) -> None:
    """Ask llm-bawt to keep only ``offset`` characters of the stored reply."""
    headers = service_headers()
    if not headers:
        logger.warning("heard cut skipped: no service token")
        return
    body = {"char_offset": offset, "bot_id": tracker.bot_id, "user_id": tracker.user_id}
    path = f"/v1/history/{tracker.message_id}/heard"
    try:
        data = await request_json("POST", path, deadline=10, json=body, headers=headers)
        logger.info(
            "heard cut %s at %d: %s", tracker.message_id, offset, data.get("applied")
        )
    except FAILURES as exc:
        logger.warning("heard cut failed for %s: %s", tracker.message_id, exc)
