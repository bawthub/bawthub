"""TASK-4003: the iPhone app's call screen talks raw PCM16 on /v1/realtime?format=pcm16."""

import asyncio
import base64
import json
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock

import numpy as np
import pytest
from starlette.websockets import WebSocketDisconnect, WebSocketState

import bawthub.main_websocket as ws
from bawthub.constants import SAMPLE_RATE
from bawthub.exceptions import WebSocketClosedError
from bawthub.stt.opus_input import float32_to_pcm16


@pytest.mark.asyncio
async def test_the_voice_goes_out_as_pcm16():
    voice = np.linspace(-0.5, 0.5, 1920, dtype=np.float32)
    items: list[Any] = [(SAMPLE_RATE, voice)]
    sent: list[dict[str, Any]] = []

    async def emit():
        if not items:
            raise WebSocketClosedError()
        return items.pop(0)

    async def send_text(text: str) -> None:
        sent.append(json.loads(text))

    socket = SimpleNamespace(
        application_state=WebSocketState.CONNECTED,
        client_state=WebSocketState.CONNECTED,
        send_text=send_text,
        close=AsyncMock(),
    )
    with pytest.raises(WebSocketClosedError):
        await ws.emit_loop(
            cast(Any, socket),
            cast(Any, SimpleNamespace(emit=emit)),
            asyncio.Queue(),
            pcm16=True,
        )
    (delta,) = [m for m in sent if m["type"] == "response.audio.delta"]
    assert base64.b64decode(delta["delta"]) == float32_to_pcm16(voice)


@pytest.mark.asyncio
async def test_the_mic_comes_in_as_pcm16_and_the_format_is_confirmed(
    monkeypatch: pytest.MonkeyPatch,
):
    mic = np.array([0.0, 0.5, -0.5], np.float32)
    session = {"bot_id": "sample-bot", "user_id": "sample"}
    messages = [
        {"type": "session.update", "session": session},
        {
            "type": "input_audio_buffer.append",
            "audio": base64.b64encode(float32_to_pcm16(mic)).decode(),
        },
    ]

    async def receive_text() -> str:
        if messages:
            return json.dumps(messages.pop(0))
        raise WebSocketDisconnect(1000)

    sessions = SimpleNamespace(
        is_admitted=lambda _id: True,
        bot_of=lambda _id: "sample-bot",
        admit=lambda *_, **__: None,
        settled_bot=AsyncMock(side_effect=lambda bot_id: bot_id),
    )
    monkeypatch.setattr(ws, "voice_sessions", sessions)
    handler = SimpleNamespace(
        update_session=AsyncMock(),
        sync_front=AsyncMock(),
        receive=AsyncMock(),
        tts_mode=False,
    )
    queue: asyncio.Queue[Any] = asyncio.Queue()
    with pytest.raises(WebSocketClosedError):
        await ws.receive_loop(
            cast(Any, SimpleNamespace(receive_text=receive_text, headers={})),
            cast(Any, handler),
            queue,
            "sample-connection",
            pcm16=True,
        )
    assert queue.get_nowait().audio_format == "pcm16"
    rate, pcm = handler.receive.await_args.args[0]
    assert rate == SAMPLE_RATE
    assert pcm.shape == (1, 3)
    np.testing.assert_allclose(pcm[0], mic, atol=1e-4)
