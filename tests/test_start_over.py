# pyright: reportPrivateUsage=false
"""TASK-3883: Start over drops what was heard so far and keeps listening."""

import asyncio
from collections.abc import AsyncIterator
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, PropertyMock, patch

import numpy as np
import pytest

import bawthub.openai_realtime_api_events as ora
from bawthub.handler import BawtHubHandler
from bawthub.stt.speech_to_text import (
    STTMarkerMessage,
    STTPartialMessage,
    STTWordMessage,
)
from bawthub.stt_link import SttLink
from tests.call_harness import Call, voice_call


def _handler(text: str = "wrong words", at_sec: float = 10.0) -> BawtHubHandler:
    handler = BawtHubHandler()
    handler.stt_link.provider = "moshi"
    handler.chatbot.chat_history = [
        {"role": "assistant", "content": "Hello."},
        {"role": "user", "content": text},
    ]
    handler.n_samples_received = int(handler.input_sample_rate * at_sec)
    return handler


def _word(text: str, sec: float) -> STTWordMessage:
    return STTWordMessage(type="Word", text=text, start_time=sec)


class _Stt:
    def __init__(self, *messages: Any) -> None:
        self.messages = messages
        self.pause_prediction = SimpleNamespace(value=1.0)

    async def __aiter__(self) -> AsyncIterator[Any]:
        for message in self.messages:
            if callable(message):
                press: Any = message
                await press()
            else:
                yield message


def _events(handler: BawtHubHandler) -> list[Any]:
    out = []
    while not handler.output_queue.empty():
        out.append(handler.output_queue.get_nowait())
    return out


def _said(handler: BawtHubHandler) -> str:
    return handler.chatbot.chat_history[-1]["content"].strip()


@pytest.mark.asyncio
async def test_late_words_from_before_the_press_never_come_back() -> None:
    handler = _handler()
    await handler.start_over()
    assert handler.phase == "listening"
    assert _said(handler) == ""
    kinds = [type(e) for e in _events(handler)]
    assert ora.BawtHubUtteranceDiscarded in kinds

    await handler.stt_loop(
        _Stt(_word("late", 9.4), _word("later", 10.0), _word("right", 11.0))  # type: ignore[arg-type]
    )
    assert _said(handler) == "right"
    assert handler.user_turn_word_count == 1
    deltas = [
        e.delta
        for e in _events(handler)
        if isinstance(e, ora.ConversationItemInputAudioTranscriptionDelta)
    ]
    assert deltas == ["right"]


@pytest.mark.asyncio
@pytest.mark.parametrize("phase", ["listening", "captured", "review"])
async def test_start_over_relearns_a_quieter_mic(phase: Any) -> None:
    handler = _handler()
    handler.phase = phase
    gate = handler.speaker_gate
    gate.margin_db = 15
    gate.add_frame(9.8, np.full(320, 0.5, dtype=np.float32))
    assert gate.accept_word(9.8)
    if phase == "review":
        await handler.review.cancel_pending()
    else:
        await handler.start_over()
    gate.add_frame(11.0, np.full(320, 0.015, dtype=np.float32))
    gate.add_frame(12.7, np.full(320, 0.015, dtype=np.float32))
    scores = AsyncMock(side_effect=[None, None, (0.9, np.array([1.0, 0.0]))])
    with patch.object(handler.voice_filter, "_score_audio", new=scores):
        await handler.stt_loop(
            _Stt(_word("late", 9.8), _word("TV", 11.0), _word("right", 12.7))  # type: ignore[arg-type]
        )
    # A later match can teach volume, but cannot authorize the earlier word.
    assert _said(handler) == ""
    assert handler._quiet_retry == "TV right"
    assert gate.reference_db == pytest.approx(-36.5, abs=0.1)


@pytest.mark.asyncio
@pytest.mark.parametrize("narrates", [False, True])
@pytest.mark.parametrize("phase", ["listening", "captured", "review"])
async def test_only_the_quieter_replacement_reaches_the_bot(
    monkeypatch: pytest.MonkeyPatch, narrates: bool, phase: str
) -> None:
    def configure(call: Call) -> None:
        call.bots.settings = {"narrates_calls": narrates}

    monkeypatch.setattr(
        "bawthub.voice_filter.VoiceFilter._score_audio",
        AsyncMock(return_value=(0.9, np.array([1.0, 0.0]))),
    )
    async with voice_call(monkeypatch, configure, review_seconds=15) as call:
        call.say("discard.")
        await call.event("conversation.item.input_audio_transcription.delta")
        if phase == "review":
            await call.event("bawthub.pending_submit")
            call.send("bawthub.cancel_pending")
        else:
            if phase == "captured":
                await call.event("bawthub.conversation_state", state="captured")
            call.send("bawthub.start_over")
        cleared = await call.event("bawthub.utterance_discarded")
        call.rest(2.7)
        call.say("buy more bread.", far=True)
        await call.event("conversation.item.input_audio_transcription.delta", cleared)
        await call.event("bawthub.pending_submit", cleared, text="buy more bread.")
        call.send("bawthub.force_response")
        await call.until(lambda: call.bots.heard, "replacement sent")
        assert call.bots.heard == ["buy more bread."]


@pytest.mark.asyncio
async def test_quiet_preview_does_not_train_or_survive_another_discard() -> None:
    handler = _handler()
    gate = handler.speaker_gate
    gate.margin_db = 15
    gate.add_frame(8.0, np.full(320, 10 ** (-5.8 / 20), dtype=np.float32))
    assert gate.accept_word(8.0)
    await handler.start_over()
    assert gate.threshold_db(12.7) == pytest.approx(-24.8, abs=0.1)
    gate.add_frame(12.7, np.full(320, 10 ** (-35 / 20), dtype=np.float32))
    gate.add_frame(14.7, np.full(320, 10 ** (-42 / 20), dtype=np.float32))
    await handler.stt_loop(
        _Stt(_word("quiet", 12.7), _word("words", 14.7))  # type: ignore[arg-type]
    )
    assert _said(handler) == ""
    assert gate.reference_db == pytest.approx(-5.8, abs=0.1)
    assert handler._quiet_retry == "quiet words"
    await handler.start_over()
    assert not handler._quiet_retry


@pytest.mark.asyncio
@pytest.mark.parametrize("louder", [False, True])
async def test_unscored_replacement_is_previewed_until_explicit_send(
    monkeypatch: pytest.MonkeyPatch,
    louder: bool,
) -> None:
    async with voice_call(monkeypatch, review_seconds=0) as call:
        call.say("discard.")
        await call.event("conversation.item.input_audio_transcription.delta")
        call.send("bawthub.start_over")
        cleared = await call.event("bawthub.utterance_discarded")
        call.rest(2.7)
        call.say("don't", far=True)
        await call.event("bawthub.transcription_partial", cleared, text="don't")
        call.say("send it.", far=not louder)
        call.rest(4)
        await call.until(lambda: not call.unsaid_frames(), "pause without sending")
        assert not call.bots.heard
        await call.event(
            "bawthub.transcription_partial", cleared, text="don't send it."
        )
        call.send("bawthub.force_response")
        await call.until(lambda: call.bots.heard, "replacement sent")
        assert call.bots.heard == ["don't send it."]


@pytest.mark.asyncio
async def test_word_being_checked_when_pressed_is_dropped() -> None:
    handler = _handler()

    async def pressed_meanwhile(_text: str, _sec: float) -> bool:
        await handler.start_over()
        return True

    handler.barge_in.heard_is_caller = pressed_meanwhile  # type: ignore[method-assign]
    await handler.stt_loop(_Stt(_word("late", 9.9)))  # type: ignore[arg-type]
    assert _said(handler) == ""


@pytest.mark.asyncio
async def test_start_over_while_settling_cancels_flush_and_cleanup() -> None:
    handler = _handler()
    handler.phase = "captured"
    handler.stt_link.end_of_flush_time = 11.0
    handler.force_response_pending = True
    cleanup = asyncio.create_task(asyncio.sleep(60))
    handler.review.submit_task = cleanup
    await handler.start_over()
    await asyncio.sleep(0)

    assert cleanup.cancelled()
    assert handler.review.submit_task is None
    assert handler.stt_link.end_of_flush_time is None
    assert handler.force_response_pending is False
    assert handler.phase == "listening"
    assert _said(handler) == ""


@pytest.mark.asyncio
async def test_ignored_once_the_message_was_sent() -> None:
    handler = _handler()
    handler.phase = "waiting_llm"
    handler.reply.over = False
    await handler.start_over()
    assert _said(handler) == "wrong words"
    assert _events(handler) == []


@pytest.mark.asyncio
async def test_no_marker_echo_does_not_hide_future_guesses() -> None:
    handler = _handler()
    handler.stt_link.provider = "vosk"
    stt = SimpleNamespace(send_marker=AsyncMock())
    with patch.object(SttLink, "stt", new_callable=PropertyMock, return_value=stt):
        await handler.stt_loop(
            _Stt(  # type: ignore[arg-type]
                handler.start_over,
                _word("late", 9.8),
                STTPartialMessage(type="Partial", text="discarded"),
                _word("right", 12.0),
                STTPartialMessage(type="Partial", text="new words"),
            )
        )
    assert _said(handler) == "right"
    assert [
        e.text
        for e in _events(handler)
        if isinstance(e, ora.BawtHubTranscriptionPartial)
    ] == ["new words"]


@pytest.mark.asyncio
async def test_live_guess_of_the_old_words_is_hidden_until_it_ends() -> None:
    """Final-only STT: guesses carry no word time, so a marker ends them."""
    handler = _handler("")
    handler.stt_link.provider = "vosk"
    stt = SimpleNamespace(send_marker=AsyncMock())
    with patch.object(SttLink, "stt", new_callable=PropertyMock, return_value=stt):

        def guess(text: str) -> STTPartialMessage:
            return STTPartialMessage(type="Partial", text=text)

        await handler.stt_loop(
            _Stt(  # type: ignore[arg-type]
                handler.start_over,
                guess("wrong words"),
                STTMarkerMessage(type="Marker", id=0),  # an earlier flush
                guess("wrong words again"),
                _word("wrong", 9.0),
                STTMarkerMessage(type="Marker", id=1),
                guess("right"),
            )
        )
    stt.send_marker.assert_awaited_once_with(1)
    guesses = [
        e.text
        for e in _events(handler)
        if isinstance(e, ora.BawtHubTranscriptionPartial)
    ]
    assert guesses == ["right"]
    assert _said(handler) == ""
