"""TASK-2265: tearing down /v1/tts/chat mid-utterance must end _synth_loop."""

import asyncio
from unittest.mock import AsyncMock

import pytest
import sphn

from bawthub.tts import chat_route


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
            AsyncMock(), state, "v", sphn.OpusStreamWriter(24000)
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
            AsyncMock(), state, "v", sphn.OpusStreamWriter(24000)
        )
    )
    await started.wait()
    assert state.current is not None
    state.current.cancel()
    await asyncio.sleep(0.05)
    assert not loop.done()
    loop.cancel()
    await asyncio.wait([loop])
