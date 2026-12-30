"""TASK-3870: a call's words carry their place on the call's audio stream."""

import asyncio
import json
from types import SimpleNamespace
from typing import Any, cast

import numpy as np
import pytest
from starlette.websockets import WebSocketState

import bawthub.main_websocket as ws
import bawthub.openai_realtime_api_events as ora
from bawthub.constants import SAMPLE_RATE
from bawthub.exceptions import WebSocketClosedError
from bawthub.handler import BawtHubHandler
from bawthub.tts.base_provider import TTSAudioChunk, TTSWordTiming
from tests.call_reply import start_reply


@pytest.mark.asyncio
async def test_handler_places_a_word_against_the_audio_queued(
    monkeypatch: pytest.MonkeyPatch,
):
    async def no_sleep(_s: float) -> None:
        return None

    handler = BawtHubHandler()
    monkeypatch.setattr("bawthub.handler.asyncio.sleep", no_sleep)

    async def tts():
        yield TTSAudioChunk(pcm=[0.1] * SAMPLE_RATE, sample_rate=SAMPLE_RATE)
        yield TTSWordTiming(text="hello", start_s=0.25, stop_s=0.5)

    loop = cast(Any, handler)._tts_loop
    await loop(tts(), start_reply(handler))
    events = []
    while not handler.output_queue.empty():
        events.append(handler.output_queue.get_nowait())
    (word,) = [e for e in events if isinstance(e, ora.ResponseTextDelta)]
    assert word.at == pytest.approx(-0.75)
    assert word.end == pytest.approx(-0.5)


@pytest.mark.asyncio
async def test_emit_loop_counts_from_the_start_of_the_call():
    second = (SAMPLE_RATE, np.zeros(SAMPLE_RATE, dtype=np.float32))
    items: list[Any] = [
        second,
        ora.ResponseTextDelta(delta="one", at=-0.75),
        second,  # e.g. a spoken status line between replies
        ora.ResponseTextDelta(delta="two", at=-0.5, end=0.25),
        ora.ResponseTextDelta(delta="plain"),
    ]
    sent: list[dict[str, Any]] = []

    async def emit():
        if not items:
            raise WebSocketClosedError()
        return items.pop(0)

    async def send_text(text: str) -> None:
        sent.append(json.loads(text))

    async def close() -> None:
        return None

    socket = SimpleNamespace(
        application_state=WebSocketState.CONNECTED,
        client_state=WebSocketState.CONNECTED,
        send_text=send_text,
        close=close,
    )
    with pytest.raises(WebSocketClosedError):
        await ws.emit_loop(
            cast(Any, socket),
            cast(Any, SimpleNamespace(emit=emit)),
            asyncio.Queue(),
        )
    words = {m["delta"]: m["at"] for m in sent if m["type"] == "response.text.delta"}
    assert words == {"one": 0.25, "two": 1.5, "plain": None}
    ends = {m["delta"]: m["end"] for m in sent if m["type"] == "response.text.delta"}
    assert ends == {"one": None, "two": 2.25, "plain": None}
