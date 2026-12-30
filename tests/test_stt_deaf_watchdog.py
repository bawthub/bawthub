"""TASK-3474: a mid-call STT that hears a loud mic but gives no words reconnects."""

import asyncio
import logging
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock

import numpy as np
import pytest

import bawthub.stt.speech_to_text as stt_module
from bawthub.constants import FRAME_TIME_SEC, SAMPLE_RATE, SAMPLES_PER_FRAME
from bawthub.handler import BawtHubHandler
from bawthub.stt.speech_to_text import SpeechToText
from bawthub.stt_link import STT_DEAF_AUDIBLE_SEC

LOUD = np.full((1, SAMPLES_PER_FRAME), 3000, dtype=np.int16)  # ~0.09 RMS
QUIET = np.zeros((1, SAMPLES_PER_FRAME), dtype=np.int16)


def fake_stt() -> Any:
    stt = SimpleNamespace(
        provider="moshi",
        sent_samples=0,
        current_time=0.0,
        delay_sec=0.5,
        received_words=0,
        last_word=None,
        last_step_at=None,
        pause_prediction=SimpleNamespace(value=1.0),
        shutdown=AsyncMock(),
    )

    async def send_audio(audio: np.ndarray) -> None:
        stt.sent_samples += len(audio)

    stt.send_audio = send_audio
    return stt


def listening_handler(monkeypatch: pytest.MonkeyPatch, stt: Any) -> BawtHubHandler:
    handler = BawtHubHandler()
    handler.quest_manager.quests["stt"] = cast(
        Any, SimpleNamespace(get_nowait=lambda: stt, task=None)
    )
    monkeypatch.setattr(handler, "determine_pause", lambda: False)
    monkeypatch.setattr(handler, "detect_long_silence", AsyncMock())
    monkeypatch.setattr(handler.review, "hold_on_speech", AsyncMock())
    return handler


async def feed(handler: BawtHubHandler, samples: np.ndarray, seconds: float) -> None:
    for _ in range(int(round(seconds / FRAME_TIME_SEC))):
        await handler.receive((SAMPLE_RATE, samples))


@pytest.mark.asyncio
async def test_loud_mic_with_no_words_reconnects_stt(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    stt = fake_stt()
    handler = listening_handler(monkeypatch, stt)
    reconnect = AsyncMock()
    monkeypatch.setattr(handler.stt_link, "_reconnect", reconnect)
    # The check for an unheard voice, which is quicker, has its own tests.
    monkeypatch.setattr(handler.stt_link, "watch_unheard", lambda *_: None)

    with caplog.at_level(logging.WARNING, logger="bawthub.stt_link"):
        await feed(handler, LOUD, STT_DEAF_AUDIBLE_SEC - 1)
        await asyncio.sleep(0)
        reconnect.assert_not_awaited()
        await feed(handler, LOUD, 1.2)
        await asyncio.sleep(0)

    reconnect.assert_awaited_once()
    assert "STT deaf" in caplog.text
    assert "last STT step never ago" in caplog.text


@pytest.mark.asyncio
async def test_quiet_mic_and_heard_words_never_reconnect(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    stt = fake_stt()
    handler = listening_handler(monkeypatch, stt)
    reconnect = AsyncMock()
    monkeypatch.setattr(handler.stt_link, "_reconnect", reconnect)

    # A silent room for a minute is not deafness.
    await feed(handler, QUIET, 60)
    # Steady talk where the STT keeps producing words.
    for _ in range(20):
        await feed(handler, LOUD, 1.0)
        stt.received_words += 1
    await asyncio.sleep(0)
    reconnect.assert_not_awaited()


@pytest.mark.asyncio
async def test_reconnect_that_hears_nothing_backs_off(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    stt = fake_stt()
    handler = listening_handler(monkeypatch, stt)
    reconnect = AsyncMock()
    monkeypatch.setattr(handler.stt_link, "_reconnect", reconnect)
    monkeypatch.setattr(handler.stt_link, "watch_unheard", lambda *_: None)

    await feed(handler, LOUD, STT_DEAF_AUDIBLE_SEC + 0.2)
    await asyncio.sleep(0)
    assert reconnect.await_count == 1
    # Steady music: the next report waits twice as long.
    await feed(handler, LOUD, STT_DEAF_AUDIBLE_SEC + 0.2)
    await asyncio.sleep(0)
    assert reconnect.await_count == 1
    await feed(handler, LOUD, STT_DEAF_AUDIBLE_SEC)
    await asyncio.sleep(0)
    assert reconnect.await_count == 2


@pytest.mark.asyncio
async def test_reconnected_stt_maps_words_onto_the_call_clock(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    handler = BawtHubHandler()
    old = fake_stt()
    fresh = fake_stt()
    run_loop = AsyncMock()
    monkeypatch.setattr(handler, "stt_loop", run_loop)
    monkeypatch.setattr(handler, "determine_pause", lambda: False)
    monkeypatch.setattr(handler, "detect_long_silence", AsyncMock())
    monkeypatch.setattr(handler.review, "hold_on_speech", AsyncMock())

    async with handler.quest_manager:
        monkeypatch.setattr("bawthub.stt_link.connect_stt", AsyncMock(return_value=old))
        await handler.stt_link.start_up()
        await feed(handler, QUIET, 30)
        handler.stt_link.padding = [(10.0, 0.64)]

        monkeypatch.setattr(
            "bawthub.stt_link.connect_stt", AsyncMock(return_value=fresh)
        )
        await handler.stt_link._reconnect()  # pyright: ignore[reportPrivateUsage]
        assert handler.stt_link.stt is fresh
        old.shutdown.assert_awaited_once()
        assert handler.stt_link.padding == []

        await feed(handler, QUIET, 2)
        # The fresh STT's second 1.0 is 31 s into the call.
        assert handler.stt_link.to_input_sec(1.0) == pytest.approx(31.0)
        assert fresh.sent_samples == pytest.approx(
            2 * SAMPLE_RATE, abs=SAMPLES_PER_FRAME
        )


@pytest.mark.asyncio
async def test_hung_voice_filter_lets_the_word_through(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    handler = BawtHubHandler()
    monkeypatch.setattr("bawthub.barge_in.VOICE_FILTER_TIMEOUT_SEC", 0.05)

    async def hang(_sec: float, sound_end: float | None = None) -> bool:
        await asyncio.sleep(10)
        return False

    monkeypatch.setattr(handler.voice_filter, "accept_word", hang)
    assert await handler.barge_in._voice_filter_accepts(1.0)  # pyright: ignore[reportPrivateUsage]


@pytest.mark.asyncio
async def test_send_now_during_swap_flushes_the_fresh_stt(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    handler = BawtHubHandler()
    old, fresh = fake_stt(), fake_stt()
    handler.quest_manager.quests["stt"] = cast(
        Any, SimpleNamespace(get_nowait=lambda: old, task=None)
    )
    handler.phase = "listening"
    handler.chatbot.chat_history = [{"role": "user", "content": "hello there"}]
    flush = AsyncMock()
    monkeypatch.setattr(handler.stt_link, "flush", flush)

    async def swap() -> None:
        await asyncio.sleep(0.05)
        handler.quest_manager.quests["stt"] = cast(
            Any, SimpleNamespace(get_nowait=lambda: fresh, task=None)
        )
        handler.stt_link.swapping = False  # pyright: ignore[reportPrivateUsage]

    handler.stt_link.swapping = True  # pyright: ignore[reportPrivateUsage]
    handler.stt_link.reconnect_task = asyncio.create_task(swap())  # pyright: ignore[reportPrivateUsage]
    assert handler.stt_link.stt is None  # the closing connection is never handed out
    await handler.force_response()
    flush.assert_awaited_once_with(fresh, mid_speech=True)


@pytest.mark.asyncio
async def test_hangup_mid_swap_lets_the_swap_finish() -> None:
    handler = BawtHubHandler()
    finished: list[bool] = []

    async def swap() -> None:
        await asyncio.sleep(0.05)  # the old socket is still closing
        finished.append(True)

    handler.stt_link.reconnect_task = asyncio.create_task(swap())  # pyright: ignore[reportPrivateUsage]
    await handler.cleanup()
    assert finished == [True]


@pytest.mark.asyncio
async def test_shutdown_with_a_stuck_reader_still_releases_the_gpu_claim(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(stt_module, "ITERATOR_FINISH_TIMEOUT_SEC", 0.05)
    stt = SpeechToText("ws://stt.invalid")
    stt.websocket = cast(Any, SimpleNamespace(close=AsyncMock()))
    stt._iteration_started = True  # pyright: ignore[reportPrivateUsage]
    released = []
    monkeypatch.setattr(stt, "_release_gpu_work", lambda: released.append(True))

    await stt.shutdown()  # the reader never finishes the iterator

    assert stt.websocket is None
    assert released == [True]
