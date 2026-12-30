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
    reader = sphn.OpusStreamReader(24000)
    for call in socket.send_text.call_args_list:
        event = json.loads(call.args[0])
        if event["type"] == "audio":
            reader.append_bytes(base64.b64decode(event["delta"]))
    # Next turn is pure silence. Without the flush it opens on the failed turn's
    # tone (peak 0.82); with it, only the tone's hard cut settling (0.005).
    next_pcm = reader.append_bytes(writer.append_pcm(np.zeros(1920, dtype=np.float32)))
    assert len(next_pcm) > 0
    assert float(np.max(np.abs(next_pcm))) < 0.01
