"""TASK-2826: flush padding must not drift STT word times off the input clock."""

from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock

import numpy as np
import pytest

from bawthub.constants import FRAME_TIME_SEC, SAMPLE_RATE, SAMPLES_PER_FRAME
from bawthub.handler import BawtHubHandler

LOUD = np.full(SAMPLES_PER_FRAME, 0.2, dtype=np.float32)
QUIET = np.zeros(SAMPLES_PER_FRAME, dtype=np.float32)


def _stt() -> Any:
    stt = SimpleNamespace(
        sent_samples=0, current_time=0.0, delay_sec=0.5, send_marker=AsyncMock()
    )

    async def send_audio(audio: np.ndarray) -> None:
        stt.sent_samples += len(audio)

    stt.send_audio = send_audio
    return stt


@pytest.mark.asyncio
async def test_words_stay_audible_across_many_turns() -> None:
    handler = BawtHubHandler()
    stt = _stt()
    input_sec = 0.0
    for _turn in range(12):
        # One second of silence, then two seconds of the caller speaking.
        for samples in [QUIET] * 12 + [LOUD] * 25:
            input_sec += FRAME_TIME_SEC
            handler.speaker_gate.add_frame(input_sec, samples)
            await stt.send_audio(samples)
        # The STT reports the first word at its own clock, which includes
        # every flush's padding so far.
        word_stt_sec = stt.sent_samples / SAMPLE_RATE - 2.0
        word_input_sec = handler.stt_link.to_input_sec(word_stt_sec)
        assert word_input_sec == pytest.approx(input_sec - 2.0)
        assert handler.speaker_gate.accept_word(word_input_sec)
        await handler.stt_link.flush(stt)  # pyright: ignore[reportPrivateUsage]

    # Twelve flushes padded the STT clock well past the gate's history.
    assert stt.sent_samples / SAMPLE_RATE - input_sec > 5.0


@pytest.mark.asyncio
@pytest.mark.parametrize("mid_speech, waits", [(False, 0.5), (True, 2.1)])
async def test_send_now_waits_for_a_word_just_said(
    mid_speech: bool, waits: float
) -> None:
    """TASK-4035: the last word can come 1.6 s after it was said."""
    link, stt = BawtHubHandler().stt_link, _stt()
    link.provider = "moshi"
    await link.flush(stt, mid_speech=mid_speech)
    assert link.end_of_flush_time == pytest.approx(waits)
    # The silence must carry the recognizer past the end, or the turn hangs.
    padded = stt.sent_samples / SAMPLE_RATE
    assert padded > waits
    assert link.padding == [(0.0, pytest.approx(padded))]


@pytest.mark.asyncio
async def test_words_stay_on_the_clock_after_a_live_voice_gives_the_call_back(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """TASK-4506: the last recognizer's padding moved every word 3.8 s early."""
    handler = BawtHubHandler()
    link = handler.stt_link
    first, second = _stt(), _stt()
    for stt in (first, second):
        stt.provider, stt.shutdown = "moshi", AsyncMock()
    monkeypatch.setattr(
        "bawthub.stt_link.connect_stt", AsyncMock(side_effect=[first, second])
    )
    monkeypatch.setattr(handler, "stt_loop", AsyncMock())

    async def mic(stt: Any, seconds: int) -> None:
        for _ in range(round(seconds / FRAME_TIME_SEC)):
            handler.n_samples_received += SAMPLES_PER_FRAME
            await link.send_frame(stt, LOUD)

    async with handler.quest_manager:
        await link.start_up()
        for _turn in range(6):
            await mic(first, 10)
            await link.flush(first)

        # A bot with a live voice hears the caller itself for a while.
        handler.front = cast(Any, SimpleNamespace(key=None, close_later=lambda: None))
        await handler.quest_manager.remove("stt")
        handler.n_samples_received += 60 * SAMPLE_RATE
        # The call goes back to a bot without one.
        await handler.sync_front()
        assert link.stt is second
        # The last turn's end was timed on the old clock too.
        assert link.end_of_flush_time is None

        back_at = handler.audio_received_sec()
        await mic(second, 100)
        assert link.to_input_sec(90.0) == pytest.approx(back_at + 90.0)


def test_mapping_ignores_padding_after_the_word() -> None:
    handler = BawtHubHandler()
    handler.stt_link.padding = [(3.0, 0.64), (10.0, 0.64)]
    assert handler.stt_link.to_input_sec(2.0) == pytest.approx(2.0)
    assert handler.stt_link.to_input_sec(3.2) == pytest.approx(3.0)
    assert handler.stt_link.to_input_sec(5.0) == pytest.approx(4.36)
    assert handler.stt_link.to_input_sec(12.0) == pytest.approx(10.72)
