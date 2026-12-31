"""One reply spoken as consecutive TTS sessions (TASK-3339, TASK-3666).

Moshi speaks a word only once it has seen the words after it, or EOS. An
agent bot's reply often says a sentence, then runs tools for a minute before
its next text. With one session for the whole reply, the last words of that
sentence waited the whole minute. Calls and replies read aloud in chat both
speak through this.

``end_segment()`` sends EOS on the current session so what was sent plays
out. The next ``send()`` opens a new session, played after the previous one.
Iterating yields every session's messages in order; word timings are shifted
by the audio already played, so they stay relative to the reply's start.

A pause can split one chat bubble into several sessions, so ``end_bubble()``
marks where the bubble itself ends: ``on_bubble_end`` runs once everything sent
before it has played out (TASK-4681).
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from logging import getLogger
from typing import Any, AsyncIterator

from bawthub.llm.llm_utils import ends_sentence
from bawthub.tts.base_provider import (
    BaseTTSProvider,
    TTSAudioChunk,
    TTSMessage,
)
from bawthub.tts.voice_level import VoiceLevel

logger = getLogger(__name__)

# How long a reply's text may pause before its current session is ended so the
# words already sent are spoken.
SEGMENT_IDLE_S = 1.2
# TASK-4083: the same after a finished sentence. Its last words are held back
# while the rest plays, so waiting longer left a silence in a short line.
SENTENCE_IDLE_S = 0.3
# TASK-4751: the same for text that comes a whole line at a time.
WHOLE_LINE_IDLE_S = 0.05


class _BubbleEnd:
    """Queued behind a bubble's last session."""


def segment_idle_s(last_text: str) -> float:
    """How long to wait for more text after ``last_text``."""
    return SENTENCE_IDLE_S if ends_sentence(last_text) else SEGMENT_IDLE_S


class SegmentedTTS:
    """Speaks one reply through a sequence of provider sessions.

    ``first`` is an open session, or None to open one with the first text.
    A call goes on past a failed segment; with ``fail_fast`` the failure (or a
    session that ends before its EOS) ends the reply instead.
    ``level`` is the reply's one loudness setting, kept across its segments.
    ``on_segment_end`` runs when a segment has played out.
    """

    def __init__(
        self,
        first: BaseTTSProvider | None,
        open_next: Callable[[], Awaitable[BaseTTSProvider]],
        *,
        level: VoiceLevel | None = None,
        fail_fast: bool = False,
        on_segment_end: Callable[[], Awaitable[None]] | None = None,
        on_bubble_end: Callable[[], Awaitable[None]] | None = None,
    ) -> None:
        self._open_next = open_next
        self._level = level or VoiceLevel(None, None)
        self._fail_fast = fail_fast
        self._on_segment_end = on_segment_end
        self._on_bubble_end = on_bubble_end
        self._current = first
        self._last = first
        self._has_text = False
        self._closed = False
        self._lock = asyncio.Lock()
        self._opening: asyncio.Task[BaseTTSProvider] | None = None
        # Sessions still open; a closed one is skipped by playback.
        self._opened: list[BaseTTSProvider] = []
        self._segments: asyncio.Queue[BaseTTSProvider | _BubbleEnd | None] = (
            asyncio.Queue()
        )
        if first is not None:
            self._opened.append(first)
            self._segments.put_nowait(first)

    # Debug helpers read by the handler (voice, sample counters).
    def __getattr__(self, name: str) -> Any:
        if name.startswith("_"):
            raise AttributeError(name)
        return getattr(self._last, name)

    @property
    def opening(self) -> bool:
        """Whether the reply is waiting for its next session to open."""
        return self._opening is not None

    async def send(self, text: str) -> None:
        if not text:
            return
        async with self._lock:
            if self._closed:
                return
            if self._current is None:
                try:
                    session = await self._open()
                except Exception:
                    if self._fail_fast:
                        raise
                    # This text goes unspoken (it is still in the chat); the
                    # next text tries a fresh session.
                    logger.warning("Opening a TTS segment failed", exc_info=True)
                    return
                if session is None:
                    return  # the reply was stopped meanwhile
                if self._last is not None:
                    session.follow(self._last)
                self._opened.append(session)
                self._current = self._last = session
                self._has_text = False
                await self._segments.put(session)
            session = self._current
            try:
                await session.send(text)
            except Exception:
                if self._fail_fast:
                    raise
                # A broken session must not stall the reply: close it so its
                # playback ends, and let the next text open a fresh one.
                logger.warning("TTS segment failed mid-reply", exc_info=True)
                self._current = None
                await self._close(session)
                return
            self._has_text = True

    async def _open(self) -> BaseTTSProvider | None:
        """Open the next session; None if the reply was stopped meanwhile.

        TASK-3855: this can wait for a free speech stream, so it is a task of
        its own that ``__aexit__`` cancels, whoever is sending.
        """

        async def open_next() -> BaseTTSProvider:
            return await self._open_next()

        task = self._opening = asyncio.create_task(open_next())
        try:
            await asyncio.wait({task})
        except asyncio.CancelledError:
            if not task.cancelling():  # a second cancel would cut its cleanup
                task.cancel()
            await asyncio.wait({task})
            if not task.cancelled() and task.exception() is None:
                await self._close(task.result())
            raise
        finally:
            self._opening = None
        if task.cancelled():
            return None
        session = task.result()
        if self._closed:
            await self._close(session)
            return None
        return session

    async def end_segment(self) -> bool:
        """End the current session so its words play now; True if it did."""
        async with self._lock:
            if self._closed or self._current is None or not self._has_text:
                return False
            session, self._current = self._current, None
            await self._send_eos(session)
            return True

    async def end_bubble(self) -> None:
        """End the current session, and with it the bubble."""
        await self.end_segment()
        if not self._closed:
            await self._segments.put(_BubbleEnd())

    async def send_eos(self) -> None:
        """No more text in this reply."""
        async with self._lock:
            if self._closed:
                return
            self._closed = True
            if self._current is not None:
                session, self._current = self._current, None
                await self._send_eos(session)
            await self._segments.put(None)

    async def _send_eos(self, session: BaseTTSProvider) -> None:
        try:
            await session.send_eos()
        except Exception:
            if self._fail_fast:
                raise
            # Closing it ends its playback instead.
            logger.warning("TTS segment EOS failed", exc_info=True)
            await self._close(session)

    async def _close(self, session: BaseTTSProvider) -> None:
        if session in self._opened:
            self._opened.remove(session)
        try:
            await session.__aexit__(None, None, None)
        except Exception:  # noqa: BLE001 - nothing more to do with it
            logger.warning("Closing a TTS segment failed", exc_info=True)

    async def __aiter__(self) -> AsyncIterator[TTSMessage]:
        offset_s = 0.0
        while (session := await self._segments.get()) is not None:
            if isinstance(session, _BubbleEnd):
                if self._on_bubble_end is not None:
                    await self._on_bubble_end()
                continue
            if session not in self._opened:
                continue
            played_s = 0.0
            try:
                async for message in self._level.through(aiter(session)):
                    if isinstance(message, TTSAudioChunk):
                        played_s += len(message.pcm) / message.sample_rate
                    elif offset_s:
                        message = message.model_copy(
                            update={
                                "start_s": message.start_s + offset_s,
                                "stop_s": message.stop_s + offset_s,
                            }
                        )
                    yield message
            except Exception:
                if self._fail_fast:
                    raise
                # TASK-3666: a speech failure loses this segment's remaining
                # words, never the rest of the reply or the call's turn end.
                logger.warning("TTS segment playback failed", exc_info=True)
            if self._on_segment_end is not None:
                await self._on_segment_end()
            # It ended without our EOS: later text opens a fresh session.
            ended_early = self._current is session
            if ended_early:
                self._current = None
                self._closed = self._closed or self._fail_fast
            # Its speech stream goes to the next reply in line.
            if session in self._opened:
                await self._close(session)
            if ended_early and self._fail_fast:
                return
            offset_s += played_s

    async def __aenter__(self) -> SegmentedTTS:
        return self

    async def __aexit__(self, *exc: Any) -> None:
        self._closed = True
        if self._opening is not None and not self._opening.cancelling():
            self._opening.cancel()
        for session in list(self._opened):
            await self._close(session)
