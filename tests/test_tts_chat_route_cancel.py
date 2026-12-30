"""/v1/tts/chat: teardown mid-utterance (TASK-2265) and per-utterance deadlines."""

import asyncio
import json
from collections.abc import AsyncIterator, Callable
from typing import Any
from unittest.mock import AsyncMock

import pytest

from bawthub.tts import chat_route
from bawthub.tts.base_provider import TTSAudioChunk, TTSWordTiming
from bawthub.tts.opus_output import OpusOutput


@pytest.mark.asyncio
async def test_synth_loop_exits_when_cancelled_mid_utterance(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    started = asyncio.Event()

    async def hang(*_args: object) -> None:
        started.set()
        await asyncio.Event().wait()

    monkeypatch.setattr(chat_route, "_synthesize_one", hang)
    state = chat_route._ConnectionState()  # pyright: ignore[reportPrivateUsage]
    state.queue.put_nowait({"seq": 1, "text": "hello"})
    loop = asyncio.create_task(
        chat_route._synth_loop(  # pyright: ignore[reportPrivateUsage]
            AsyncMock(), state, "v", OpusOutput()
        )
    )
    await started.wait()
    loop.cancel()
    await asyncio.wait_for(asyncio.wait([loop]), 2)
    assert loop.cancelled()


@pytest.mark.asyncio
async def test_stop_frame_cancel_keeps_synth_loop_running(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    started = asyncio.Event()

    async def hang(*_args: object) -> None:
        started.set()
        await asyncio.Event().wait()

    monkeypatch.setattr(chat_route, "_synthesize_one", hang)
    state = chat_route._ConnectionState()  # pyright: ignore[reportPrivateUsage]
    state.queue.put_nowait({"seq": 1, "text": "hello"})
    loop = asyncio.create_task(
        chat_route._synth_loop(  # pyright: ignore[reportPrivateUsage]
            AsyncMock(), state, "v", OpusOutput()
        )
    )
    await started.wait()
    assert state.current is not None
    state.current.cancel()
    await asyncio.sleep(0.05)
    assert not loop.done()
    loop.cancel()
    await asyncio.wait([loop])


CHUNK = TTSAudioChunk(pcm=[0.0] * 1920, sample_rate=24000)


async def _speak(text: str = "hello") -> list[dict[str, Any]]:
    socket = AsyncMock()
    sent: list[dict[str, Any]] = []

    async def send_text(data: str) -> None:
        sent.append(json.loads(data))

    async def send_json(data: dict[str, Any]) -> None:
        sent.append(data)

    socket.send_text = send_text
    socket.send_json = send_json
    await chat_route._synthesize_one(  # pyright: ignore[reportPrivateUsage]
        socket, "v", {"seq": 1, "text": text}, OpusOutput()
    )
    return sent


@pytest.fixture
def short_deadlines(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(chat_route, "STREAM_WAIT_S", 2.0)
    monkeypatch.setattr(chat_route, "FIRST_AUDIO_TIMEOUT_S", 0.1)
    monkeypatch.setattr(chat_route, "CHUNK_GAP_TIMEOUT_S", 0.1)


@pytest.mark.asyncio
@pytest.mark.usefixtures("short_deadlines")
async def test_waiting_in_line_and_a_long_message_are_not_timeouts(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls = 0

    async def stream(
        *_a: object, on_open: Callable[[], None], **_k: object
    ) -> AsyncIterator[TTSAudioChunk]:
        nonlocal calls
        calls += 1
        await asyncio.sleep(0.25)  # in line, longer than the first-audio limit
        on_open()
        for _ in range(8):  # longer in total than any one deadline
            await asyncio.sleep(0.04)
            yield CHUNK

    monkeypatch.setattr(chat_route, "stream_utterance", stream)
    sent = await _speak()
    assert calls == 1
    assert sent[-1]["type"] == "done"
    assert not [m for m in sent if m["type"] == "error"]


@pytest.mark.asyncio
@pytest.mark.usefixtures("short_deadlines")
async def test_an_engine_that_goes_quiet_mid_message_is_an_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def stream(
        *_a: object, on_open: Callable[[], None], **_k: object
    ) -> AsyncIterator[TTSAudioChunk]:
        on_open()
        yield CHUNK
        await asyncio.Event().wait()

    monkeypatch.setattr(chat_route, "stream_utterance", stream)
    sent = await asyncio.wait_for(_speak(), 2)
    assert [m["type"] for m in sent if m["type"] in ("done", "error")] == ["error"]


@pytest.mark.asyncio
async def test_a_message_that_is_only_code_finishes_without_speech(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def forbidden(*_a: object, **_k: object) -> None:
        pytest.fail("nothing to say")

    monkeypatch.setattr(chat_route, "stream_utterance", forbidden)
    assert await _speak("```\nx = 1\n```") == [{"type": "done", "seq": 1}]


@pytest.mark.asyncio
async def test_word_times_come_with_the_speech(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def stream(
        *_a: object, on_open: Callable[[], None], **_k: object
    ) -> AsyncIterator[TTSAudioChunk | TTSWordTiming]:
        on_open()
        yield TTSWordTiming(text="hel", start_s=0, stop_s=0.1)
        yield CHUNK
        yield TTSWordTiming(text="lo", start_s=0.08, stop_s=0.1, estimated=True)

    monkeypatch.setattr(chat_route, "stream_utterance", stream)
    assert [m for m in await _speak() if m["type"] == "word"] == [
        {"type": "word", "seq": 1, "text": "hel", "at": 0.0},
        {"type": "word", "seq": 1, "text": "lo", "at": 0.08, "estimated": True},
    ]
