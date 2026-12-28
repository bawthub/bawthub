"""VAD-only interruption must not cancel a reply nobody has heard yet."""

from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock

import numpy as np
import pytest

from bawthub.barge_in import UNINTERRUPTIBLE_BY_VAD_TIME_SEC
from bawthub.constants import SAMPLE_RATE, SAMPLES_PER_FRAME
from bawthub.handler import BawtHubHandler
from bawthub.tts import TTSAudioChunk
from tests.call_reply import start_reply


def speaking_handler(
    monkeypatch: pytest.MonkeyPatch,
) -> tuple[BawtHubHandler, AsyncMock]:
    handler = BawtHubHandler()
    stt = SimpleNamespace(
        pause_prediction=SimpleNamespace(value=0.0),  # VAD says "user talking"
        send_audio=AsyncMock(),
        received_words=0,
    )
    handler.quest_manager.quests["stt"] = cast(
        Any, SimpleNamespace(get_nowait=lambda: stt)
    )
    handler.chatbot.chat_history = [
        {"role": "user", "content": "hello"},
        {"role": "assistant", "content": ""},
    ]
    monkeypatch.setattr(handler, "determine_pause", lambda: False)
    monkeypatch.setattr(handler, "detect_long_silence", AsyncMock())
    interrupt = AsyncMock()
    monkeypatch.setattr(handler, "interrupt_bot", interrupt)
    monkeypatch.setattr(handler, "add_chat_message_delta", AsyncMock())
    handler.playback_clock = lambda: 20.0
    return handler, interrupt


def frame() -> tuple[int, np.ndarray]:
    return SAMPLE_RATE, np.zeros((1, SAMPLES_PER_FRAME), dtype=np.float32)


@pytest.mark.asyncio
async def test_pending_agent_reply_survives_vad(monkeypatch: pytest.MonkeyPatch):
    handler, interrupt = speaking_handler(monkeypatch)
    # Request started long ago (slow agent turn); no reply audio yet.
    handler.n_samples_received = SAMPLE_RATE * 20
    handler.reply.audio_start = None
    await handler.receive(frame())
    interrupt.assert_not_awaited()


@pytest.mark.asyncio
async def test_audible_reply_still_interruptible_after_grace(
    monkeypatch: pytest.MonkeyPatch,
):
    handler, interrupt = speaking_handler(monkeypatch)
    handler.n_samples_received = SAMPLE_RATE * 20
    handler.reply.audio_start = 20 - UNINTERRUPTIBLE_BY_VAD_TIME_SEC - 1
    handler.reply.audio_end = 25.0  # still playing
    await handler.receive(frame())
    assert handler.barge_in._cut_task is not None  # pyright: ignore[reportPrivateUsage]
    # checked off the receive loop (TASK-3782)
    await handler.barge_in._cut_task  # pyright: ignore[reportPrivateUsage]
    interrupt.assert_awaited_once()


@pytest.mark.asyncio
async def test_silent_gap_mid_reply_survives_vad(monkeypatch: pytest.MonkeyPatch):
    # First sentence played out; the agent is now running a tool.
    handler, interrupt = speaking_handler(monkeypatch)
    handler.n_samples_received = SAMPLE_RATE * 20
    handler.reply.audio_start = 5.0
    handler.reply.audio_end = 9.0
    await handler.receive(frame())
    interrupt.assert_not_awaited()


@pytest.mark.asyncio
async def test_resumed_audio_after_gap_gets_fresh_grace():
    handler = BawtHubHandler()
    handler.chatbot.chat_history = [
        {"role": "user", "content": "hello"},
        {"role": "assistant", "content": ""},
    ]
    second = SAMPLE_RATE  # one second of audio per chunk
    times = iter([10.0, 10.5, 30.0])
    clock = [0.0]
    handler.playback_clock = lambda: clock[0]

    async def chunks():
        for _ in range(3):
            # Playback time advances with no mic frames at all.
            clock[0] = next(times)
            yield TTSAudioChunk(pcm=[0.0] * second, sample_rate=SAMPLE_RATE)

    seen: list[tuple[float | None, float | None]] = []

    async def record(_item: object) -> None:
        seen.append((handler.reply.audio_start, handler.reply.audio_end))

    handler.output_queue = cast(Any, SimpleNamespace(put=record))
    await handler._tts_loop(cast(Any, chunks()), start_reply(handler))  # pyright: ignore[reportPrivateUsage]
    # Chunk 2 queues behind chunk 1 (same segment, end 12 s); chunk 3
    # arrives after playback ended and opens a new segment with fresh grace.
    assert (10.0, pytest.approx(12.0)) in seen
    assert handler.reply.audio_start == 30.0
    assert handler.reply.audio_end == pytest.approx(31.0)
    assert handler.n_samples_received == 0


@pytest.mark.asyncio
async def test_tool_gap_while_mic_suppressed_survives_vad(
    monkeypatch: pytest.MonkeyPatch,
):
    # Codex's case: 4 s of reply queued, then a silent tool wait. The phone
    # sent little mic audio meanwhile (echo suppression), so the mic clock
    # lags; playback must still be judged over by wall time.
    handler, interrupt = speaking_handler(monkeypatch)
    clock = [0.0]
    handler.playback_clock = lambda: clock[0]
    handler.reply.audio_start = 0.0
    handler.reply.audio_end = 4.0
    handler.n_samples_received = int(SAMPLE_RATE * 3.5)
    # Same origin: a mic-clock predicate (3.5 s: past grace, inside the
    # 0-4 s segment) would interrupt, so this fails if receive regresses.
    clock[0] = 6.0
    await handler.receive(frame())
    interrupt.assert_not_awaited()


@pytest.mark.asyncio
async def test_grace_counts_from_first_reply_audio(monkeypatch: pytest.MonkeyPatch):
    handler, interrupt = speaking_handler(monkeypatch)
    handler.n_samples_received = SAMPLE_RATE * 20
    handler.reply.audio_start = 19.5  # audio began half a second ago
    await handler.receive(frame())
    interrupt.assert_not_awaited()


@pytest.mark.asyncio
async def test_a_sound_checked_against_one_reply_never_cuts_the_next(
    monkeypatch: pytest.MonkeyPatch,
):
    handler, interrupt = speaking_handler(monkeypatch)

    def play() -> None:
        reply = start_reply(handler)
        reply.audio_start = 20 - UNINTERRUPTIBLE_BY_VAD_TIME_SEC - 1
        reply.audio_end = 25.0

    async def caller_heard_as_the_next_reply_starts(*_a: Any) -> float:
        play()
        return 1.0

    monkeypatch.setattr(
        handler.voice_filter,
        "score_over_playback",
        caller_heard_as_the_next_reply_starts,
    )
    play()
    await handler.receive(frame())
    assert handler.barge_in._cut_task is not None  # pyright: ignore[reportPrivateUsage]
    await handler.barge_in._cut_task  # pyright: ignore[reportPrivateUsage]
    interrupt.assert_not_awaited()
