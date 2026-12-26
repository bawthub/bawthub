"""TASK-4225: silence before the caller's audio, so the first word isn't lost."""

from typing import Any

import msgpack
import numpy as np
import pytest

import bawthub.stt.speech_to_text as stt_module
from bawthub.constants import FRAME_TIME_SEC, SAMPLES_PER_FRAME, STT_DELAY_SEC
from bawthub.stt.speech_to_text import LEAD_IN_FRAMES, SpeechToText, STTWordMessage

LEAD_IN_SEC = LEAD_IN_FRAMES * FRAME_TIME_SEC


class Socket:
    def __init__(self, replies: list[dict[str, Any]]) -> None:
        self.sent: list[dict[str, Any]] = []
        self.replies = replies

    async def recv(self) -> bytes:
        return msgpack.packb({"type": "Ready"})

    async def send(self, data: bytes) -> None:
        self.sent.append(msgpack.unpackb(data))

    async def close(self) -> None:
        pass

    async def __aiter__(self):
        for reply in self.replies:
            yield msgpack.packb(reply)


async def connected(
    monkeypatch: pytest.MonkeyPatch, provider: str, replies: list[dict[str, Any]]
) -> tuple[SpeechToText, Socket]:
    socket = Socket(replies)

    async def connect(*_args: object, **_kwargs: object) -> Socket:
        return socket

    monkeypatch.setattr(stt_module.websockets, "connect", connect)
    stt = SpeechToText(provider=provider)
    await stt.start_up()
    return stt, socket


async def word_times(stt: SpeechToText) -> list[float]:
    return [m.start_time async for m in stt if isinstance(m, STTWordMessage)]


@pytest.mark.asyncio
@pytest.mark.parametrize("provider", ["moshi", "kyutai-mlx"])
async def test_silence_goes_first_and_no_clock_counts_it(
    monkeypatch: pytest.MonkeyPatch, provider: str
) -> None:
    step = {"type": "Step", "step_idx": 0, "prs": [0.0, 0.0, 1.0]}
    word = {"type": "Word", "text": "The", "start_time": LEAD_IN_SEC + 0.24}
    early = {"type": "Word", "text": "", "start_time": 0.0}
    stt, socket = await connected(
        monkeypatch, provider, [early, *[step] * LEAD_IN_FRAMES, word, step]
    )
    assert len(socket.sent) == LEAD_IN_FRAMES
    assert all(m["pcm"] == [0.0] * SAMPLES_PER_FRAME for m in socket.sent)
    assert stt.sent_samples == 0

    await stt.send_audio(np.ones(SAMPLES_PER_FRAME, dtype=np.float32))
    assert stt.sent_samples == SAMPLES_PER_FRAME

    assert await word_times(stt) == pytest.approx([0.0, 0.24])
    # Only the step after the silence moved the clock past its usual start.
    assert stt.current_time == pytest.approx(FRAME_TIME_SEC - STT_DELAY_SEC)
    await stt.shutdown()


@pytest.mark.asyncio
@pytest.mark.parametrize("provider", ["whisper", "vosk"])
async def test_whole_utterance_recognizers_get_no_silence(
    monkeypatch: pytest.MonkeyPatch, provider: str
) -> None:
    stt, socket = await connected(
        monkeypatch, provider, [{"type": "Word", "text": "The", "start_time": 0.24}]
    )
    assert socket.sent == []
    assert await word_times(stt) == [0.24]
    await stt.shutdown()
