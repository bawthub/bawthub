# pyright: reportPrivateUsage=false
"""TASK-2785 — a finished utterance waits in review before it is sent."""

import asyncio

import pytest

import bawthub.openai_realtime_api_events as ora
from bawthub.handler import BawtHubHandler
from bawthub.llm.llm_utils import USER_SILENCE_MARKER


def _handler(text: str = "turn on the lights") -> tuple[BawtHubHandler, list[str]]:
    handler = BawtHubHandler()
    handler.chatbot.chat_history = [
        {"role": "assistant", "content": "Hello."},
        {"role": "user", "content": text},
    ]
    handler.phase = "captured"
    sent: list[str] = []

    async def generate() -> None:
        sent.append(handler.chatbot.chat_history[-1]["content"])
        handler.force_response_pending = False
        await handler._set_phase("waiting_llm")

    handler._generate_response = generate  # type: ignore[method-assign]
    return handler, sent


def _events(handler: BawtHubHandler) -> list[object]:
    out = []
    while not handler.output_queue.empty():
        out.append(handler.output_queue.get_nowait())
    return out


@pytest.mark.asyncio
async def test_utterance_waits_in_review_then_sends() -> None:
    handler, sent = _handler()
    handler.review_seconds = 0.05
    await handler._submit_or_review()

    assert handler.phase == "review"
    pending = [e for e in _events(handler) if isinstance(e, ora.BawtHubPendingSubmit)]
    assert [(p.text, p.seconds) for p in pending] == [("turn on the lights", 0.05)]
    assert sent == []

    await asyncio.sleep(0.1)
    assert sent == ["turn on the lights"]
    assert handler.phase == "waiting_llm"


@pytest.mark.asyncio
async def test_cancel_discards_the_utterance() -> None:
    handler, sent = _handler()
    handler.review_seconds = 0.05
    await handler._submit_or_review()
    await handler.cancel_pending()
    await asyncio.sleep(0.1)

    assert sent == []
    assert handler.phase == "listening"
    assert handler.chatbot.chat_history[-1] == {"role": "user", "content": ""}
    assert handler.chatbot.conversation_state() == "waiting_for_user"
    # The next word starts a fresh utterance.
    assert await handler.add_chat_message_delta("again", "user") is True


@pytest.mark.asyncio
async def test_cancel_tells_the_client_to_drop_the_line() -> None:
    handler, _ = _handler()
    handler.review_seconds = 5
    await handler._submit_or_review()
    _events(handler)
    await handler.cancel_pending()
    kinds = [type(e) for e in _events(handler)]
    assert ora.BawtHubUtteranceDiscarded in kinds


@pytest.mark.asyncio
async def test_long_silence_nudge_skips_review() -> None:
    handler, sent = _handler(USER_SILENCE_MARKER)
    handler.review_seconds = 5
    await handler._submit_or_review()

    assert sent == [USER_SILENCE_MARKER]
    assert handler._review_task is None
    assert not any(isinstance(e, ora.BawtHubPendingSubmit) for e in _events(handler))


@pytest.mark.asyncio
async def test_cancel_restarts_the_long_silence_clock() -> None:
    handler, _ = _handler()
    handler.review_seconds = 5
    handler.waiting_for_user_start_time = 0.0
    handler.n_samples_received = handler.input_sample_rate * 100  # 100 s in
    await handler._submit_or_review()
    await handler.cancel_pending()

    assert handler.waiting_for_user_start_time == pytest.approx(100.0)
    await handler.detect_long_silence()
    # No nudge right after the cancel: the caller's line stays empty.
    assert handler.chatbot.chat_history[-1] == {"role": "user", "content": ""}


@pytest.mark.asyncio
async def test_send_now_skips_the_countdown() -> None:
    handler, sent = _handler()
    handler.review_seconds = 5
    await handler._submit_or_review()
    await handler.force_response()

    assert sent == ["turn on the lights"]
    assert handler._review_task is None


@pytest.mark.asyncio
async def test_forced_or_review_off_sends_at_once() -> None:
    handler, sent = _handler()
    handler.force_response_pending = True
    await handler._submit_or_review()
    assert sent == ["turn on the lights"]

    handler, sent = _handler()
    handler.review_seconds = 0
    await handler._submit_or_review()
    assert sent == ["turn on the lights"]


@pytest.mark.asyncio
async def test_pause_is_not_detected_again_during_review() -> None:
    handler, _ = _handler()
    handler.review_seconds = 5
    await handler._submit_or_review()
    assert handler.determine_pause() is False
    handler._stop_review_timer()


@pytest.mark.asyncio
async def test_cancel_outside_review_is_ignored() -> None:
    handler, sent = _handler()
    handler.phase = "listening"
    await handler.cancel_pending()
    assert handler.chatbot.chat_history[-1]["content"] == "turn on the lights"
    assert sent == []


@pytest.mark.asyncio
async def test_session_sets_review_seconds() -> None:
    handler, _ = _handler()
    await handler.update_session(
        ora.SessionConfig(allow_recording=False, review_seconds=0)
    )
    assert handler.review_seconds == 0


@pytest.mark.asyncio
async def test_stop_talking_needs_a_reply_in_flight() -> None:
    handler, _ = _handler()
    handler.chatbot.chat_history.append({"role": "assistant", "content": "Sure"})
    calls: list[str] = []

    async def interrupt() -> None:
        calls.append("interrupt")

    handler.interrupt_bot = interrupt  # type: ignore[method-assign]
    await handler.stop_talking()
    assert calls == []

    handler.turn_in_flight = True
    await handler.stop_talking()
    assert calls == ["interrupt"]


@pytest.mark.asyncio
async def test_voice_filter_learns_only_a_sent_turn() -> None:
    """TASK-2957: a cancelled review (maybe a bystander) teaches nothing."""
    handler, _ = _handler()
    handler.review_seconds = 5
    await handler._submit_or_review()
    assert handler._pending_learn is not None
    await handler.cancel_pending()
    assert handler._pending_learn is None

    spawned: list[tuple[float, float]] = []
    real = BawtHubHandler()
    real._spawn_learn = lambda a, b: spawned.append((a, b))  # type: ignore[method-assign]
    real._pending_learn = (1.0, 4.0)
    real.turn_in_flight = True  # stop right after the learning step
    await real._generate_response()
    assert spawned == [(1.0, 4.0)]
    assert real._pending_learn is None
