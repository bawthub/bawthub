"""TASK-2265 — end-of-turn bookkeeping in BawtHubHandler."""

import asyncio
import time
from typing import Any

import httpx
import pytest

import bawthub.handler as handler_mod
import bawthub.openai_realtime_api_events as ora
from bawthub.handler import BawtHubHandler
from bawthub.heard_cut import HeardTracker
from bawthub.llm.llm_utils import USER_SILENCE_MARKER
from bawthub.reply import Reply
from bawthub.tts.call_turns import take_release
from bawthub.tts.held_turns import HeldTurn, hold
from bawthub.tts.realtime_queue import DEFAULT_LEAD_S
from tests.call_reply import start_reply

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
        request_sent = True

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
    monkeypatch.setattr(handler_mod, "StatelessLLMStream", llm_cls)

    async def start_up_tts(_reply: Reply):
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
    await handler._generate_response_task(start_reply(handler))  # pyright: ignore[reportPrivateUsage]
    assert tts.eos is True
    assert tts.sent == []


@pytest.mark.asyncio
async def test_a_replaced_connection_sends_nothing_for_a_reply_already_begun(
    monkeypatch: pytest.MonkeyPatch,
):
    """TASK-4199: the page redialled while this reply was getting ready."""
    asked: list[Any] = []

    class LLM(_fake_llm(["Sure."])):
        async def chat_completion(self, _messages: Any):
            asked.append(_messages)
            yield "Sure."

    handler = _handler(monkeypatch, LLM, FakeTTSQuest(FakeTTS()))
    handler.page_id = "replaced-page"

    async def form_check(**kwargs: Any) -> None:
        asked.append(kwargs)

    monkeypatch.setattr(handler_mod, "answer_spoken", form_check)
    reply = start_reply(handler)
    handler.stop_sending()
    await handler._generate_response_task(reply)  # pyright: ignore[reportPrivateUsage]
    assert asked == []
    assert handler_mod.voice_sessions.sent_unseen("replaced-page", None) is False


@pytest.mark.asyncio
async def test_the_page_is_told_which_message_the_words_become(
    monkeypatch: pytest.MonkeyPatch,
):
    """TASK-5047: before the request, so the page knows the message when it lands."""
    made: list[str] = []

    class LLM(_fake_llm(["Sure."])):
        def __init__(self, user_message_id: str, **_: Any) -> None:
            made.append(user_message_id)

    handler = _handler(monkeypatch, LLM, FakeTTSQuest(FakeTTS()))
    reply = await handler._begin_reply()  # pyright: ignore[reportPrivateUsage]
    states: list[ora.BawtHubConversationState] = []
    while not handler.output_queue.empty():
        event = handler.output_queue.get_nowait()
        if isinstance(event, ora.BawtHubConversationState):
            states.append(event)
    await handler._generate_response_task(reply)  # pyright: ignore[reportPrivateUsage]
    assert made and [(e.state, e.user_message_id) for e in states] == [
        ("waiting_llm", made[0])
    ]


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
    await handler._generate_response_task(start_reply(handler))  # pyright: ignore[reportPrivateUsage]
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
    await handler._generate_response_task(start_reply(handler))  # pyright: ignore[reportPrivateUsage]  # must not raise
    out = _drain(handler)
    assert any(isinstance(m, ora.BawtHubVoiceNotice) for m in out)
    assert any(isinstance(m, ora.ResponseAudioDone) for m in out)
    assert handler.turn_in_flight is False
    assert handler.phase == "listening"
    notice = next(m for m in out if isinstance(m, ora.BawtHubVoiceNotice))
    # Only a definite pre-admission 503 lets the client offer typed text back.
    assert notice.refused is isinstance(exc, httpx.HTTPStatusError)
    assert notice.unsent_text == ("hi" if notice.refused else "")


@pytest.mark.asyncio
async def test_gate_released_before_post_turn_sleep(monkeypatch: pytest.MonkeyPatch):
    handler = BawtHubHandler()
    handler.reply.over = False
    seen: list[bool] = []

    async def spy_sleep(_s: float):
        seen.append(handler.turn_in_flight)

    monkeypatch.setattr(handler_mod.asyncio, "sleep", spy_sleep)
    await handler._end_turn(handler.reply)  # pyright: ignore[reportPrivateUsage]
    assert seen == [False]


@pytest.mark.asyncio
async def test_the_turn_ends_when_the_reply_has_played_not_when_it_was_sent(
    monkeypatch: pytest.MonkeyPatch,
):
    # TASK-4083: a call's audio goes out seconds before it is heard. Until it has
    # been, the bot is speaking, so talking over its last words still cuts them.
    handler = BawtHubHandler()
    handler.playback_clock = lambda: 10.0
    reply = start_reply(handler)
    reply.audio_end = 14.5
    seen: list[tuple[float, bool]] = []

    async def spy_sleep(s: float):
        seen.append((s, handler.turn_in_flight))

    monkeypatch.setattr(handler_mod.asyncio, "sleep", spy_sleep)
    await handler._end_turn(reply)  # pyright: ignore[reportPrivateUsage]
    assert seen[0] == (pytest.approx(4.5 - DEFAULT_LEAD_S), True)
    assert seen[1] == (1, False)


@pytest.mark.asyncio
async def test_a_reply_that_lost_its_queue_leaves_the_new_turn_alone():
    handler = BawtHubHandler()
    cut = start_reply(handler)
    cut.cancelled = cut.over = True
    handler.output_queue = asyncio.Queue()  # the interruption swapped it
    start_reply(handler)
    handler.phase = "waiting_llm"
    await handler._end_turn(cut)  # pyright: ignore[reportPrivateUsage]
    assert handler.turn_in_flight is True
    assert handler.phase == "waiting_llm"
    assert handler.output_queue.empty()


@pytest.mark.asyncio
async def test_paused_skip_resets_phase_to_listening():
    handler = BawtHubHandler()
    handler.paused = True
    handler.phase = "captured"
    await handler.generate_response()  # pyright: ignore[reportPrivateUsage]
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
    await handler._generate_response_task(start_reply(handler))  # pyright: ignore[reportPrivateUsage]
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
    await handler._generate_response_task(start_reply(handler))  # pyright: ignore[reportPrivateUsage]
    assert tts.sent == []
    assert tts.eos is True
    assert _notices(handler) == [handler_mod.LOST_REPLY_NOTICE]


def _flaky_llm(fail_times: int, chunks: list[str], connecting: Any = None):
    calls = {"n": 0}

    class FlakyLLM:
        spoken_question_id: str | None = None
        request_sent = False
        on_sent: Any = None

        def __init__(self, **_: Any) -> None:
            pass

        async def chat_completion(self, _messages: Any):
            calls["n"] += 1
            if calls["n"] <= fail_times:
                raise httpx.ConnectError("refused")
            if connecting is not None:
                await connecting(calls["n"])
            self.request_sent = True
            if self.on_sent:
                self.on_sent()
            for chunk in chunks:
                yield chunk

    return FlakyLLM, calls


@pytest.mark.asyncio
async def test_connect_error_retries_once_then_answers(monkeypatch: pytest.MonkeyPatch):
    tts = FakeTTS()
    llm_cls, calls = _flaky_llm(1, ["Hello ", "there."])
    handler = _handler(monkeypatch, llm_cls, FakeTTSQuest(tts))
    await handler._generate_response_task(start_reply(handler))  # pyright: ignore[reportPrivateUsage]
    assert calls["n"] == 2
    assert "".join(tts.sent).strip() == "Hello there."


@pytest.mark.asyncio
async def test_connect_error_twice_shows_one_notice(
    monkeypatch: pytest.MonkeyPatch,
):
    tts = FakeTTS()
    llm_cls, calls = _flaky_llm(5, ["unused"])
    handler = _handler(monkeypatch, llm_cls, FakeTTSQuest(tts))
    reply = start_reply(handler)
    await handler._generate_response_task(reply)  # pyright: ignore[reportPrivateUsage]
    assert calls["n"] == 2
    assert reply.unsent_words == ""  # the notice has them; nothing else returns them
    assert tts.sent == []
    # TASK-4239: the words never left, so they go back to the page.
    [notice] = [m for m in _drain(handler) if isinstance(m, ora.BawtHubVoiceNotice)]
    assert (notice.text, notice.refused, notice.unsent_text) == (
        handler_mod.NOT_SENT_NOTICE,
        True,
        "hi",
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("refusals", [0, 1])
async def test_words_are_unsent_until_a_request_has_carried_them(
    monkeypatch: pytest.MonkeyPatch, refusals: int
):
    # TASK-4239: the page and the call both keep them through a stuck connect
    # and the wait for a retry, so a hang-up at any moment before that finds them.
    llm_cls, _ = _flaky_llm(refusals, ["Hello."], lambda _n: look())
    handler = _handler(monkeypatch, llm_cls, None)
    handler.page_id = f"connecting-page-{refusals}"
    sent_unseen = handler_mod.voice_sessions.sent_unseen
    reply = start_reply(handler)
    held: list[tuple[str, int, bool]] = []
    created: list[Any] = []

    async def look(_s: float = 0) -> None:
        created.extend(m for m in _drain(handler) if isinstance(m, ora.ResponseCreated))
        sent = sent_unseen(handler.page_id, None)
        held.append((reply.unsent_words, len(created), sent))

    monkeypatch.setattr(handler_mod.asyncio, "sleep", look)
    await handler._generate_response_task(reply)  # pyright: ignore[reportPrivateUsage]
    assert held[: refusals + 1] == [("hi", 0, False)] * (refusals + 1)
    await look()
    assert held[-1] == ("", 1, True)


@pytest.mark.asyncio
async def test_words_that_answered_no_form_are_unsent_again(
    monkeypatch: pytest.MonkeyPatch,
):
    # TASK-4239: unsent while the form check connects, gone while it is out, and
    # unsent again until the message itself has gone.
    kinds = (ora.ResponseCreated, ora.BawtHubWordsWaiting)
    seen: list[tuple[str, list[Any]]] = []

    def look() -> None:
        events = [type(m) for m in _drain(handler) if isinstance(m, kinds)]
        seen.append((reply.unsent_words, events))

    async def form_check(*, on_sent: Any, **_k: Any) -> None:
        look()
        on_sent()
        look()

    async def connecting(_attempt: int) -> None:
        look()

    llm_cls, _ = _flaky_llm(0, ["Hello."], connecting)
    handler = _handler(monkeypatch, llm_cls, None)
    monkeypatch.setattr(handler_mod, "answer_spoken", form_check)
    reply = start_reply(handler)
    await handler._generate_response_task(reply)  # pyright: ignore[reportPrivateUsage]
    look()
    assert seen == [
        ("hi", []),
        ("", [ora.ResponseCreated]),
        ("hi", [ora.BawtHubWordsWaiting]),
        ("", [ora.ResponseCreated]),
    ]


@pytest.mark.asyncio
async def test_a_redial_while_the_form_check_connects_sends_nothing(
    monkeypatch: pytest.MonkeyPatch,
):
    llm_cls, calls = _flaky_llm(0, ["Hello."])
    handler = _handler(monkeypatch, llm_cls, None)

    async def redial(**_k: Any) -> None:
        handler.stop_sending()

    monkeypatch.setattr(handler_mod, "answer_spoken", redial)
    await handler._generate_response_task(start_reply(handler))  # pyright: ignore[reportPrivateUsage]
    assert calls["n"] == 0


@pytest.mark.asyncio
async def test_a_retry_sends_nothing_once_the_page_has_redialled(
    monkeypatch: pytest.MonkeyPatch,
):
    llm_cls, calls = _flaky_llm(1, ["Hello."])
    handler = _handler(monkeypatch, llm_cls, None)
    reply = start_reply(handler)

    async def redial(_s: float) -> None:
        handler.stop_sending()

    monkeypatch.setattr(handler_mod.asyncio, "sleep", redial)
    with pytest.raises(asyncio.CancelledError):
        await handler._generate_response_task(reply)  # pyright: ignore[reportPrivateUsage]
    assert calls["n"] == 1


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
    reply = start_reply(handler, "Delivered news here, read in full please.")
    await handler._generate_response_task(reply)  # pyright: ignore[reportPrivateUsage]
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

    async def generate(scripted: str | None = None, *, retold: bool) -> bool:
        spoken.append(scripted)
        return True

    monkeypatch.setattr(handler, "generate_response", generate)

    async def no_sleep(_s: float):
        return None

    monkeypatch.setattr(handler_mod.asyncio, "sleep", no_sleep)
    handler._delivered.extend([("first", 1.0, "t1"), ("second", 2.0, "t2")])  # pyright: ignore[reportPrivateUsage]
    await handler._speak_delivered_loop()  # pyright: ignore[reportPrivateUsage]
    assert spoken == ["first", "second"]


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


async def _heard_out(handler: BawtHubHandler) -> None:
    """The caller hears the reply in flight to its end."""
    handler.reply.audio_end = handler.playback_clock()
    await handler._end_turn(handler.reply)  # pyright: ignore[reportPrivateUsage]


async def _spoken_when_free(
    handler: BawtHubHandler, monkeypatch: pytest.MonkeyPatch
) -> list[str | None]:
    spoken: list[str | None] = []

    async def generate(scripted: str | None = None, *, retold: bool) -> bool:
        spoken.append(scripted)
        return True

    monkeypatch.setattr(handler, "generate_response", generate)
    handler.reply.over = True
    task = handler._delivered_task  # pyright: ignore[reportPrivateUsage]
    assert task is not None
    await asyncio.wait_for(task, 5)
    return spoken


@pytest.mark.asyncio
@pytest.mark.parametrize("answer_heard", [False, True])
async def test_a_missed_reply_is_spoken_unless_a_newer_one_was_heard(
    monkeypatch: pytest.MonkeyPatch, answer_heard: bool
):
    # TASK-4100: the older reply was talked over, or landed while the caller
    # was talking. After the newer answer it would be out of order, so it stays
    # text; with nothing newer heard it is still owed (TASK-4091).
    tts = FakeTTS()
    handler = _call_with_deliveries(monkeypatch, tts, ["The ", "answer."], "older")
    began = time.time() - 30
    turn = asyncio.create_task(handler._generate_response_task(start_reply(handler)))  # pyright: ignore[reportPrivateUsage]
    await asyncio.sleep(0)
    handler.speak_delivered("Older reply.", began, "d1")
    await turn
    assert "".join(tts.sent).strip() == "The answer."
    if answer_heard:
        await _heard_out(handler)
        assert await _spoken_when_free(handler, monkeypatch) == []
        assert _notices(handler) == [
            "An older reply wasn't read aloud. It's in the chat."
        ]
    else:
        assert await _spoken_when_free(handler, monkeypatch) == ["Older reply."]
        assert _notices(handler) == []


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
    await handler._generate_response_task(start_reply(handler))  # pyright: ignore[reportPrivateUsage]
    await _heard_out(handler)
    handler.speak_delivered("Newer.", time.time() + 1, "d7")
    assert await _spoken_when_free(handler, monkeypatch) == ["Newer."]


@pytest.mark.asyncio
async def test_newer_replies_are_spoken_in_order(
    monkeypatch: pytest.MonkeyPatch,
):
    # TASK-3473 kept: deliveries that began after the caller's turn wait for
    # the bot to finish, then play in order.
    tts = FakeTTS()
    handler = _call_with_deliveries(monkeypatch, tts, ["The answer."], "newer")
    await handler._generate_response_task(start_reply(handler))  # pyright: ignore[reportPrivateUsage]
    await _heard_out(handler)
    now = time.time()
    handler.speak_delivered("Two.", now + 2, "d4")
    handler.speak_delivered("One.", now + 1, "d3")
    assert await _spoken_when_free(handler, monkeypatch) == ["One.", "Two."]


@pytest.mark.asyncio
async def test_a_backlog_is_cut_to_the_newest_and_says_so(
    monkeypatch: pytest.MonkeyPatch,
):
    handler = _call_with_deliveries(monkeypatch, FakeTTS(), ["Hi."], "backlog")
    await handler._generate_response_task(start_reply(handler))  # pyright: ignore[reportPrivateUsage]
    handler.reply.over = False
    began = time.time() - 60
    for i in range(5):
        handler.speak_delivered(f"Reply {i}.", began + i, f"b{i}")
    assert await _spoken_when_free(handler, monkeypatch) == [
        "Reply 2.",
        "Reply 3.",
        "Reply 4.",
    ]
    assert _notices(handler) == [
        "2 older replies weren't read aloud. They're in the chat."
    ]


@pytest.mark.asyncio
async def test_text_from_before_the_callers_words_joined_leads_into_the_answer(
    monkeypatch: pytest.MonkeyPatch,
):
    tts = FakeTTS()
    handler = _call_with_deliveries(monkeypatch, tts, [], "lead-in")

    class SteeredLLM:
        user_message_id = "second"

        def __init__(self, **_: Any) -> None:
            pass

        async def chat_completion(self, _messages: Any):
            handler.speak_delivered("It shipped. ", 1.0, "t:before", before="second")
            yield "The other too."

    monkeypatch.setattr(handler_mod, "StatelessLLMStream", SteeredLLM)
    await handler._generate_response_task(start_reply(handler))  # pyright: ignore[reportPrivateUsage]
    assert "".join(tts.sent).split() == "It shipped. The other too.".split()
    assert not handler._delivered  # pyright: ignore[reportPrivateUsage]


class _WorkingLLM:
    """An agent that works until told, then answers."""

    user_message_id = "second"
    settled = False
    request_sent = True

    def __init__(self, **_: Any) -> None:
        self.done = asyncio.Event()
        _WorkingLLM.latest = self

    latest: Any = None
    on_sent: Any = None
    on_accepted: Any = None
    admission: Any = None

    async def chat_completion(self, _messages: Any):
        self.on_sent()
        if self.admission is not None:
            await self.admission()
        self.on_accepted()
        await self.done.wait()
        yield "The answer."


@pytest.mark.asyncio
@pytest.mark.parametrize("talked_over", ["this turn", "an older reply"])
async def test_what_is_owed_is_said_while_the_answer_is_worked_on(
    monkeypatch: pytest.MonkeyPatch, talked_over: str
):
    # TASK-4807: 40 seconds of silence with the text on screen.
    class PausingTTS(FakeTTS):
        async def end_segment(self) -> bool:
            return True

    tts = PausingTTS()
    handler = _call_with_deliveries(monkeypatch, tts, [], "working")
    monkeypatch.setattr(handler_mod, "StatelessLLMStream", _WorkingLLM)
    monkeypatch.setattr(handler_mod, "LEAD_IN_WAIT_S", 0.01)
    turn = asyncio.create_task(handler._generate_response_task(start_reply(handler)))  # pyright: ignore[reportPrivateUsage]
    await _real_sleep(0.02)
    if talked_over == "this turn":
        handler.speak_delivered("It shipped. ", 1.0, "t:before", before="second")
    else:
        handler.speak_delivered("It shipped.", 1.0, "t1")
    async with asyncio.timeout(3):
        while "shipped." not in "".join(tts.sent):
            await _real_sleep(0.01)
    assert not handler.reply.answering
    _WorkingLLM.latest.done.set()
    await turn
    assert "".join(tts.sent).split() == "It shipped. The answer.".split()


@pytest.mark.asyncio
async def test_what_waited_while_they_talked_stays_text_once_they_send(
    monkeypatch: pytest.MonkeyPatch,
):
    """TASK-4930: nothing from before their message is read, all after it is."""
    tts = FakeTTS()
    handler = _call_with_deliveries(monkeypatch, tts, [], "sends")
    monkeypatch.setattr(handler_mod, "StatelessLLMStream", _WorkingLLM)
    handler.speak_delivered("Old reply.", 1.0, "t1")
    handler.speak_delivered("Old news.", 2.0, "t2", unasked=True)
    reply = start_reply(handler)
    reply.lead_in = ("Older still.", 0.5, "t0")
    turn = asyncio.create_task(handler._generate_response_task(reply))  # pyright: ignore[reportPrivateUsage]
    await _real_sleep(0.02)
    assert not handler._unasked  # pyright: ignore[reportPrivateUsage]
    handler.speak_delivered("New reply.", time.time(), "t3")
    _WorkingLLM.latest.done.set()
    await turn
    assert "".join(tts.sent).split() == "The answer.".split()
    assert await _spoken_when_free(handler, monkeypatch) == ["New reply."]


@pytest.mark.asyncio
@pytest.mark.parametrize("refused", [True, False])
async def test_only_an_accepted_message_drops_what_waited(
    monkeypatch: pytest.MonkeyPatch, refused: bool
):
    """TASK-4930: a hold can still refuse words that went out."""
    handler = _call_with_deliveries(monkeypatch, FakeTTS(), [], f"hold-{refused}")
    held = HeldTurn({"turn_id": "h1"}, 1.0)
    hold(handler.user_id or "", handler.bot_id or "", held)
    held.note({"_type": "tts_delta", "delta": "Old text.", "tts_offset": 0})

    async def admission() -> None:
        handler.speak_delivered("New reply.", 3.0, "t3")
        assert not await handler._lead_in_now(handler.reply)  # pyright: ignore[reportPrivateUsage]
        if refused:
            request = httpx.Request("POST", "http://app")
            raise httpx.HTTPStatusError(
                "held", request=request, response=httpx.Response(409, request=request)
            )
        _WorkingLLM.latest.done.set()

    monkeypatch.setattr(_WorkingLLM, "admission", staticmethod(admission))
    monkeypatch.setattr(_WorkingLLM, "user_message_id", f"m-hold-{refused}")
    monkeypatch.setattr(handler_mod, "StatelessLLMStream", _WorkingLLM)
    handler.speak_delivered("Old reply.", 1.0, "t1")
    await handler._generate_response_task(start_reply(handler))  # pyright: ignore[reportPrivateUsage]
    old = ["Old reply."] if refused else []
    assert [t for t, *_ in handler._delivered] == [*old, "New reply."]  # pyright: ignore[reportPrivateUsage]
    assert held.unspoken_text() == ("Old text." if refused else "")


@pytest.mark.asyncio
async def test_talking_over_what_leads_in_still_owes_the_answer(
    monkeypatch: pytest.MonkeyPatch,
):
    handler = _call_with_deliveries(monkeypatch, FakeTTS(), [], "leads")
    handler.agent_bot = True
    reply = start_reply(handler)
    reply.chat_ref = ("asked-with-lead", 5.0)
    reply.lead_in = ("It shipped.", 1.0, "t1")
    reply.say_lead_in()
    now = handler.playback_clock()
    reply.audio_start, reply.audio_end = now - 2, now + 1
    reply.heard = HeardTracker("", None, None)
    reply.heard.add_audio(3)
    handler._keep_unheard(reply)  # pyright: ignore[reportPrivateUsage]
    release = take_release("asked-with-lead")
    assert release is not None and release.heard_until is not None
    # What came between the two is still in order.
    handler.speak_delivered("More of it.", 2.0, "t2")
    assert await handler._next_delivered() == ("More of it.", 2.0, "t2")  # pyright: ignore[reportPrivateUsage]


@pytest.mark.asyncio
async def test_other_bots_news_waits_for_a_quiet_call(
    monkeypatch: pytest.MonkeyPatch,
):
    # TASK-4807: never between the caller's words and their answer.
    handler = _call_with_deliveries(monkeypatch, FakeTTS(), [], "news")
    spoken: list[str | None] = []

    async def generate(scripted: str | None = None, *, retold: bool) -> bool:
        spoken.append(scripted)
        return True

    monkeypatch.setattr(handler, "generate_response", generate)
    handler.chatbot.chat_history.append({"role": "assistant", "content": ""})
    await handler.chatbot.add_chat_message_delta("", "user")
    handler.reply.over = True
    handler.speak_delivered("Loopy is done.", 2.0, "news", unasked=True)
    await _real_sleep(0.05)
    assert spoken == []
    handler.speak_delivered("Your answer.", 1.0, "asked")
    await _real_sleep(0.05)
    assert spoken == ["Your answer."]
    handler._heard_up_to = 5.0  # pyright: ignore[reportPrivateUsage]  # the answer came later
    handler._last_talk -= 60  # pyright: ignore[reportPrivateUsage]
    handler._owed_at = handler.playback_clock()  # pyright: ignore[reportPrivateUsage]
    await _real_sleep(0.05)
    assert spoken == ["Your answer."]  # another turn still owes them an answer
    handler._owed_at = None  # pyright: ignore[reportPrivateUsage]
    await _real_sleep(0.05)
    assert spoken == ["Your answer.", "Loopy is done."]
    assert handler.reply.unasked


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
    await handler._generate_response_task(start_reply(handler))  # pyright: ignore[reportPrivateUsage]
    handler.reply.over = False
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
    await handler._generate_response_task(start_reply(handler))  # pyright: ignore[reportPrivateUsage]
    handler.reply.over = False
    if audio_started:
        now = handler.playback_clock()
        handler.reply.audio_start, handler.reply.audio_end = now - 2, now + 60
        assert handler.reply.heard is not None
        handler.reply.heard.add_audio(62)
    handler.speak_delivered("Waiting.", time.time(), "waiting-turn")
    await handler.cleanup()
    handler.speak_delivered("Too late.", time.time(), "late-turn")
    assert (take_release(ids[0]) is None) is audio_started
    assert take_release("waiting-turn") is not None
    assert take_release("late-turn") is not None


def _news(
    monkeypatch: pytest.MonkeyPatch, bot: str
) -> tuple[BawtHubHandler, list[str]]:
    """A quiet call, and what it says of the news it is given."""
    handler = _call_with_deliveries(monkeypatch, FakeTTS(), [], bot)
    spoken: list[str] = []

    async def generate(scripted: str | None = None, *, retold: bool) -> bool:
        spoken.append(scripted or "")
        now = handler._last_talk = handler.playback_clock()  # pyright: ignore[reportPrivateUsage]
        handler.reply = Reply(
            handler.output_queue, scripted=scripted, over=True, over_at=now
        )
        return True

    monkeypatch.setattr(handler, "generate_response", generate)
    handler.reply.over = True
    handler._last_talk -= 60  # pyright: ignore[reportPrivateUsage]
    return handler, spoken


@pytest.mark.asyncio
@pytest.mark.parametrize("caller_spoke", [False, True])
async def test_the_next_bubble_of_news_needs_no_new_quiet(
    monkeypatch: pytest.MonkeyPatch, caller_spoke: bool
):
    """TASK-4963."""
    handler, spoken = _news(monkeypatch, "bubbles")
    handler.chatbot.chat_history.append({"role": "assistant", "content": ""})
    await handler.chatbot.add_chat_message_delta("", "user")
    handler.speak_delivered("One.", 1.0, "t1", unasked=True)
    await _real_sleep(0.05)
    assert spoken == ["One."]
    if caller_spoke:
        handler._last_talk = handler.playback_clock()  # pyright: ignore[reportPrivateUsage]
    handler.speak_delivered("Other news.", 9.0, "t2", unasked=True)
    handler.speak_delivered("Two.", 1.1, "t1#1", unasked=True)
    await _real_sleep(0.05)
    assert spoken == (["One."] if caller_spoke else ["One.", "Two."])
    handler._last_talk -= 60  # pyright: ignore[reportPrivateUsage]
    await _real_sleep(0.05)
    assert spoken == ["One.", "Two.", "Other news."][: len(spoken)]
    assert "Two." in spoken


@pytest.mark.asyncio
async def test_a_reply_of_many_bubbles_counts_as_one_waiting_reply(
    monkeypatch: pytest.MonkeyPatch,
):
    handler, _spoken = _news(monkeypatch, "many")
    handler.ended = False
    waiting = handler._unasked  # pyright: ignore[reportPrivateUsage]
    waiting.extend((f"B{n}.", 5.0 + n / 1000, f"t5#{n}") for n in range(1, 6))
    waiting.extend((f"R{n}.", float(n), f"t{n}") for n in range(1, 4))
    said = []
    while item := await handler._next_delivered(waiting):  # pyright: ignore[reportPrivateUsage]
        said.append(item[0])
    assert said == ["R2.", "R3.", "B1.", "B2.", "B3.", "B4.", "B5."]
    assert _notices(handler) == ["An older reply wasn't read aloud. It's in the chat."]


@pytest.mark.asyncio
async def test_stop_talking_silences_the_other_bubbles_too(
    monkeypatch: pytest.MonkeyPatch,
):
    handler, _spoken = _news(monkeypatch, "stopped")
    waiting = handler._unasked  # pyright: ignore[reportPrivateUsage]
    waiting.extend([("Two.", 1.1, "t1#1"), ("Other.", 2.0, "t2")])
    handler.stop_turn("t1")
    handler.speak_delivered("Three.", 1.2, "t1#2", unasked=True)
    assert [item[0] for item in waiting] == ["Other."]


@pytest.mark.asyncio
@pytest.mark.parametrize("hangs_up", [False, True])
async def test_narrator_tells_bubbles_in_order_and_loses_none(
    monkeypatch: pytest.MonkeyPatch, hangs_up: bool
):
    handler, _spoken = _news(monkeypatch, "retold")
    first = asyncio.Event()

    async def line(_scope: Any, text: str, _pronoun: str) -> str:
        if text == "One.":
            await first.wait()
        return f"Told: {text}"

    monkeypatch.setattr(handler_mod, "narrators_line", line)
    monkeypatch.setattr(type(handler), "chosen_speaker", "narrator")
    monkeypatch.setattr(handler, "_speak_when_free", lambda: None)
    handler.tell_delivered("One.", 1.0, "n1", unasked=True)
    handler.tell_delivered("Two.", 1.1, "n1#1", unasked=True)
    await _real_sleep(0.02)
    waiting = handler._unasked  # pyright: ignore[reportPrivateUsage]
    assert not waiting
    if hangs_up:
        handler._release_unspoken()  # pyright: ignore[reportPrivateUsage]
        assert take_release("n1") and take_release("n1#1")
    first.set()
    await _real_sleep(0.02)
    queued = [item[0] for item in waiting]
    assert queued == ([] if hangs_up else ["Told: One.", "Told: Two."])
    assert take_release("n1") is None
