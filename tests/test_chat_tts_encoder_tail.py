"""Real Opus regression: failed/cancelled turns must not leak partial PCM."""

import asyncio
import base64
import json
from collections.abc import AsyncIterator, Callable
from typing import Protocol, cast
from unittest.mock import AsyncMock

import numpy as np
import pytest
import sphn
from fastapi import WebSocket

from bawthub.tts import chat_turn
from bawthub.tts.base_provider import TTSAudioChunk, TTSProviderError
from bawthub.tts.opus_output import OpusOutput


class Turn(Protocol):
    async def start(self) -> None: ...

    async def feed(self, text: str) -> None: ...

    async def cancel(self) -> None: ...


turn_synth = cast(Callable[..., Turn], chat_turn.TurnSynth)


@pytest.mark.asyncio
@pytest.mark.parametrize("cancel", [False, True])
async def test_partial_encoder_tail_is_discarded(cancel: bool) -> None:
    emitted = asyncio.Event()

    class Session:
        async def __aenter__(self) -> "Session":
            return self

        async def __aexit__(self, *_args: object) -> None:
            pass

        async def send(self, _text: str) -> None:
            pass

        def __aiter__(self) -> AsyncIterator[TTSAudioChunk]:
            return self.stream()

        async def stream(self) -> AsyncIterator[TTSAudioChunk]:
            tone = 0.8 * np.sin(np.arange(500) * 2 * np.pi * 240 / 24000)
            yield TTSAudioChunk(pcm=tone.tolist(), sample_rate=24000)
            emitted.set()
            if cancel:
                await asyncio.Event().wait()
            raise TTSProviderError("Test stream failed.")

    class Template:
        def new_session(self, **_kwargs: object) -> Session:
            return Session()

    writer = OpusOutput()
    socket = AsyncMock()
    drained = asyncio.Event()
    turn = turn_synth(
        websocket=socket,
        send_lock=asyncio.Lock(),
        turn_id="partial",
        template=Template(),
        engine_voice="melina",
        opus_writer=writer,
        seq_box=[0],
        on_done=lambda _turn: drained.set(),
    )
    await turn.start()
    await turn.feed("A reply long enough to be spoken straight away.")
    await emitted.wait()
    if cancel:
        await turn.cancel()
    else:
        await asyncio.wait_for(drained.wait(), 2)
    # Next turn is pure silence. Without the restart it opens on the failed
    # turn's tone (peak 0.82).
    next_pcm = _page_hears(writer.append_pcm(np.zeros(1920, dtype=np.float32)))
    assert len(next_pcm) > 0
    assert float(np.max(np.abs(next_pcm))) < 0.01


def _page_hears(pages: bytes) -> np.ndarray:
    """The page's decoder starts over at a header and is silent before one."""
    assert pages.count(b"OpusHead") == pages.count(b"OpusTags") == 1
    assert pages.index(b"OpusHead") < pages.index(b"OpusTags") < 100
    return sphn.OpusStreamReader(24000).append_bytes(pages)


class ToneSession:
    """Speaks a tone, or nothing at all while ``quiet``."""

    def __init__(self, quiet: bool) -> None:
        self.quiet = quiet
        self.open = asyncio.Event()

    async def __aenter__(self) -> "ToneSession":
        return self

    async def __aexit__(self, *_args: object) -> None:
        pass

    async def send(self, _text: str) -> None:
        self.open.set()

    async def send_eos(self) -> None:
        pass

    def __aiter__(self) -> AsyncIterator[TTSAudioChunk]:
        return self.stream()

    async def stream(self) -> AsyncIterator[TTSAudioChunk]:
        if self.quiet:
            await asyncio.Event().wait()
        tone = 0.5 * np.sin(np.arange(4800) * 2 * np.pi * 240 / 24000)
        yield TTSAudioChunk(pcm=tone.tolist(), sample_rate=24000)
        await asyncio.Event().wait()


class Page:
    """One page's connection. ``stall``: its first audio frame never goes out."""

    def __init__(self, stall: bool = False) -> None:
        self.stall = stall
        self.stalled = asyncio.Event()
        self.heard = asyncio.Event()
        self.audio = b""
        self.opus = OpusOutput()
        self.lock = asyncio.Lock()
        self.seq = [0]

    async def send_text(self, raw: str) -> None:
        event = json.loads(raw)
        if event["type"] != "audio":
            return
        if self.stall:
            self.stall = False
            self.stalled.set()
            await asyncio.Event().wait()
        self.audio += base64.b64decode(event["delta"])
        self.heard.set()

    def sink(self) -> chat_turn.Sink:
        return chat_turn.Sink(cast(WebSocket, self), self.lock, self.opus, self.seq)


async def _speak(page: Page, quiet: bool = False) -> chat_turn.TurnSynth:
    session = ToneSession(quiet)

    class Template:
        def new_session(self, **_kwargs: object) -> ToneSession:
            return session

    turn = turn_synth(
        websocket=page,
        send_lock=page.lock,
        turn_id="t",
        template=Template(),
        engine_voice="melina",
        opus_writer=page.opus,
        seq_box=page.seq,
    )
    await turn.start()
    await turn.feed("A reply long enough to be spoken straight away.")
    await asyncio.wait_for(session.open.wait(), 2)
    return cast(chat_turn.TurnSynth, turn)


async def _next_reply_is_heard(page: Page) -> None:
    page.audio = b""
    page.heard.clear()
    turn = await _speak(page)
    await asyncio.wait_for(page.heard.wait(), 2)
    await turn.cancel()
    assert float(np.max(np.abs(_page_hears(page.audio)))) > 0.3


@pytest.mark.asyncio
async def test_a_reply_cut_before_its_first_sound_leaves_the_next_one_heard() -> None:
    """TASK-5068: the cut threw the stream's only headers away."""
    page = Page()
    await (await _speak(page, quiet=True)).cancel()
    assert page.audio == b""
    await _next_reply_is_heard(page)


@pytest.mark.asyncio
@pytest.mark.parametrize("by_page", [False, True])
async def test_a_reply_cut_during_its_first_send_leaves_the_next_one_heard(
    by_page: bool,
) -> None:
    page = Page(stall=True)
    turn = await _speak(page)
    await asyncio.wait_for(page.stalled.wait(), 2)
    if by_page:  # a stop on the page detaches it before the turn is cancelled
        await chat_turn.TurnView(turn, turn.sinks[0]).cancel()
    else:
        await turn.cancel()
    assert page.audio == b""
    await _next_reply_is_heard(page)


@pytest.mark.asyncio
async def test_every_page_of_a_shared_reply_hears_the_next_one() -> None:
    first, second = Page(), Page()
    turn = await _speak(first, quiet=True)
    turn.attach(second.sink())
    await turn.cancel()
    await _next_reply_is_heard(first)
    await _next_reply_is_heard(second)


@pytest.mark.asyncio
async def test_a_page_that_leaves_a_shared_reply_hears_its_next_one() -> None:
    first, second = Page(stall=True), Page()
    turn = await _speak(first)
    sink = second.sink()
    turn.attach(sink)
    second.opus.append_pcm(np.zeros(4800, dtype=np.float32))  # headers never sent
    assert not turn.detach(sink)
    await _next_reply_is_heard(second)
    await turn.cancel()
