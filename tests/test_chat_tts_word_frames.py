"""TASK-3223: typed-chat TTS forwards word timings on the turn's audio clock."""

import asyncio
import json
from collections.abc import AsyncIterator, Callable
from typing import Protocol, cast
from unittest.mock import AsyncMock

import pytest
import sphn

from bawthub.tts import chat_tts_driver as driver
from bawthub.tts.base_provider import TTSAudioChunk, TTSWordTiming


class Turn(Protocol):
    async def start(self) -> None: ...

    async def feed(self, text: str) -> None: ...

    async def finish(self, fallback_text: str | None = None) -> None: ...


turn_synth = cast(Callable[..., Turn], vars(driver)["_TurnSynth"])


@pytest.mark.asyncio
async def test_word_timings_reach_the_browser_with_audio_time() -> None:
    class Session:
        async def __aenter__(self) -> "Session":
            return self

        async def __aexit__(self, *_args: object) -> None:
            pass

        async def send(self, _text: str) -> None:
            pass

        async def send_eos(self) -> None:
            pass

        def __aiter__(self) -> AsyncIterator[TTSAudioChunk | TTSWordTiming]:
            return self.stream()

        async def stream(self) -> AsyncIterator[TTSAudioChunk | TTSWordTiming]:
            yield TTSWordTiming(text="Hello", start_s=0.0, stop_s=0.4)
            yield TTSAudioChunk(pcm=[0.1] * 24000, sample_rate=24000)
            yield TTSWordTiming(text="there", start_s=0.5, stop_s=0.9)
            yield TTSAudioChunk(pcm=[0.1] * 12000, sample_rate=24000)

    class Template:
        def new_session(self, **_kwargs: object) -> Session:
            return Session()

    socket = AsyncMock()
    drained = asyncio.Event()
    turn = turn_synth(
        websocket=socket,
        send_lock=asyncio.Lock(),
        turn_id="t1",
        template=Template(),
        engine_voice="melina",
        opus_writer=sphn.OpusStreamWriter(24000),
        seq_box=[0],
        on_done=lambda _turn: drained.set(),
    )
    await turn.start()
    await turn.feed("A reply long enough to be spoken straight away.")
    await asyncio.wait_for(drained.wait(), 2)
    events = [json.loads(c.args[0]) for c in socket.send_text.call_args_list]
    words = [(e["text"], e["at"]) for e in events if e["type"] == "word"]
    assert words == [("Hello", 0.0), ("there", 0.5)]
    times = [e["t"] for e in events if e["type"] == "audio"]
    assert times and times == sorted(times)
    assert max(times) >= 1.5
