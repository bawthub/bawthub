"""Exercise realtime flushes with the CPU adapter and real STT receive loop."""

import asyncio
import json
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock

import msgpack
import numpy as np
import pytest
from websockets.protocol import State

from bawthub.constants import SAMPLE_RATE, SAMPLES_PER_FRAME
from bawthub.handler import BawtHubHandler
from bawthub.stt.speech_to_text import SpeechToText
from cpu_stt_service.runtime import SpeechSession
from whisper_stt_service.runtime import Segment
from whisper_stt_service.runtime import SpeechSession as WhisperSession


class FinalOnlyRecognizer:
    """No silence endpoint: words exist only after FinalResult."""

    def __init__(self):
        self.speech = False

    def AcceptWaveform(self, data: bytes) -> bool:
        self.speech |= any(data)
        return False

    def Result(self) -> str:
        return "{}"

    def PartialResult(self) -> str:
        return json.dumps({"partial": "tail" if self.speech else ""})

    def FinalResult(self) -> str:
        return json.dumps(
            {"result": [{"word": "tail", "start": 0.0}] if self.speech else []}
        )


class LoopbackSocket:
    state = State.OPEN

    def __init__(self):
        self.messages: asyncio.Queue[bytes] = asyncio.Queue()
        self.idle = asyncio.Event()

    def __aiter__(self):
        return self

    async def __anext__(self) -> bytes:
        if self.messages.empty():
            self.idle.set()
        return await self.messages.get()


def whisper_session() -> WhisperSession:
    """The real Whisper adapter with an energy VAD and a canned transcript."""
    return WhisperSession(
        lambda audio, prompt: [Segment(0.0, "tail")],
        lambda window: 1.0 if float(np.abs(window).mean()) > 0.05 else 0.0,
    )


class LoopbackSTT(SpeechToText):
    def __init__(self, provider: str = "vosk"):
        super().__init__(provider=provider)
        self.session = (
            whisper_session()
            if provider == "whisper"
            else SpeechSession(FinalOnlyRecognizer)
        )
        self.socket = LoopbackSocket()
        self.websocket = cast(Any, self.socket)
        self.sent: list[dict] = []

    async def _send(self, data: dict):
        self.sent.append(data)
        self.socket.idle.clear()
        for message in self.session.process(data):
            self.socket.messages.put_nowait(msgpack.packb(message))


def wire_stt(handler: BawtHubHandler, provider: str = "vosk") -> LoopbackSTT:
    stt = LoopbackSTT(provider)
    handler.waiting_for_user_start_time = 0.0
    handler.quest_manager.quests["stt"] = cast(
        Any, SimpleNamespace(get_nowait=lambda: stt)
    )
    return stt


def silence() -> tuple[int, np.ndarray]:
    return SAMPLE_RATE, np.zeros((1, SAMPLES_PER_FRAME), dtype=np.float32)


@pytest.mark.parametrize("provider", ["vosk", "whisper"])
@pytest.mark.parametrize("mode", ["send", "paused", "natural"])
@pytest.mark.parametrize("existing_words", [False, True])
@pytest.mark.asyncio
async def test_flush_commits_tail_before_generation(
    monkeypatch: pytest.MonkeyPatch, mode: str, existing_words: bool, provider: str
):
    monkeypatch.setattr("bawthub.stt_link.STT_PROVIDER", provider)
    handler = BawtHubHandler()
    handler.paused = mode == "paused"
    # Flush order only; review before send is covered in test_review_before_send.
    handler.review.seconds = 0
    if existing_words:
        handler.chatbot.chat_history = [{"role": "user", "content": "earlier"}]
    stt = wire_stt(handler, provider)
    # Deliberately queue two seconds before reading. A stale current_time
    # must not permit generation before final words behind that backlog.
    speech = np.ones(SAMPLES_PER_FRAME, dtype=np.float32)
    for _ in range(25):
        await stt.send_audio(speech)
        # The mic heard it too: words with no sound are dropped (TASK-4832).
        handler.speaker_gate.add_frame(stt.sent_samples / SAMPLE_RATE, speech)
    handler.n_samples_received = stt.sent_samples
    generated: list[str] = []

    async def generate():
        generated.append(handler.chatbot.chat_history[-1]["content"].strip())
        handler.chatbot.chat_history.append({"role": "assistant", "content": ""})
        handler.reply.over = False

    monkeypatch.setattr(handler, "generate_response", generate)
    interrupt = AsyncMock()
    monkeypatch.setattr(handler, "interrupt_bot", interrupt)
    if mode == "natural":
        # Isolate the flush branch from the separate endpointing guards.
        monkeypatch.setattr(handler, "determine_pause", lambda: not generated)
        await handler.receive(silence())
    else:
        await handler.force_response()
        await handler.force_response()  # A second tap must not flush twice.
    assert [m["type"] for m in stt.sent].count("Marker") == 1
    assert handler.stt_link.end_of_flush_time is not None
    assert handler.stt_link.end_of_flush_time >= 2.0
    assert generated == []
    reader = asyncio.create_task(handler.stt_loop(stt))  # pyright: ignore[reportPrivateUsage]
    try:
        await asyncio.wait_for(stt.socket.idle.wait(), 2)
        await handler.receive(silence())
        # TASK-3031: the flushed turn is submitted off the receive loop.
        if handler.review.submit_task is not None:  # pyright: ignore[reportPrivateUsage]
            await handler.review.submit_task  # pyright: ignore[reportPrivateUsage]
        assert generated == ["earlier tail" if existing_words else "tail"]
        # Further silence cannot release late words into an assistant turn.
        await asyncio.wait_for(stt.socket.idle.wait(), 2)
        interrupt.assert_not_awaited()
        assert handler.chatbot.chat_history[-1]["role"] == "assistant"
    finally:
        reader.cancel()
        with pytest.raises(asyncio.CancelledError):
            await reader


@pytest.mark.parametrize("provider", ["vosk", "whisper"])
@pytest.mark.parametrize("paused", [False, True])
@pytest.mark.asyncio
async def test_empty_cpu_send_resets_without_generation(
    monkeypatch: pytest.MonkeyPatch, paused: bool, provider: str
):
    monkeypatch.setattr("bawthub.stt_link.STT_PROVIDER", provider)
    handler = BawtHubHandler()
    handler.paused = paused
    stt = wire_stt(handler, provider)
    generate = AsyncMock()
    monkeypatch.setattr(handler, "generate_response", generate)
    await handler.force_response()
    reader = asyncio.create_task(handler.stt_loop(stt))  # pyright: ignore[reportPrivateUsage]
    try:
        await asyncio.wait_for(stt.socket.idle.wait(), 2)
        await handler.receive(silence())
        generate.assert_not_awaited()
        assert handler.phase == "listening"
        assert not handler.force_response_pending
        assert handler.stt_link.end_of_flush_time is None
    finally:
        reader.cancel()
        with pytest.raises(asyncio.CancelledError):
            await reader


@pytest.mark.asyncio
async def test_moshi_flush_stays_silence_only(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr("bawthub.stt_link.STT_PROVIDER", "moshi")
    handler = BawtHubHandler()
    stt = wire_stt(handler)
    await handler.force_response()
    assert stt.sent == []  # Existing no-speech gate is unchanged.
    handler.chatbot.chat_history = [{"role": "user", "content": "earlier"}]
    await handler.force_response()
    assert len(stt.sent) == 28  # 0.5 s, and 1.6 s for a word just said (TASK-4035)
    assert all(message["type"] == "Audio" for message in stt.sent)


@pytest.mark.parametrize("provider,sent", [("whisper", 1), ("moshi", 0), ("vosk", 0)])
@pytest.mark.asyncio
async def test_reply_prompt_reaches_only_whisper(provider: str, sent: int):
    handler = BawtHubHandler()
    stt = wire_stt(handler, provider)
    await handler.stt_link.prompt("Try the Kestrel route.")  # pyright: ignore[reportPrivateUsage]
    await handler.stt_link.prompt("  ")  # pyright: ignore[reportPrivateUsage]
    prompts = [m for m in stt.sent if m["type"] == "Prompt"]
    assert prompts == [{"type": "Prompt", "text": "Try the Kestrel route."}] * sent


@pytest.mark.asyncio
async def test_reply_prompt_failure_never_breaks_the_turn(
    monkeypatch: pytest.MonkeyPatch,
):
    handler = BawtHubHandler()

    def broken() -> None:
        raise RuntimeError("STT quest failed")

    handler.quest_manager.quests["stt"] = cast(Any, SimpleNamespace(get_nowait=broken))
    await handler.stt_link.prompt("reply")  # pyright: ignore[reportPrivateUsage]
