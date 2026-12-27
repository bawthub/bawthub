# pyright: reportPrivateUsage=false
"""TASK-2785 — a finished utterance waits in review before it is sent."""

import asyncio

import numpy as np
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
        await handler.set_phase("waiting_llm")

    handler.generate_response = generate  # type: ignore[method-assign]
    return handler, sent


def _events(handler: BawtHubHandler) -> list[object]:
    out = []
    while not handler.output_queue.empty():
        out.append(handler.output_queue.get_nowait())
    return out


@pytest.mark.asyncio
async def test_utterance_waits_in_review_then_sends() -> None:
    handler, sent = _handler()
    handler.review.seconds = 0.05
    await handler.review.submit_or_review()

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
    handler.review.seconds = 0.05
    await handler.review.submit_or_review()
    await handler.review.cancel_pending()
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
    handler.review.seconds = 5
    await handler.review.submit_or_review()
    _events(handler)
    await handler.review.cancel_pending()
    kinds = [type(e) for e in _events(handler)]
    assert ora.BawtHubUtteranceDiscarded in kinds


@pytest.mark.asyncio
async def test_long_silence_nudge_skips_review() -> None:
    handler, sent = _handler(USER_SILENCE_MARKER)
    handler.review.seconds = 5
    await handler.review.submit_or_review()

    assert sent == [USER_SILENCE_MARKER]
    assert handler.review._timer_task is None
    assert not any(isinstance(e, ora.BawtHubPendingSubmit) for e in _events(handler))


@pytest.mark.asyncio
async def test_cancel_restarts_the_long_silence_clock() -> None:
    handler, _ = _handler()
    handler.review.seconds = 5
    handler.waiting_for_user_start_time = 0.0
    handler.n_samples_received = handler.input_sample_rate * 100  # 100 s in
    await handler.review.submit_or_review()
    await handler.review.cancel_pending()

    assert handler.waiting_for_user_start_time == pytest.approx(100.0)
    await handler.detect_long_silence()
    # No nudge right after the cancel: the caller's line stays empty.
    assert handler.chatbot.chat_history[-1] == {"role": "user", "content": ""}


@pytest.mark.asyncio
async def test_send_now_skips_the_countdown() -> None:
    handler, sent = _handler()
    handler.review.seconds = 5
    await handler.review.submit_or_review()
    await handler.force_response()

    assert sent == ["turn on the lights"]
    assert handler.review._timer_task is None


@pytest.mark.asyncio
async def test_forced_or_review_off_sends_at_once() -> None:
    handler, sent = _handler()
    handler.force_response_pending = True
    await handler.review.submit_or_review()
    assert sent == ["turn on the lights"]

    handler, sent = _handler()
    handler.review.seconds = 0
    await handler.review.submit_or_review()
    assert sent == ["turn on the lights"]


@pytest.mark.asyncio
async def test_pause_is_not_detected_again_during_review() -> None:
    handler, _ = _handler()
    handler.review.seconds = 5
    await handler.review.submit_or_review()
    assert handler.determine_pause() is False
    handler.review.stop_timer()


class _Stt:
    def __init__(self, prediction: float) -> None:
        self.pause_prediction = type("P", (), {"value": prediction})()


@pytest.mark.asyncio
async def test_voice_activity_during_review_holds_the_send() -> None:
    """TASK-3030: talking again stops the countdown before the first word."""
    handler, sent = _handler()
    handler.review.seconds = 0.05
    await handler.review.submit_or_review()
    await handler.review.hold_on_speech(_Stt(0.1))  # type: ignore[arg-type]
    await asyncio.sleep(0.1)

    assert sent == []
    assert handler.phase == "listening"
    # The coming words join the utterance that was in review.
    assert await handler.add_chat_message_delta(" and the fan", "user") is False
    assert handler.chatbot.chat_history[-1]["content"] == (
        "turn on the lights and the fan"
    )


@pytest.mark.asyncio
async def test_silence_during_review_keeps_the_countdown() -> None:
    handler, sent = _handler()
    handler.review.seconds = 0.05
    await handler.review.submit_or_review()
    await handler.review.hold_on_speech(_Stt(0.9))  # type: ignore[arg-type]
    await asyncio.sleep(0.1)

    assert sent == ["turn on the lights"]


@pytest.mark.asyncio
async def test_voice_at_countdown_end_waits_for_the_pause_score(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """TASK-3074: resuming in the countdown's last second still joins up."""

    monkeypatch.setattr("bawthub.utterance_review.REVIEW_RESUME_GRACE_SEC", 0.1)
    handler, sent = _handler()
    handler.review.seconds = 0.05
    handler.review.caller_voice_in_last = lambda _s: True  # type: ignore[method-assign]
    await handler.review.submit_or_review()
    await asyncio.sleep(0.08)  # countdown over, grace running
    assert sent == []
    await handler.review.hold_on_speech(_Stt(0.1))  # type: ignore[arg-type]
    await asyncio.sleep(0.15)

    assert sent == []
    assert handler.phase == "listening"


@pytest.mark.asyncio
async def test_quiet_countdown_end_sends_without_grace(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("bawthub.utterance_review.REVIEW_RESUME_GRACE_SEC", 5.0)
    handler, sent = _handler()
    handler.review.seconds = 0.05
    handler.review.caller_voice_in_last = lambda _s: False  # type: ignore[method-assign]
    await handler.review.submit_or_review()
    await asyncio.sleep(0.1)

    assert sent == ["turn on the lights"]


def test_caller_voice_needs_a_level_reference() -> None:
    handler = BawtHubHandler()
    assert handler.review.caller_voice_in_last(1.0) is False


@pytest.mark.asyncio
async def test_cancel_outside_review_is_ignored() -> None:
    handler, sent = _handler()
    handler.phase = "listening"
    await handler.review.cancel_pending()
    assert handler.chatbot.chat_history[-1]["content"] == "turn on the lights"
    assert sent == []


@pytest.mark.asyncio
async def test_session_sets_review_seconds() -> None:
    handler, _ = _handler()
    await handler.update_session(ora.SessionConfig(review_seconds=0))
    assert handler.review.seconds == 0


@pytest.mark.asyncio
async def test_stop_talking_needs_a_reply_in_flight() -> None:
    handler, _ = _handler()
    handler.chatbot.chat_history.append({"role": "assistant", "content": "Sure"})
    calls: list[str] = []

    async def interrupt(**_: object) -> None:
        calls.append("interrupt")

    handler.interrupt_bot = interrupt  # type: ignore[method-assign]
    await handler.stop_talking()
    assert calls == []

    handler.reply.over = False
    await handler.stop_talking()
    assert calls == ["interrupt"]


@pytest.mark.asyncio
async def test_voice_filter_learns_only_a_sent_turn() -> None:
    """TASK-2957: a cancelled review (maybe a bystander) teaches nothing."""
    handler, _ = _handler()
    handler.review.seconds = 5
    handler.turn_word_secs = [1.0, 1.4]
    await handler.review.submit_or_review()
    assert handler.review.pending_learn == [1.0, 1.4]
    await handler.review.cancel_pending()
    assert handler.review.pending_learn is None

    spawned: list[tuple[list[float], list[float]]] = []
    real = BawtHubHandler()
    real.review._spawn_learn = lambda a, b: spawned.append((a, b))  # type: ignore[method-assign]
    real.review.pending_learn = [1.0, 1.4]
    # Turned away during the countdown, after the turn was put up for review.
    real.rejected_secs.append(3.2)
    real.reply.over = False  # stop right after the learning step
    await real.generate_response()
    assert spawned == [([1.0, 1.4], [3.2])]
    assert real.review.pending_learn is None


# --- TASK-3031: transcript cleanup before review -----------------------------


def _cleanup(monkeypatch: pytest.MonkeyPatch, text: str, drop: bool = False) -> list:
    from bawthub.transcript_cleanup import Cleanup

    calls: list = []

    async def fake(raw: str, recent: list, bot_id: str | None = None) -> Cleanup:
        calls.append((raw, recent))
        return Cleanup(raw if drop else text, drop=drop)

    monkeypatch.setattr("bawthub.utterance_review.clean_transcript", fake)
    return calls


@pytest.mark.asyncio
async def test_review_shows_and_sends_the_cleaned_text(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls = _cleanup(monkeypatch, "Turn on the lights.")
    handler, sent = _handler("turn of the lights")
    handler.review.seconds = 0.05
    await handler.review.submit_or_review()
    pending = [e for e in _events(handler) if isinstance(e, ora.BawtHubPendingSubmit)]
    assert [p.text for p in pending] == ["Turn on the lights."]
    await asyncio.sleep(0.1)
    assert sent == ["Turn on the lights."]
    assert calls == [
        ("turn of the lights", [{"role": "assistant", "content": "Hello."}])
    ]


@pytest.mark.asyncio
async def test_cleanup_keeps_the_vocabulary_spelling(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """TASK-3324: cleanup must not turn a vocabulary name back into Cade."""
    from bawthub import stt_final_pass

    _cleanup(monkeypatch, "Tell Cade and Rivet to ship it.")

    async def settings() -> stt_final_pass.Settings:
        return stt_final_pass.Settings(True, ("Caid", "Rivet"))

    monkeypatch.setattr(stt_final_pass, "configured", lambda: True)
    monkeypatch.setattr(stt_final_pass, "settings", settings)
    handler, sent = _handler("tell Caid and Rivet to ship it")
    handler.review.seconds = 0.05
    await handler.review.submit_or_review()
    await asyncio.sleep(0.1)
    assert sent == ["Tell Caid and Rivet to ship it."]


@pytest.mark.asyncio
async def test_words_heard_during_vocabulary_fetch_win(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """TASK-3324: a slow vocabulary fetch never sends a stale message."""
    from bawthub import stt_final_pass

    _cleanup(monkeypatch, "Tell Cade to ship it.")
    entered = asyncio.Event()
    release = asyncio.Event()

    async def settings() -> stt_final_pass.Settings:
        entered.set()
        await release.wait()
        return stt_final_pass.Settings(True, ("Caid",))

    monkeypatch.setattr(stt_final_pass, "configured", lambda: True)
    monkeypatch.setattr(stt_final_pass, "settings", settings)
    handler, sent = _handler("tell Caid to ship it")
    last = handler.chatbot.chat_history[-1]
    handler.review._final_speech_pass = (  # type: ignore[method-assign]
        lambda _last, text: asyncio.sleep(0, text)
    )
    handler.review.seconds = 0
    task = asyncio.create_task(handler.review.submit_or_review())
    await entered.wait()
    last["content"] += " tomorrow"
    release.set()
    await task
    assert last["content"] == "tell Caid to ship it tomorrow"
    assert sent == []


@pytest.mark.asyncio
async def test_noise_is_dropped_not_sent(monkeypatch: pytest.MonkeyPatch) -> None:
    _cleanup(monkeypatch, "", drop=True)
    handler, sent = _handler("and")
    handler.review.seconds = 0.05
    await handler.review.submit_or_review()
    await asyncio.sleep(0.1)
    events = _events(handler)
    assert sent == []
    assert [e.text for e in events if isinstance(e, ora.BawtHubUtteranceDropped)] == [
        "and"
    ]
    assert any(isinstance(e, ora.BawtHubUtteranceDiscarded) for e in events)
    assert handler.phase == "listening"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("text", "theirs", "kept"),
    [
        ("oh my list today today", {1.0, 1.5, 2.0, 2.5, 3.0}, True),
        ("oh my list today today", {1.0, 1.5}, False),
        ("oh my list today today", set(), False),
        ("um and", {1.0, 1.5}, False),
    ],
)
async def test_the_callers_own_words_are_not_noise(
    monkeypatch: pytest.MonkeyPatch, text: str, theirs: set[float], kept: bool
) -> None:
    """TASK-4338: an odd line in the caller's voice is a mishearing. Having
    heard the caller earlier in the call says nothing about this line."""
    _cleanup(monkeypatch, "", drop=True)
    handler, sent = _handler(text)
    monkeypatch.setattr(type(handler.voice_filter), "active", True)
    handler.voice_filter.confirmed = True
    handler.turn_word_secs = [1.0 + i / 2 for i in range(len(text.split()))]

    async def caller(start: float, end: float) -> bool:
        return (start + end) / 2 in theirs

    monkeypatch.setattr(handler.voice_filter, "caller_throughout", caller)
    handler.review.seconds = 0.05
    await handler.review.submit_or_review()
    await asyncio.sleep(0.1)
    assert sent == ([text] if kept else [])


@pytest.mark.asyncio
async def test_send_now_is_never_dropped(monkeypatch: pytest.MonkeyPatch) -> None:
    _cleanup(monkeypatch, "", drop=True)
    handler, sent = _handler("and")
    handler.force_response_pending = True
    await handler.review.submit_or_review()
    assert sent == ["and"]


def _slow_cleanup(
    monkeypatch: pytest.MonkeyPatch, text: str, drop: bool = False
) -> asyncio.Event:
    from bawthub.transcript_cleanup import Cleanup

    release = asyncio.Event()

    async def fake(raw: str, recent: list, bot_id: str | None = None) -> Cleanup:
        await release.wait()
        return Cleanup(raw if drop else text, drop=drop)

    monkeypatch.setattr("bawthub.utterance_review.clean_transcript", fake)
    return release


@pytest.mark.asyncio
async def test_send_now_during_cleanup_sends_when_it_returns(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    release = _slow_cleanup(monkeypatch, "", drop=True)
    handler, sent = _handler("and the fan")
    handler.review.seconds = 5
    handler.review.submit_task = asyncio.create_task(handler.review.submit_or_review())
    await asyncio.sleep(0)
    assert handler.determine_pause() is False
    await handler.force_response()
    release.set()
    await handler.review.submit_task
    assert sent == ["and the fan"]


@pytest.mark.asyncio
async def test_words_heard_during_cleanup_win(monkeypatch: pytest.MonkeyPatch) -> None:
    release = _slow_cleanup(monkeypatch, "Turn on the lights.")
    handler, sent = _handler("turn of the lights")
    handler.review.seconds = 0
    handler.review.submit_task = asyncio.create_task(handler.review.submit_or_review())
    await asyncio.sleep(0)
    handler.chatbot.chat_history[-1]["content"] += " and the fan"
    release.set()
    await handler.review.submit_task
    assert sent == []
    assert (
        handler.chatbot.chat_history[-1]["content"] == "turn of the lights and the fan"
    )


def _cut_call(monkeypatch: pytest.MonkeyPatch) -> tuple[BawtHubHandler, list[str]]:
    """TASK-4115: live words stopped after "smell of"; the re-read has "paint"."""
    from bawthub import stt_final_pass

    async def settings() -> stt_final_pass.Settings:
        return stt_final_pass.Settings(True, ())

    async def transcribe(*_args: object, **_kw: object) -> list[dict]:
        texts = ["smell", "of", "paint"]
        return [
            {"text": t, "start": 0.5 + i * 0.4, "end": 0.8 + i * 0.4}
            for i, t in enumerate(texts)
        ]

    async def caller(_start: float, _end: float) -> bool:
        return True

    # The cleanup would drop the message as noise.
    _cleanup(monkeypatch, "", drop=True)
    monkeypatch.setattr(stt_final_pass, "configured", lambda: True)
    monkeypatch.setattr(stt_final_pass, "settings", settings)
    monkeypatch.setattr(stt_final_pass, "transcribe", transcribe)
    handler, sent = _handler("smell of")
    handler.review.seconds = 0
    second = np.full(handler.input_sample_rate, 0.1, np.float32)
    for sec in range(1, 5):
        handler.voice_filter.add_audio(float(sec), second)
    handler.n_samples_received = handler.input_sample_rate * 4
    handler.turn_word_secs = [0.6, 1.0]
    monkeypatch.setattr(handler.voice_filter, "caller_throughout", caller)
    return handler, sent


@pytest.mark.asyncio
async def test_a_lost_ending_comes_back_and_is_not_dropped_as_noise(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    handler, sent = _cut_call(monkeypatch)
    await handler.review.submit_or_review()
    assert sent == ["smell of paint"]


@pytest.mark.asyncio
async def test_a_softly_spoken_word_does_not_lose_the_ending(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    handler, sent = _cut_call(monkeypatch)
    # "paint" (1.3 to 1.6) is soft; the caller was at full level just before it.
    monkeypatch.setattr(handler.speaker_gate, "threshold_db", lambda _at: -30.0)
    monkeypatch.setattr(
        handler.voice_filter,
        "peak_db",
        lambda start, end: -20.0 if start <= 1.15 <= end else -40.0,
    )
    await handler.review.submit_or_review()
    assert sent == ["smell of paint"]


@pytest.mark.asyncio
async def test_a_resumed_review_is_reread_from_the_words_as_first_heard(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """TASK-4151: the first review already changed how many words there are."""
    handler, sent = _cut_call(monkeypatch)
    handler.turn_live_words = ["smell", "of"]
    handler.chatbot.chat_history[-1]["content"] = "the smell of it"
    await handler.review.submit_or_review()
    assert sent == ["smell of paint"]


@pytest.mark.asyncio
@pytest.mark.parametrize("why", ["voice", "rejected", "quiet", "playback", "slow"])
async def test_a_lost_ending_that_may_be_someone_else_stays_out(
    monkeypatch: pytest.MonkeyPatch, why: str
) -> None:
    from bawthub import utterance_review

    handler, sent = _cut_call(monkeypatch)

    async def answer(_start: float, _end: float) -> bool:
        await asyncio.sleep(1 if why == "slow" else 0)
        return why == "slow"

    if why in ("voice", "slow"):
        monkeypatch.setattr(handler.voice_filter, "caller_throughout", answer)
        monkeypatch.setattr(utterance_review, "CONFIRM_VOICE_TIMEOUT_SEC", 0.05)
    elif why == "rejected":
        handler.rejected_secs.append(1.3)
    elif why == "quiet":
        monkeypatch.setattr(handler.speaker_gate, "threshold_db", lambda _at: 0.0)
    else:
        monkeypatch.setattr(handler.barge_in, "reply_playing_at", lambda _at: True)
    await handler.review.submit_or_review()
    # Only "smell of" is left, and the cleanup still judges it as before.
    assert sent == []
