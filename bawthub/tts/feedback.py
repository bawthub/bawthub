"""Finite local status speech, serialized before a voice turn's real answer."""

from __future__ import annotations

import asyncio
import logging
from collections import OrderedDict
from collections.abc import AsyncGenerator, Awaitable, Callable, Hashable
from contextlib import aclosing
from typing import Literal

from bawthub.tts.base_provider import TTSAudioChunk, TTSMessage

logger = logging.getLogger(__name__)
FeedbackKind = Literal["acknowledgement", "progress"]
ACKNOWLEDGEMENT_TEXT = "One moment."
PROGRESS_TEXT = "Still working on that."

# Status phrases are fixed, so their PCM is reusable per provider voice. A hit
# replays at once instead of waiting on synthesis and real-time generation,
# which is what used to delay the acknowledgement and hold back a ready answer.
_PCM_CACHE_LIMIT = 32
_pcm_cache: OrderedDict[Hashable, tuple[TTSAudioChunk, ...]] = OrderedDict()


def cached_pcm(key: Hashable) -> tuple[TTSAudioChunk, ...] | None:
    chunks = _pcm_cache.get(key)
    if chunks is not None:
        _pcm_cache.move_to_end(key)
    return chunks


def store_pcm(key: Hashable, chunks: tuple[TTSAudioChunk, ...]) -> None:
    if not chunks:
        return
    _pcm_cache[key] = chunks
    _pcm_cache.move_to_end(key)
    while len(_pcm_cache) > _PCM_CACHE_LIMIT:
        _pcm_cache.popitem(last=False)


async def prewarm(
    stream: Callable[[str], AsyncGenerator[TTSMessage, None]],
    cache_key: Callable[[str], Hashable],
    *,
    timeout: float = 5.0,
) -> None:
    """Synthesize the acknowledgement once so the first turn replays it."""
    key = cache_key(ACKNOWLEDGEMENT_TEXT)
    if cached_pcm(key) is not None:
        return
    chunks: list[TTSAudioChunk] = []
    try:
        async with asyncio.timeout(timeout):
            async with aclosing(stream(ACKNOWLEDGEMENT_TEXT)) as messages:
                async for message in messages:
                    if isinstance(message, TTSAudioChunk) and message.pcm:
                        chunks.append(message)
    except Exception as exc:
        logger.warning("Voice feedback prewarm unavailable (%s)", type(exc).__name__)
        return
    store_pcm(key, tuple(chunks))


class TurnFeedback:
    """Own only optional status audio; never own transcript or turn completion.

    The answer session waits on ``answer_ready``. Once answer text exists,
    cancel an unheard notice or finish its short, timeout-bounded utterance.
    All output still goes through the call's captured audio queue.
    """

    def __init__(
        self,
        stream: Callable[[str], AsyncGenerator[TTSMessage, None]],
        emit: Callable[[TTSAudioChunk], Awaitable[None]],
        notice: Callable[[str, FeedbackKind], Awaitable[None]],
        is_current: Callable[[], bool],
        *,
        grace_seconds: float = 0.15,
        utterance_timeout: float = 2.0,
        progress_interval: float = 5.0,
        clock: Callable[[], float] | None = None,
        cache_key: Callable[[str], Hashable] | None = None,
        acknowledge: bool = True,
    ) -> None:
        self._stream = stream
        self._cache_key = cache_key
        self._emit = emit
        self._notice = notice
        self._is_current = is_current
        self._grace = grace_seconds
        self._acknowledge = acknowledge
        self._timeout = utterance_timeout
        self._progress_interval = progress_interval
        self._clock = clock or asyncio.get_running_loop().time
        self._task: asyncio.Task[None] | None = None
        self._tool_signal = asyncio.Event()
        self._last_notice = float("-inf")
        self._pcm_started = False
        self._answer_started = False
        self._closed = False
        self.answer_ready = asyncio.Event()

    def start(
        self,
        notice: Callable[[str, FeedbackKind], Awaitable[None]] | None = None,
    ) -> None:
        if notice is not None:
            self._notice = notice
        if not self._acknowledge:
            # No per-turn acknowledgement: only a tool still running a full
            # progress interval after submission earns a spoken status line.
            self._last_notice = self._clock()
            return
        self._task = asyncio.create_task(self._initial())

    async def _initial(self) -> None:
        try:
            async with asyncio.timeout(self._grace):
                await self._tool_signal.wait()
        except TimeoutError:
            pass
        await self._speak(ACKNOWLEDGEMENT_TEXT, "acknowledgement")

    async def tool_started(self, _call_id: str) -> None:
        if self._closed or self._answer_started or not self._is_current():
            return
        if self._task is not None and not self._task.done():
            # Wake the initial grace on a real tool event; coalesce events
            # while either notice is already being synthesized.
            self._tool_signal.set()
            return
        if self._clock() - self._last_notice < self._progress_interval:
            return
        self._task = asyncio.create_task(self._speak(PROGRESS_TEXT, "progress"))

    async def _speak(self, text: str, kind: FeedbackKind) -> None:
        if self._closed or self._answer_started or not self._is_current():
            return
        self._last_notice = self._clock()
        self._pcm_started = False
        key = self._cache_key(text) if self._cache_key is not None else None
        try:
            cached = cached_pcm(key) if key is not None else None
            if cached is not None:
                for message in cached:
                    if not await self._send(message, text, kind):
                        return
                return
            heard: list[TTSAudioChunk] = []
            async with asyncio.timeout(self._timeout):
                async with aclosing(self._stream(text)) as messages:
                    async for message in messages:
                        if not isinstance(message, TTSAudioChunk) or not message.pcm:
                            if self._closed or not self._is_current():
                                return
                            continue
                        if not await self._send(message, text, kind):
                            return
                        heard.append(message)
            if key is not None:
                store_pcm(key, tuple(heard))
        except Exception as exc:
            # A failed optional utterance cannot fail the LLM or expose its
            # provider's request/credential details through exception strings.
            logger.warning("Local voice feedback unavailable (%s)", type(exc).__name__)

    async def _send(
        self, message: TTSAudioChunk, text: str, kind: FeedbackKind
    ) -> bool:
        if self._closed or not self._is_current():
            return False
        if not self._pcm_started:
            self._pcm_started = True
            await self._notice(text, kind)
        await self._emit(message)
        return True

    async def before_answer(self) -> None:
        self._answer_started = True
        task = self._task
        if task is not None:
            if not self._pcm_started:
                task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        self.answer_ready.set()

    async def close(self) -> None:
        self._closed = True
        if self._task is not None:
            self._task.cancel()
            await asyncio.gather(self._task, return_exceptions=True)
        self.answer_ready.set()
