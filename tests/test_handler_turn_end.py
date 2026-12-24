"""TASK-2265 — end-of-turn bookkeeping in BawtHubHandler."""

import asyncio
import time
from typing import Any

import httpx
import pytest

import bawthub.handler as handler_mod
import bawthub.openai_realtime_api_events as ora
from bawthub.handler import BawtHubHandler
from bawthub.llm.llm_utils import USER_SILENCE_MARKER
from bawthub.tts.call_turns import take_release

_real_sleep = asyncio.sleep


class FakeTTS:
    def __init__(self) -> None:
        self.sent: list[str] = []
        self.eos = False

    async def send(self, text: str) -> None:
        self.sent.append(text)

    async def send_eos(self) -> None:
        self.eos = True


class FakeTTSQuest:
    def __init__(self, tts: FakeTTS) -> None:
        self.tts = tts

    async def get(self) -> FakeTTS:
        return self.tts


def _fake_llm(chunks: list[str], exc: BaseException | None = None):
    class FakeLLM:
        def __init__(self, **_: Any) -> None:
            pass

        async def chat_completion(self, _messages: Any):
            for chunk in chunks:
                yield chunk
            if exc is not None:
                raise exc

    return FakeLLM


def _handler(
    monkeypatch: pytest.MonkeyPatch, llm_cls: type, tts_quest: FakeTTSQuest | None
) -> BawtHubHandler:
    handler = BawtHubHandler()
    handler.chatbot.chat_history = [{"role": "user", "content": "hi"}]
    handler.turn_in_flight = True
    monkeypatch.setattr(handler_mod, "StatelessLLMStream", llm_cls)

    async def start_up_tts(_i: int, *, feedback: bool = False):
        return tts_quest

    monkeypatch.setattr(handler, "start_up_tts", start_up_tts)

    async def no_sleep(_s: float):
        return None

    monkeypatch.setattr(handler_mod.asyncio, "sleep", no_sleep)
    return handler


def _drain(handler: BawtHubHandler) -> list[Any]:
    out = []
    while not handler.output_queue.empty():
        out.append(handler.output_queue.get_nowait())
    return out


def _notices(handler: BawtHubHandler) -> list[str]:
    return [m.text for m in _drain(handler) if isinstance(m, ora.BawtHubVoiceNotice)]


@pytest.mark.asyncio
async def test_zero_word_reply_with_tts_quest_sends_eos(
    monkeypatch: pytest.MonkeyPatch,
):
    tts = FakeTTS()
    handler = _handler(
        monkeypatch, _fake_llm(["https://example.com/only"]), FakeTTSQuest(tts)
    )
    await handler._generate_response_task()  # pyright: ignore[reportPrivateUsage]
    assert tts.eos is True
    assert tts.sent == []


@pytest.mark.asyncio
async def test_handler_passes_selected_chat_session_to_request(
    monkeypatch: pytest.MonkeyPatch,
):
    seen: list[dict[str, Any]] = []

    class BoundLLM:
        def __init__(self, **kwargs: Any) -> None:
            seen.append(kwargs)

        async def chat_completion(self, _messages: Any):
            if False:
                yield ""

    handler = _handler(monkeypatch, BoundLLM, None)
    handler.session_id = "selected-chat"
    await handler._generate_response_task()  # pyright: ignore[reportPrivateUsage]
    assert len(seen) == 1
    assert seen[0]["session_id"] == "selected-chat"


@pytest.mark.parametrize(
    "exc",
    [
        httpx.HTTPStatusError(
            "503",
            request=httpx.Request("POST", "http://x"),
            response=httpx.Response(503),
        ),
        httpx.ReadTimeout("slow"),
        ValueError("Queued voice delivery changed scope"),
    ],
)
@pytest.mark.asyncio
async def test_llm_failure_finishes_turn_instead_of_raising(
    monkeypatch: pytest.MonkeyPatch, exc: Exception
):
    handler = _handler(monkeypatch, _fake_llm([], exc), None)
    await handler._generate_response_task()  # pyright: ignore[reportPrivateUsage]  # must not raise
    out = _drain(handler)
    assert any(isinstance(m, ora.BawtHubVoiceNotice) for m in out)
    assert any(isinstance(m, ora.ResponseAudioDone) for m in out)
    assert handler.turn_in_flight is False
    assert handler.phase == "listening"
    notice = next(m for m in out if isinstance(m, ora.BawtHubVoiceNotice))
    # Only a definite pre-admission 503 lets the client offer typed text back.
    assert notice.refused is isinstance(exc, httpx.HTTPStatusError)


@pytest.mark.asyncio
async def test_gate_released_before_post_turn_sleep(monkeypatch: pytest.MonkeyPatch):
    handler = BawtHubHandler()
    handler.turn_in_flight = True
    seen: list[bool] = []

    async def spy_sleep(_s: float):
        seen.append(handler.turn_in_flight)

    monkeypatch.setattr(handler_mod.asyncio, "sleep", spy_sleep)
    await handler._finalize_text_only_turn()  # pyright: ignore[reportPrivateUsage]
    assert seen == [False]


@pytest.mark.asyncio
async def test_paused_skip_resets_phase_to_listening():
    handler = BawtHubHandler()
    handler.paused = True
    handler.phase = "captured"
    await handler._generate_response()  # pyright: ignore[reportPrivateUsage]
    assert handler.phase == "listening"
    assert handler.turn_in_flight is False


@pytest.mark.asyncio
async def test_long_silence_marker_satisfies_min_speech(
    monkeypatch: pytest.MonkeyPatch,
):
    handler = BawtHubHandler()
    handler.chatbot.chat_history = []
    handler.user_turn_word_count = 0
    handler.n_samples_received = int(
        (handler_mod.USER_SILENCE_TIMEOUT + 5) * handler.input_sample_rate
    )
    handler.waiting_for_user_start_time = 0.0
    await handler.detect_long_silence()
    assert handler.chatbot.chat_history[-1]["content"] == USER_SILENCE_MARKER
    speech = handler.audio_received_sec() - handler.user_turn_started_sec
    assert handler.user_turn_word_count >= handler_mod.MIN_SPEECH_WORDS
    assert speech >= handler_mod.MIN_SPEECH_SEC


@pytest.mark.asyncio
@pytest.mark.parametrize("settled", [False, True])
async def test_empty_stream_speaks_nothing_and_shows_only_a_lost_reply(
    monkeypatch: pytest.MonkeyPatch, settled: bool
):
    """TASK-3865: a cancelled message is silent; a lost reply is on screen only."""
    tts = FakeTTS()
    llm_cls = _fake_llm([])
    llm_cls.settled = settled  # pyright: ignore[reportAttributeAccessIssue]
    handler = _handler(monkeypatch, llm_cls, FakeTTSQuest(tts))
    await handler._generate_response_task()  # pyright: ignore[reportPrivateUsage]
    assert tts.sent == []
    assert tts.eos is True
    assert _notices(handler) == ([] if settled else [handler_mod.LOST_REPLY_NOTICE])


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "exc", [httpx.ReadTimeout("slow"), httpx.RemoteProtocolError("cut off")]
)
async def test_failed_request_shows_one_notice_and_speaks_nothing(
    monkeypatch: pytest.MonkeyPatch, exc: Exception
):
    tts = FakeTTS()
    handler = _handler(monkeypatch, _fake_llm([], exc), FakeTTSQuest(tts))
    await handler._generate_response_task()  # pyright: ignore[reportPrivateUsage]
    assert tts.sent == []
    assert tts.eos is True
    assert _notices(handler) == [handler_mod.LOST_REPLY_NOTICE]


def _flaky_llm(fail_times: int, chunks: list[str]):
    calls = {"n": 0}

    class FlakyLLM:
        spoken_question_id: str | None = None

        def __init__(self, **_: Any) -> None:
            pass

        async def chat_completion(self, _messages: Any):
            calls["n"] += 1
            if calls["n"] <= fail_times:
                raise httpx.ConnectError("refused")
            for chunk in chunks:
                yield chunk

    return FlakyLLM, calls


@pytest.mark.asyncio
async def test_connect_error_retries_once_then_answers(monkeypatch: pytest.MonkeyPatch):
    tts = FakeTTS()
    llm_cls, calls = _flaky_llm(1, ["Hello ", "there."])
    handler = _handler(monkeypatch, llm_cls, FakeTTSQuest(tts))
    await handler._generate_response_task()  # pyright: ignore[reportPrivateUsage]
    assert calls["n"] == 2
    assert "".join(tts.sent).strip() == "Hello there."


@pytest.mark.asyncio
async def test_connect_error_twice_shows_one_notice(
    monkeypatch: pytest.MonkeyPatch,
):
    tts = FakeTTS()
    llm_cls, calls = _flaky_llm(5, ["unused"])
    handler = _handler(monkeypatch, llm_cls, FakeTTSQuest(tts))
    await handler._generate_response_task()  # pyright: ignore[reportPrivateUsage]
    assert calls["n"] == 2
    assert tts.sent == []
    assert _notices(handler) == [handler_mod.LOST_REPLY_NOTICE]


@pytest.mark.asyncio
async def test_scripted_reply_is_spoken_without_the_llm(
    monkeypatch: pytest.MonkeyPatch,
):
    # TASK-3473: a delivered reply is spoken by the call as written.
    tts = FakeTTS()
    handler = _handler(monkeypatch, _fake_llm(["never"]), FakeTTSQuest(tts))

    async def no_answer(*_a: Any, **_k: Any):
        raise AssertionError("a delivered reply is not an answer")

    monkeypatch.setattr(handler_mod, "answer_spoken", no_answer)
    await handler._generate_response_task("Delivered news here, read in full please.")  # pyright: ignore[reportPrivateUsage]
    assert "never" not in "".join(tts.sent)
    assert (
        "".join(tts.sent).split() == "Delivered news here, read in full please.".split()
    )
    assert tts.eos is True


@pytest.mark.asyncio
async def test_delivered_replies_wait_for_the_call_and_keep_order(
    monkeypatch: pytest.MonkeyPatch,
):
    # TASK-3473: a delivery arriving mid-reply waits; queued ones play in order.
    handler = BawtHubHandler()
    handler.user_id = "in-order"
    spoken: list[str | None] = []
    checks = iter([False, False, True, True])
    monkeypatch.setattr(handler, "_free_to_speak", lambda: next(checks, True))

    async def generate(scripted: str | None = None) -> bool:
        spoken.append(scripted)
        return True

    monkeypatch.setattr(handler, "_generate_response", generate)

    async def no_sleep(_s: float):
        return None

    monkeypatch.setattr(handler_mod.asyncio, "sleep", no_sleep)
    handler._delivered.extend([("first", 1.0, "t1"), ("second", 2.0, "t2")])  # pyright: ignore[reportPrivateUsage]
    await handler._speak_delivered_loop()  # pyright: ignore[reportPrivateUsage]
    assert spoken == ["first", "second"]


@pytest.mark.asyncio
async def test_delivered_goodbye_does_not_end_the_call(
    monkeypatch: pytest.MonkeyPatch,
):
    # TASK-3473 review: a delivery ending in "bye!" must not hang up.
    handler = BawtHubHandler()
    handler.chatbot.chat_history = [{"role": "assistant", "content": "See you, bye!"}]
    handler._turn_scripted = True  # pyright: ignore[reportPrivateUsage]
    await handler.check_for_bot_goodbye()
    assert handler.output_queue.empty()
    handler._turn_scripted = False  # pyright: ignore[reportPrivateUsage]
    await handler.check_for_bot_goodbye()
    assert not handler.output_queue.empty()


def _call_with_deliveries(
    monkeypatch: pytest.MonkeyPatch, tts: FakeTTS, chunks: list[str], user: str
) -> BawtHubHandler:
    """A call mid-turn (its own reply still coming), as deliveries arrive."""
    handler = _handler(monkeypatch, _fake_llm(chunks), FakeTTSQuest(tts))
    handler.user_id, handler.bot_id = user, "Helper-Bot"

    async def no_answer(*_a: Any, **_k: Any):
        return None

    async def yielding_sleep(_s: float):
        await _real_sleep(0.001)

    monkeypatch.setattr(handler_mod.asyncio, "sleep", yielding_sleep)
    monkeypatch.setattr(handler_mod, "answer_spoken", no_answer)
    monkeypatch.setattr(handler, "_free_to_speak", lambda: not handler.turn_in_flight)
    return handler


async def _spoken_when_free(
    handler: BawtHubHandler, monkeypatch: pytest.MonkeyPatch
) -> list[str | None]:
    spoken: list[str | None] = []

    async def generate(scripted: str | None = None) -> bool:
        spoken.append(scripted)
        return True

    monkeypatch.setattr(handler, "_generate_response", generate)
    handler.turn_in_flight = False
    task = handler._delivered_task  # pyright: ignore[reportPrivateUsage]
    assert task is not None
    await asyncio.wait_for(task, 5)
    return spoken


@pytest.mark.asyncio
async def test_reply_older_than_the_callers_turn_is_not_spoken_after_it(
    monkeypatch: pytest.MonkeyPatch,
):
    # TASK-3792: the delivery's turn began before the caller spoke, but its
    # reply reached the call a second after. The answer plays; it must not
    # be followed by the older reply.
    tts = FakeTTS()
    handler = _call_with_deliveries(monkeypatch, tts, ["The ", "answer."], "older")
    began = time.time() - 30
    turn = asyncio.create_task(handler._generate_response_task())  # pyright: ignore[reportPrivateUsage]
    await asyncio.sleep(0)
    handler.speak_delivered("Older reply.", began, "d1")
    await turn
    assert "".join(tts.sent).strip() == "The answer."
    assert await _spoken_when_free(handler, monkeypatch) == []


@pytest.mark.asyncio
async def test_reply_that_ran_while_the_callers_turn_was_queued_is_older(
    monkeypatch: pytest.MonkeyPatch,
):
    # TASK-3792: a delivery ahead in the bot's queue starts after the caller
    # spoke yet still comes before the answer in the chat.
    tts = FakeTTS()
    handler = _call_with_deliveries(monkeypatch, tts, [], "queued")

    class QueuedLLM:
        def __init__(self, **_: Any) -> None:
            pass

        async def chat_completion(self, _messages: Any):
            handler.speak_delivered("Ran first.", time.time(), "d2")
            await asyncio.sleep(0.02)
            yield "The answer."

    monkeypatch.setattr(handler_mod, "StatelessLLMStream", QueuedLLM)
    await handler._generate_response_task()  # pyright: ignore[reportPrivateUsage]
    assert await _spoken_when_free(handler, monkeypatch) == []


@pytest.mark.asyncio
async def test_newer_replies_are_spoken_in_order_and_a_late_older_one_is_not(
    monkeypatch: pytest.MonkeyPatch,
):
    # TASK-3473 kept: deliveries that began after the caller's turn wait for
    # the bot to finish, then play in order.
    tts = FakeTTS()
    handler = _call_with_deliveries(monkeypatch, tts, ["The answer."], "newer")
    await handler._generate_response_task()  # pyright: ignore[reportPrivateUsage]
    handler.turn_in_flight = True
    now = time.time()
    handler.speak_delivered("One.", now + 1, "d3")
    handler.speak_delivered("Two.", now + 2, "d4")
    assert await _spoken_when_free(handler, monkeypatch) == ["One.", "Two."]
    handler.speak_delivered("Late, from before One.", now + 0.5, "d5")
    assert await _spoken_when_free(handler, monkeypatch) == []


@pytest.mark.asyncio
async def test_answering_a_held_question_keeps_that_turns_reply(
    monkeypatch: pytest.MonkeyPatch,
):
    # TASK-3792: a spoken pick goes to a turn already running, so its reply
    # is the next thing the caller expects to hear, not an older one.
    tts = FakeTTS()
    handler = _call_with_deliveries(monkeypatch, tts, ["never"], "picker")

    async def live_answer(*_a: Any, **_k: Any):
        return {"label": "Blue", "result": {"live": True}}

    monkeypatch.setattr(handler_mod, "answer_spoken", live_answer)
    began = time.time() - 30
    await handler._generate_response_task()  # pyright: ignore[reportPrivateUsage]
    handler.turn_in_flight = True
    handler.speak_delivered("Blue it is.", began, "d6")
    assert await _spoken_when_free(handler, monkeypatch) == ["Blue it is."]


@pytest.mark.asyncio
@pytest.mark.parametrize("audio_started", [False, True])
async def test_hanging_up_releases_only_a_reply_not_yet_speaking(
    monkeypatch: pytest.MonkeyPatch, audio_started: bool
):
    # TASK-3792: chat voice takes over what the call never started; a reply
    # already playing stays stopped. Waiting deliveries are released as well.
    ids: list[str] = []

    class LLM:
        user_message_id = f"asked-{audio_started}"

        def __init__(self, **_: Any) -> None:
            ids.append(self.user_message_id)

        async def chat_completion(self, _messages: Any):
            yield "The answer."

    handler = _call_with_deliveries(monkeypatch, FakeTTS(), [], "hangup")
    monkeypatch.setattr(handler_mod, "StatelessLLMStream", LLM)
    await handler._generate_response_task()  # pyright: ignore[reportPrivateUsage]
    handler.turn_in_flight = True
    if audio_started:
        handler.bot_audio_start_time = 1.0
    handler.speak_delivered("Waiting.", time.time(), "waiting-turn")
    await handler.cleanup()
    handler.speak_delivered("Too late.", time.time(), "late-turn")
    assert (take_release(ids[0]) is None) is audio_started
    assert take_release("waiting-turn") is not None
    assert take_release("late-turn") is not None
