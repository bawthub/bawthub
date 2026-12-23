"""One call reply spoken as consecutive TTS sessions (TASK-3666).

Moshi speaks a word only once it has seen the words after it, or EOS. An
agent bot's call reply often says a sentence, then runs tools for a minute
before its next text. With one session for the whole reply, the last words
of that sentence waited the whole minute and the call's word highlight froze
on them. Chat voice solved the same thing with segments (TASK-3339); this is
the call's version.

``end_segment()`` sends EOS on the current session so what was sent plays
out. The next ``send()`` opens a new session, played after the previous one.
Iterating yields every session's messages in order; word timings are shifted
by the audio already played, so they stay relative to the reply's start.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from logging import getLogger
from typing import Any, AsyncIterator

from bawthub.tts.base_provider import (
    BaseTTSProvider,
    TTSAudioChunk,
    TTSMessage,
)

logger = getLogger(__name__)

# How long a call reply's text may pause before its current session is ended
# so the words already sent are spoken (same as chat voice's SEGMENT_IDLE_S).
SEGMENT_IDLE_S = 1.2


class SegmentedTTS:
    """Speaks one reply through a sequence of provider sessions."""

    def __init__(
        self,
        first: BaseTTSProvider,
        open_next: Callable[[], Awaitable[BaseTTSProvider]],
    ) -> None:
        self._open_next = open_next
        self._current: BaseTTSProvider | None = first
        self._last: BaseTTSProvider = first
        self._has_text = False
        self._closed = False
        self._lock = asyncio.Lock()
        self._opening: asyncio.Task[BaseTTSProvider] | None = None
        self._opened: list[BaseTTSProvider] = [first]
        # Sessions closed after a failure; playback skips them.
        self._dead: set[int] = set()
        self._segments: asyncio.Queue[BaseTTSProvider | None] = asyncio.Queue()
        self._segments.put_nowait(first)

    # Debug helpers read by the handler (state(), voice, sample counters).
    def __getattr__(self, name: str) -> Any:
        if name.startswith("_"):
            raise AttributeError(name)
        return getattr(self._last, name)

    async def send(self, text: str) -> None:
        if not text:
            return
        async with self._lock:
            if self._closed:
                return
            if self._current is None:
                try:
                    session = await self._open()
                except Exception:  # noqa: BLE001 - the call goes on without it
                    # This text goes unspoken (it is still in the chat); the
                    # next text tries a fresh session.
                    logger.warning("Opening a TTS segment failed", exc_info=True)
                    return
                if session is None:
                    return  # the reply was stopped meanwhile
                self._opened.append(session)
                self._current = self._last = session
                self._has_text = False
                await self._segments.put(session)
            session = self._current
            try:
                await session.send(text)
            except Exception:  # noqa: BLE001 - the call goes on without it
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
        except Exception:  # noqa: BLE001 - closing ends its playback instead
            logger.warning("TTS segment EOS failed", exc_info=True)
            await self._close(session)

    async def _close(self, session: BaseTTSProvider) -> None:
        self._dead.add(id(session))
        try:
            await session.__aexit__(None, None, None)
        except Exception:  # noqa: BLE001 - nothing more to do with it
            logger.warning("Closing a TTS segment failed", exc_info=True)

    async def __aiter__(self) -> AsyncIterator[TTSMessage]:
        offset_s = 0.0
        while (session := await self._segments.get()) is not None:
            if id(session) in self._dead:
                continue
            played_s = 0.0
            try:
                async for message in session:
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
            except Exception:  # noqa: BLE001 - the next segment still plays
                # TASK-3666: a speech failure loses this segment's remaining
                # words, never the rest of the reply or the call's turn end.
                logger.warning("TTS segment playback failed", exc_info=True)
                if self._current is session:
                    self._current = None
                await self._close(session)
            offset_s += played_s

    async def __aenter__(self) -> SegmentedTTS:
        return self

    async def __aexit__(self, *exc: Any) -> None:
        self._closed = True
        if self._opening is not None and not self._opening.cancelling():
            self._opening.cancel()
        for session in self._opened:
            await self._close(session)
