# pyright: reportPrivateUsage=false
"""TASK-4199: a call goes on in a new connection after the old one dropped."""

import asyncio
import functools
from collections.abc import AsyncIterator
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock

import pytest
from fastapi import WebSocket

import bawthub.openai_realtime_api_events as ora
from bawthub import main_websocket as ws
from bawthub import stt_final_pass
from bawthub.call_lines import ToldReply
from bawthub.exceptions import WebSocketClosedError
from bawthub.handler import BawtHubHandler, _carry_on
from bawthub.heard_cut import HeardTracker
from bawthub.reply import Reply
from bawthub.transcript_cleanup import Cleanup
from bawthub.tts.call_turns import Release, take_release
from bawthub.voice_sessions import MAX_PAGE_REPLIES, VoiceSessions, voice_sessions


@pytest.fixture(autouse=True)
def _fresh_replies(  # pyright: ignore[reportUnusedFunction]
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    for remembered in ("_replies", "_asked"):
        monkeypatch.setattr(voice_sessions, remembered, {})
    monkeypatch.setattr(voice_sessions, "_page_users", {"page": "user"})


def _config(**fields: Any) -> ora.SessionConfig:
    return ora.SessionConfig(**fields)


async def _resumed(text: str, last: str | None = None, **fields: Any) -> BawtHubHandler:
    handler = BawtHubHandler("page")
    stt = SimpleNamespace(received_words=0, pause_prediction=SimpleNamespace(value=1.0))
    handler.quest_manager.quests["stt"] = cast(
        Any, SimpleNamespace(get_nowait=lambda: stt)
    )
    await handler.update_session(
        _config(resumed=ora.ResumedCall(unsent_text=text, last_response=last), **fields)
    )
    return handler


def _events(handler: BawtHubHandler) -> list[object]:
    out = []
    while not handler.output_queue.empty():
        out.append(handler.output_queue.get_nowait())
    return out


def _ready_to_pause(handler: BawtHubHandler) -> bool:
    """Whether silence from here on would end the caller's turn."""
    stt = cast(Any, handler.stt_link.stt)
    stt.pause_prediction.value = 1.0
    stt.sent_samples = handler.input_sample_rate * 60
    return handler.determine_pause()


@pytest.mark.asyncio
async def test_unsent_words_come_back_and_the_next_pause_ends_the_turn() -> None:
    handler = await _resumed("Remind me to call.")
    assert handler.chatbot.chat_history == [
        {"role": "user", "content": "Remind me to call."}
    ]
    assert cast(Any, handler.stt_link.stt).pause_prediction.value == 0.0
    assert _ready_to_pause(handler)


@pytest.mark.asyncio
async def test_words_said_after_the_drop_join_the_ones_before_it() -> None:
    handler = await _resumed("Remind me to")
    assert await handler.add_chat_message_delta("call home.", "user") is False
    assert handler.chatbot.chat_history[-1]["content"] == "Remind me to call home."


@pytest.mark.asyncio
async def test_a_paused_call_keeps_the_words_and_sends_nothing() -> None:
    handler = await _resumed("Remind me to call.", paused=True)
    assert handler.chatbot.conversation_state() == "user_speaking"
    assert not _ready_to_pause(handler)


@pytest.mark.asyncio
async def test_nothing_unsent_leaves_the_call_waiting_for_the_caller() -> None:
    handler = await _resumed("")
    assert handler.chatbot.conversation_state() == "waiting_for_user"
    assert _answer(handler) == (None, False)


def _answer(handler: BawtHubHandler) -> tuple[str | None, bool]:
    """What the page was told about its resume."""
    [event] = _events(handler)
    assert isinstance(event, ora.BawtHubCallResumed)
    return event.last_response, event.words_sent


def _sent(*replies: str) -> None:
    for reply in replies:
        voice_sessions.reply_begun("page", reply, words_sent=True)


@pytest.mark.asyncio
async def test_words_that_went_out_as_the_call_dropped_are_not_sent_again() -> None:
    _sent("seen", "unseen")
    # Asked again, as when the first answer is lost with its connection too.
    for _ in range(2):
        handler = await _resumed("Remind me to call.", last="seen")
        assert handler.chatbot.conversation_state() == "waiting_for_user"
        assert _answer(handler) == ("unseen", True)


@pytest.mark.asyncio
@pytest.mark.parametrize("first_words", ["Remind me to call.", ""])
async def test_words_said_between_two_drops_are_sent(first_words: str) -> None:
    _sent("seen", "unseen")
    last, _ = _answer(await _resumed(first_words, last="seen"))
    handler = await _resumed("And buy milk.", last=last)
    assert _answer(handler) == ("unseen", False)
    assert handler.chatbot.chat_history[-1]["content"] == "And buy milk."


@pytest.mark.asyncio
async def test_a_new_call_is_not_judged_by_replies_missed_in_the_last_one() -> None:
    _sent("missed")
    handler = BawtHubHandler("page")
    await handler.update_session(_config(bot_id="bot"))
    _sent("this call")
    # Changing a setting mid-call forgets nothing.
    await handler.update_session(_config(paused=True))
    assert voice_sessions.sent_unseen("page", "this call") is False
    assert voice_sessions.sent_unseen("page", "from the last call") is True
    await BawtHubHandler("page").update_session(_config(bot_id="bot"))
    assert voice_sessions.sent_unseen("page", "from the last call") is False


@pytest.mark.parametrize(
    ("last", "expected"), [("a", True), ("b", False), (None, True), ("gone", True)]
)
def test_only_words_sent_after_the_last_reply_the_page_saw_count(
    last: str | None, expected: bool
) -> None:
    registry = VoiceSessions()
    for reply in ("a", "b"):
        registry.reply_begun("page", reply, words_sent=True)
    registry.reply_begun("page", "delivered by another bot", words_sent=False)
    assert registry.sent_unseen("page", last) is expected
    assert registry.sent_unseen("another page", last) is False
    assert registry.sent_unseen("", last) is False


def test_the_replies_remembered_are_bounded() -> None:
    registry = VoiceSessions()
    for page in range(200):
        for reply in range(20):
            registry.reply_begun(f"p{page}", f"r{reply}", words_sent=True)
    assert len(registry._replies) <= 64
    assert len(registry._replies["p199"]) == MAX_PAGE_REPLIES


@pytest.mark.asyncio
async def test_a_reread_covers_only_the_words_said_after_the_drop(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    handler = await _resumed("Remind me to")
    await handler.add_chat_message_delta("call Cade", "user")
    handler.turn_word_secs = [1.0, 1.4]
    handler.turn_live_words = ["call", "Cade"]
    monkeypatch.setattr(stt_final_pass, "configured", lambda: True)
    monkeypatch.setattr(stt_final_pass, "reread", AsyncMock(return_value="call Caid"))
    monkeypatch.setattr(
        handler.review, "_current_ahead", lambda: SimpleNamespace(words=[])
    )
    last = handler.chatbot.chat_history[-1]
    text = await handler.review._final_speech_pass(last, last["content"])
    assert text == last["content"] == "Remind me to call Caid"


@pytest.mark.asyncio
async def test_the_cleanup_never_drops_words_the_caller_already_saw(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    handler = await _resumed("Hm yes")
    monkeypatch.setattr(
        "bawthub.utterance_review.clean_transcript",
        AsyncMock(return_value=Cleanup("Hm yes", drop=True)),
    )
    handler.phase = "captured"
    handler.review.seconds = 5
    await handler.review.submit_or_review()
    assert handler.phase == "review"
    assert handler.review.pending_learn is None  # no audio of them here
    handler.review.close()


@pytest.mark.asyncio
async def test_start_over_forgets_the_words_from_before_the_drop() -> None:
    handler = await _resumed("Remind me to call.")
    await handler.discard_user_turn()
    assert handler.turn_carried_text == ""
    assert handler.chatbot.conversation_state() == "waiting_for_user"


@pytest.mark.asyncio
async def test_a_redial_ends_only_its_own_pages_earlier_connection() -> None:
    registry = VoiceSessions()
    task = asyncio.create_task(asyncio.sleep(0))
    old, other = BawtHubHandler("page"), BawtHubHandler("other")
    for handler in (old, other):
        connection = registry.connect(task, page_id=handler.page_id)
        registry.admit(connection, "bot", "user")
        registry.set_speaker(connection, handler.speak_delivered, handler.stop_sending)
    assert registry.replace_page_calls("") is False
    assert registry.replace_page_calls("new page") is False
    assert registry.replace_page_calls("page") is True
    # A countdown that ends now sends nothing.
    assert (old.ended, other.ended) == (True, False)
    assert await old.generate_response() is False


@pytest.mark.asyncio
async def test_a_replaced_connection_stops_without_a_close_handshake(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    never = asyncio.Event()

    async def wait(*_args: Any, **_kwargs: Any) -> None:
        await never.wait()

    monkeypatch.setattr(ws, "receive_loop", wait)
    monkeypatch.setattr(ws, "emit_loop", wait)
    monkeypatch.setattr(
        ws, "get_health", AsyncMock(return_value=SimpleNamespace(realtime_ready=True))
    )
    task = asyncio.current_task()
    assert task is not None
    connection = voice_sessions.connect(task, page_id="page")
    socket = SimpleNamespace(query_params={}, close=AsyncMock())
    handler = SimpleNamespace(quest_manager=SimpleNamespace(wait=wait))
    try:
        route = asyncio.create_task(
            ws._run_route(cast(WebSocket, socket), cast(Any, handler), connection)
        )
        await asyncio.sleep(0)
        assert voice_sessions.replace_page_calls("page")
        with pytest.raises(ExceptionGroup) as caught:
            await asyncio.wait_for(route, 1)
        assert caught.group_contains(WebSocketClosedError)
        socket.close.assert_not_awaited()
    finally:
        voice_sessions.disconnect(connection)


WORDS = "One two three. Four five."


async def _dropped(text: str = WORDS, **fields: Any) -> tuple[BawtHubHandler, Reply]:
    """A call whose line died while it spoke ``text``."""
    old = BawtHubHandler("page")
    reply = Reply(old.output_queue, chat_ref=("msg", 5.0), answering=True, **fields)
    heard = reply.heard = HeardTracker("", "bot", "user")

    async def written() -> AsyncIterator[str]:
        yield text

    async for _ in heard.capture(written()):
        pass
    for i, word in enumerate(text.split(), 1):
        heard.add_word(word)
        heard.add_timing(word, float(i))
        heard.add_audio(1.0)
    old.reply = reply
    voice_sessions.reply_begun(
        "page",
        "cut",
        words_sent=True,
        carry_on=functools.partial(_carry_on, reply),
    )
    return old, reply


async def _redial(
    words: int | None, text: str = "", last: str | None = "cut"
) -> BawtHubHandler:
    handler = BawtHubHandler("page")
    resumed = ora.ResumedCall(unsent_text=text, last_response=last, heard_words=words)
    await handler.update_session(_config(user_id="user", resumed=resumed))
    await handler.sync_front()
    return handler


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("words", "last", "heard"),
    [(4, "cut", "One two three. Four"), (0, "cut", ""), (0, "before it", "")],
)
async def test_the_rest_of_a_cut_reply_is_left_to_the_next_connection(
    words: int, last: str, heard: str
) -> None:
    await _dropped()
    await _redial(words, last=last)
    assert take_release("msg") == Release(5.0, None, heard)
    # A second redial that still names it leaves it where it is.
    await _redial(words, last=last)
    assert take_release("msg") is None


@pytest.mark.asyncio
async def test_a_call_moved_to_another_page_goes_on_there() -> None:
    old, _ = await _dropped()
    task = asyncio.create_task(asyncio.sleep(0))
    connection = voice_sessions.connect(task, page_id="page")
    voice_sessions.admit(connection, "bot", "user")
    voice_sessions.set_speaker(connection, old.speak_delivered, old.stop_sending)
    voice_sessions.asked_by("page").append("asked for Dora")
    try:
        handler = BawtHubHandler("web page")
        resumed = ora.ResumedCall(from_page="page", last_response="cut", heard_words=4)
        await handler.update_session(_config(user_id="user", resumed=resumed))
        await handler.sync_front()
    finally:
        voice_sessions.disconnect(connection)
    assert old.ended
    assert take_release("msg") == Release(5.0, None, "One two three. Four")
    assert handler.switch.asked_in(["asked for Dora"])
    assert voice_sessions.newest_reply("web page") == "cut"
    assert voice_sessions.newest_reply("page") is None


@pytest.mark.asyncio
@pytest.mark.parametrize("caller", ["someone else", None])
async def test_only_the_callers_own_call_moves(caller: str | None) -> None:
    old, _ = await _dropped()
    task = asyncio.create_task(asyncio.sleep(0))
    connection = voice_sessions.connect(task, page_id="page")
    voice_sessions.admit(connection, "bot", "user")
    voice_sessions.set_speaker(connection, old.speak_delivered, old.stop_sending)
    voice_sessions.asked_by("page").append("asked for Dora")
    try:
        handler = BawtHubHandler("web page")
        resumed = ora.ResumedCall(from_page="page", last_response="cut", heard_words=4)
        await handler.update_session(_config(user_id=caller, resumed=resumed))
        await handler.sync_front()
    finally:
        voice_sessions.disconnect(connection)
    assert not old.ended
    assert take_release("msg") is None
    assert _answer(handler) == (None, False)
    assert not handler.switch.asked_in(["asked for Dora"])
    assert voice_sessions.newest_reply("page") == "cut"
    assert list(voice_sessions.asked_by("page")) == ["asked for Dora"]


@pytest.mark.asyncio
@pytest.mark.parametrize("caller", ["user", "someone else"])
async def test_a_page_remembers_a_call_only_for_its_own_caller(caller: str) -> None:
    await _dropped()
    asked = voice_sessions.asked_by("page")
    asked.append("asked for Dora")
    task = asyncio.create_task(asyncio.sleep(0))
    connection = voice_sessions.connect(task, page_id="page")
    try:
        voice_sessions.admit(connection, "bot", caller)
    finally:
        voice_sessions.disconnect(connection)
    theirs = caller == "user"
    assert voice_sessions.newest_reply("page") == ("cut" if theirs else None)
    assert list(voice_sessions.asked_by("page")) == (
        ["asked for Dora"] if theirs else []
    )
    # What is left of it can't be moved on from there either.
    voice_sessions.move_page_call("page", "web page", "user")
    assert voice_sessions.newest_reply("web page") == ("cut" if theirs else None)


@pytest.mark.asyncio
@pytest.mark.parametrize("caller", ["user", "someone else"])
async def test_a_redial_ends_only_its_own_callers_call(
    monkeypatch: pytest.MonkeyPatch, caller: str
) -> None:
    old, _ = await _dropped()
    task = asyncio.create_task(asyncio.sleep(0))
    connection = voice_sessions.connect(task, page_id="page")
    voice_sessions.admit(connection, "bot", "user")
    voice_sessions.set_speaker(connection, old.speak_delivered, old.stop_sending)
    # Every place is taken: a redial waits for its own, anyone else is turned away.
    monkeypatch.setattr(ws, "SEMAPHORE", asyncio.Semaphore(0))
    refused = AsyncMock()
    monkeypatch.setattr(ws, "_report_websocket_exception", refused)
    socket = SimpleNamespace(
        query_params={"page": "page"},
        headers={ws.VOICE_USER_HEADER: caller},
        accept=AsyncMock(),
    )
    route = asyncio.create_task(ws.websocket_route(cast(WebSocket, socket)))
    try:
        await asyncio.wait([route], timeout=0.05)
        theirs = caller == "user"
        assert old.ended is theirs
        assert refused.await_count == (0 if theirs else 1)
        assert voice_sessions.newest_reply("page") == "cut"
        assert voice_sessions._page_users["page"] == "user"
    finally:
        route.cancel()
        voice_sessions.disconnect(connection)


@pytest.mark.asyncio
async def test_words_that_went_out_before_the_move_are_not_sent_again() -> None:
    # The call screen's line is already gone; its page is still the caller's.
    _sent("seen", "unseen")
    handler = BawtHubHandler("web page")
    resumed = ora.ResumedCall(
        from_page="page", unsent_text="Remind me to call.", last_response="seen"
    )
    await handler.update_session(_config(user_id="user", resumed=resumed))
    assert _answer(handler) == ("unseen", True)
    assert handler.chatbot.conversation_state() == "waiting_for_user"


@pytest.mark.asyncio
@pytest.mark.parametrize("why", ["all heard", "words waiting", "asked more", "old app"])
async def test_a_reply_is_not_carried_on(why: str) -> None:
    await _dropped()
    if why == "asked more":
        voice_sessions.reply_begun("page", "newer", words_sent=True)
    await _redial(
        {"all heard": 5, "old app": None}.get(why, 2),
        text="And then?" if why == "words waiting" else "",
    )
    assert take_release("msg") is None


@pytest.mark.asyncio
async def test_a_reply_the_caller_stopped_stays_stopped() -> None:
    old, _ = await _dropped()
    old.chatbot.chat_history = [{"role": "assistant", "content": "One"}]
    await old.interrupt_bot(keep_unheard=False)
    await _redial(2)
    assert take_release("msg") is None


@pytest.mark.asyncio
async def test_news_ahead_of_an_answer_is_finished_first() -> None:
    news = "Mail came. Two letters."
    await _dropped(f"{news}\n\nIt is noon.", leads=[(news, 4.0, "mail")])
    handler = await _redial(3)
    assert [d[:2] for d in handler._delivered] == [(" letters.", 4.0)]
    assert take_release("msg") == Release(5.0, None, "")
    assert handler._delivered_task is not None
    handler._delivered_task.cancel()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("words", "rest"),
    [(3, [(" letters.", 4.0), ("It is noon.", 5.0)]), (5, [("is noon.", 5.0)])],
)
async def test_news_and_a_short_version_each_go_on_as_themselves(
    words: int, rest: list[tuple[str, float]]
) -> None:
    news = "Mail came. Two letters."
    told = ToldReply(tells="msg", scope={})
    await _dropped(f"{news}\n\nIt is noon.", leads=[(news, 4.0, "mail")], told=told)
    handler = await _redial(words)
    said = [(text.strip(), at) for text, at, _ in handler._delivered]
    assert said == [(text.strip(), at) for text, at in rest]
    assert take_release("msg") is None  # the call says all of it
    assert handler._delivered_task is not None
    handler._delivered_task.cancel()
