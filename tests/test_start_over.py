# pyright: reportPrivateUsage=false
"""TASK-3883: Start over drops what was heard so far and keeps listening."""

import asyncio
from collections.abc import AsyncIterator
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, PropertyMock, patch

import pytest

import bawthub.openai_realtime_api_events as ora
from bawthub.handler import BawtHubHandler
from bawthub.stt.speech_to_text import (
    STTMarkerMessage,
    STTPartialMessage,
    STTWordMessage,
)
from bawthub.stt_link import SttLink


def _handler(text: str = "wrong words", at_sec: float = 10.0) -> BawtHubHandler:
    handler = BawtHubHandler()
    handler.stt_link.provider = "moshi"
    handler.chatbot.chat_history = [
        {"role": "assistant", "content": "Hello."},
        {"role": "user", "content": text},
    ]
    handler.n_samples_received = int(handler.input_sample_rate * at_sec)
    handler.barge_in.heard_is_caller = AsyncMock(return_value=True)  # type: ignore[method-assign]
    handler.speaker_gate.accept_word = lambda _sec: True  # type: ignore[method-assign]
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
