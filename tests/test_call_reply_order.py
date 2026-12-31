"""TASK-3792: a reply a call never started speaking is spoken once elsewhere."""

import asyncio
import itertools
import re
import time
from collections.abc import Iterator
from typing import Any

import pytest

from bawthub.tts import chat_tts_driver as driver
from bawthub.tts import chat_turn, speaker_choice
from bawthub.tts.call_turns import (
    mark_call_turn,
    note_chat_moved_on,
    release_from_call,
)
from bawthub.tts.held_turns import Position, cut_held, position_at, skip_heard
from bawthub.voice_sessions import voice_sessions
from tests import test_chat_tts_pending_turns as event_stream
from tests.test_chat_tts_recovery import (
    Session,
    context,
    handle_event,
    wait_for_turn_end,
)

BOT = "helper-bot"
_ids = itertools.count()


def now() -> Position:
    return position_at(time.time())


@pytest.fixture(autouse=True)
def no_opening_hold(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(chat_turn, "OPENING_HOLD_CHARS", 0)


class Chat:
    """One user's chat: open pages, and calls that come and go."""

    def __init__(self, pages: int = 1) -> None:
        n = next(_ids)
        self.user, self.msg, self.turn = f"caller-{n}", f"msg-{n}", f"turn-{n}"
        self.began = time.time()
        # Each page may open another speech stream for a later bubble.
        self.sessions = [[Session(), Session()] for _ in range(pages)]
        self.pages: list[Any] = [context(list(s)) for s in self.sessions]
        self.removers = []
        for page in self.pages:
            listener = speaker_choice.Listener(page.websocket, "page", attached=True)
            self.removers.append(speaker_choice.add_listener(self.user, BOT, listener))
        self.call: str | None = None
        self.in_call: list[tuple[str, str]] = []
        self.unasked: list[tuple[str, str]] = []

    def dial(self) -> None:
        task = asyncio.current_task()
        assert task is not None
        self.call = voice_sessions.connect(task)
        voice_sessions.set_speaker(
            self.call,
            lambda text, _at, turn, before="", unasked=False: (
                self.unasked if unasked else self.in_call
            ).append((text, f"before {before}" if before else turn)),
        )
        voice_sessions.admit(self.call, BOT, self.user)

    async def hang_up(self, *unspoken: str) -> None:
        for ref in unspoken:
            release_from_call(ref, time.time())
        assert self.call is not None
        voice_sessions.disconnect(self.call)
        self.call = None
        await self.changed()

    async def changed(self) -> None:
        await self.send({"_type": "_call_changed"})

    async def send(self, *events: dict[str, Any]) -> None:
        for event in events:
            for page in self.pages:
                await handle_event(event, page, bot_id=BOT, user_id=self.user)

    def start(self, **extra: Any) -> dict[str, Any]:
        return {
            "_type": "turn_start",
            "turn_id": self.turn,
            "ts": self.began,
            "tts_scrubbed": True,
            "trigger_message_id": self.msg,
            **extra,
        }

    def text(self, delta: str, offset: int) -> dict[str, Any]:
        return {
            "_type": "tts_delta",
            "turn_id": self.turn,
            "delta": delta,
            "tts_offset": offset,
        }

    def complete(self, text: str, status: str = "ok") -> dict[str, Any]:
        return {
            "_type": "turn_complete",
            "turn_id": self.turn,
            "status": status,
            "tts_text": text,
        }

    @property
    def spoken(self) -> list[str]:
        """What chat voice said, per page that spoke."""
        said = ("".join(t for s in page for t in s.sent) for page in self.sessions)
        return [text for text in said if text]


@pytest.fixture
def chat() -> Iterator[Chat]:
    made = Chat(pages=2)
    mark_call_turn(made.msg)
    yield made
    if made.call:
        voice_sessions.disconnect(made.call)
    for remove in made.removers:
        remove()


@pytest.mark.asyncio
@pytest.mark.parametrize("hangs_up_at", [0, 1, 2, 3, 4])
async def test_unspoken_reply_is_read_once_in_chat_after_hanging_up(
    chat: Chat, hangs_up_at: int
) -> None:
    # Before the turn starts, before its text, amid it, and once complete.
    events = [
        chat.start(),
        chat.text("Sparky is ", 0),
        chat.text("building it.", 10),
        chat.complete("Sparky is building it."),
    ]
    chat.dial()
    await chat.send(*events[:hangs_up_at])
    assert chat.spoken == []
    await chat.hang_up(chat.msg)
    await chat.send(*events[hangs_up_at:])
    assert chat.spoken == ["Sparky is building it."]
    for page in chat.pages:
        await wait_for_turn_end(page)
    # A later call doesn't bring it back.
    chat.dial()
    await chat.changed()
    assert chat.in_call == []
    await chat.hang_up()
    assert chat.spoken == ["Sparky is building it."]


@pytest.mark.asyncio
async def test_reply_already_playing_stays_stopped(chat: Chat) -> None:
    chat.dial()
    await chat.send(chat.start(), chat.text("Half of ", 0))
    await chat.hang_up()  # the call had started speaking it: nothing released
    await chat.send(chat.text("this.", 8), chat.complete("Half of this."))
    assert chat.spoken == []


@pytest.mark.asyncio
async def test_the_rest_of_a_working_reply_is_read_in_chat_after_hanging_up(
    chat: Chat,
) -> None:
    chat.dial()
    await chat.send(chat.start(), chat.text("Checking. ", 0))
    await asyncio.sleep(0.01)
    release_from_call(chat.msg, time.time(), time.time())
    await chat.hang_up()
    await asyncio.sleep(0.01)
    await chat.send(chat.text("All good.", 10), chat.complete("Checking. All good."))
    assert chat.spoken == ["All good."]


@pytest.mark.asyncio
@pytest.mark.parametrize("started_before_hangup", [False, True])
async def test_calling_again_before_the_reply_moves_it_to_that_call(
    chat: Chat, started_before_hangup: bool
) -> None:
    chat.dial()
    if started_before_hangup:
        await chat.send(chat.start())
    await chat.hang_up(chat.msg)
    if not started_before_hangup:
        await chat.send(chat.start())
    chat.dial()
    await chat.changed()
    await chat.send(chat.text("Here it is.", 0), chat.complete("Here it is."))
    assert chat.in_call == [("Here it is.", chat.turn)]
    # That call ends before saying it either: chat reads it, once.
    await chat.hang_up(chat.turn)
    assert chat.spoken == ["Here it is."]
    assert len(chat.in_call) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("finished_before_call", [False, True])
async def test_calling_again_and_asking_more(
    chat: Chat, finished_before_call: bool
) -> None:
    # TASK-4091: a reply finishing during the call is still heard in it. One
    # finished before the call opened, with the chat moved on, stays text.
    chat.dial()
    await chat.send(chat.start())
    if finished_before_call:
        await chat.send(chat.complete("Old news."))
        await asyncio.sleep(0.01)
    assert chat.call is not None
    release_from_call(chat.msg, time.time())
    voice_sessions.disconnect(chat.call)
    note_chat_moved_on(chat.user, BOT, time.time() + 1)
    chat.dial()
    await chat.changed()
    if not finished_before_call:
        await chat.send(chat.complete("Late news."))
    assert chat.in_call == ([] if finished_before_call else [("Late news.", chat.turn)])
    await chat.hang_up()
    assert chat.spoken == []


def steer(chat: Chat, message: str) -> dict[str, Any]:
    return {
        "_type": "steer_lifecycle",
        "turn_id": chat.turn,
        "state": "started",
        "message_id": message,
    }


@pytest.mark.asyncio
@pytest.mark.parametrize("talked_over_at", [0, 1, 2, 3])
async def test_answer_talked_over_before_a_word_comes_back_to_the_call_once(
    chat: Chat, talked_over_at: int
) -> None:
    # TASK-4091: the caller spoke again while the agent was still working, and
    # their newer question was answered first.
    events = [
        chat.start(),
        chat.text("It is done.", 0),
        chat.complete("It is done."),
    ]
    chat.dial()
    await chat.send(*events[:talked_over_at])
    assert chat.in_call == []
    release_from_call(chat.msg, time.time())
    note_chat_moved_on(chat.user, BOT, time.time() + 1)
    await chat.changed()
    await chat.send(*events[talked_over_at:])
    await chat.changed()
    assert chat.in_call == [("It is done.", chat.turn)]


@pytest.mark.asyncio
async def test_only_the_unheard_rest_of_a_working_reply_comes_back(chat: Chat) -> None:
    chat.dial()
    await chat.send(chat.start(), chat.text("Checking. ", 0))
    await asyncio.sleep(0.01)
    release_from_call(chat.msg, time.time(), time.time())
    await chat.changed()
    await asyncio.sleep(0.01)
    await chat.send(chat.text("All good.", 10), chat.complete("Checking. All good."))
    assert chat.in_call == [("All good.", chat.turn)]


@pytest.mark.asyncio
async def test_unheard_text_leads_into_the_answer_of_the_words_that_joined(
    chat: Chat,
) -> None:
    # The caller's next words join the turn still working on the first ones.
    chat.dial()
    await chat.send(chat.start())
    release_from_call(chat.msg, time.time())
    mark_call_turn("second")
    await chat.send(
        chat.text("Yes, it shipped. ", 0),
        steer(chat, "second"),
        chat.text("And the other too.", 17),
        chat.complete("Yes, it shipped. And the other too."),
    )
    # The call streams what follows itself.
    assert chat.in_call == [("Yes, it shipped. ", "before second")]
    # Talked over again: only the rest is still owed.
    release_from_call("second", time.time())
    await chat.changed()
    assert chat.in_call[1:] == [("And the other too.", chat.turn)]


@pytest.mark.asyncio
@pytest.mark.parametrize("sends", [True, False])
async def test_a_reply_that_finished_while_they_talked_stays_text_once_they_send(
    chat: Chat, sends: bool
) -> None:
    """TASK-4930: it was read out after their message went, before its answer."""
    chat.dial()
    await chat.send(chat.start())
    release_from_call(chat.msg, time.time())  # they started talking
    await chat.send(chat.text("It is done.", 0))
    if sends:
        cut_held(chat.user, BOT, "next", now())
        cut_held(chat.user, BOT, "next", now())  # each open page reports it
    await chat.send(chat.complete("It is done."))
    await chat.changed()
    assert chat.in_call == ([] if sends else [("It is done.", chat.turn)])


@pytest.mark.asyncio
@pytest.mark.parametrize("held_first", [True, False])
async def test_text_is_old_or_new_by_when_it_was_written_not_when_it_arrives(
    chat: Chat, held_first: bool
) -> None:
    """TASK-4930: the call's send and the bot's text reach us on separate ways."""
    chat.dial()
    if held_first:
        await chat.send(chat.start())
        release_from_call(chat.msg, time.time())
    sent = time.time() * 1000

    def at(ms: int, event: dict[str, Any]) -> dict[str, Any]:
        return {**event, "cursor": ["stream", f"{sent + ms:.0f}-0"]}

    if held_first:
        await chat.send(at(5, chat.text("Newer.", 7)))  # here before the cut
    cut_held(chat.user, BOT, f"sent-{chat.turn}", (sent, 0))
    if not held_first:
        await chat.send(at(-9, chat.start()))
        release_from_call(chat.msg, time.time())
    await chat.send(at(-5, chat.text("Older. ", 0)))  # here after it
    if not held_first:
        await chat.send(at(5, chat.text("Newer.", 7)))
    await chat.send(at(9, chat.complete("Older. Newer.")))
    assert chat.in_call == [("Newer.", chat.turn)]


@pytest.mark.asyncio
async def test_a_held_reply_still_being_written_goes_on_after_their_message(
    chat: Chat,
) -> None:
    chat.dial()
    await chat.send(chat.start())
    release_from_call(chat.msg, time.time())
    await chat.send(chat.text("Checking. ", 0))
    cut_held(chat.user, BOT, "typed", now())
    await chat.send(chat.text("All good.", 10))
    cut_held(chat.user, BOT, "typed", now())  # a late report of the same message
    await chat.send(chat.complete("Checking. All good."))
    assert chat.in_call == [("All good.", chat.turn)]


@pytest.mark.asyncio
async def test_words_talked_over_before_they_joined_are_still_answered(
    chat: Chat,
) -> None:
    chat.dial()
    await chat.send(chat.start(), chat.text("Heard part. ", 0))
    release_from_call("second", time.time())  # the first answer was cut mid-word
    await chat.send(
        steer(chat, "second"),
        chat.text("The answer.", 12),
        chat.complete("Heard part. The answer."),
    )
    assert chat.in_call == [("The answer.", chat.turn)]


@pytest.mark.asyncio
async def test_news_the_callers_words_joined_waits_for_a_quiet_call(
    chat: Chat,
) -> None:
    chat.dial()
    await chat.send(
        chat.start(trigger_message_id="from-a-bot"),
        chat.text("Loopy is done. ", 0),
        steer(chat, chat.msg),
    )
    # TASK-4807: their answer comes first.
    assert chat.in_call == []
    assert chat.unasked == [("Loopy is done. ", f"{chat.turn}#before:{chat.msg}")]


@pytest.mark.asyncio
async def test_delivery_unfinished_when_the_call_ends_is_read_in_chat(
    chat: Chat,
) -> None:
    chat.dial()
    delivery = chat.start(trigger_message_id="from-a-bot")
    await chat.send(delivery, chat.text("News ", 0))
    await chat.hang_up()
    await chat.send(chat.text("from Dash.", 5), chat.complete("News from Dash."))
    assert chat.spoken == ["News from Dash."]


@pytest.mark.asyncio
async def test_steered_turn_is_picked_up_from_the_callers_words(chat: Chat) -> None:
    chat.dial()
    await chat.send(
        chat.start(trigger_message_id="from-a-bot"),
        chat.text("Before. ", 0),
        {
            "_type": "steer_lifecycle",
            "turn_id": chat.turn,
            "state": "started",
            "message_id": chat.msg,
        },
    )
    await chat.hang_up(chat.msg)
    await chat.send(chat.text("After.", 8), chat.complete("Before. After."))
    assert chat.spoken == ["After."]


@pytest.mark.asyncio
async def test_cancelled_reply_is_not_spoken(chat: Chat) -> None:
    chat.dial()
    await chat.send(chat.start())
    await chat.hang_up(chat.msg)
    await chat.send(chat.complete("Never mind.", status="cancelled"))
    await chat.changed()
    assert chat.spoken == []


def test_pages_hear_about_a_call_ending() -> None:
    heard: list[int] = []
    stop = voice_sessions.on_call_end("end-listener", lambda: heard.append(1))

    async def one_call(user: str) -> None:
        task = asyncio.current_task()
        assert task is not None
        call = voice_sessions.connect(task)
        voice_sessions.admit(call, BOT, user)
        voice_sessions.disconnect(call)
        voice_sessions.disconnect(call)

    asyncio.run(one_call("someone-else"))
    asyncio.run(one_call("end-listener"))
    assert heard == [1]
    stop()
    asyncio.run(one_call("end-listener"))
    assert heard == [1]


@pytest.mark.asyncio
@pytest.mark.parametrize("finishes", ["before the drop", "in the gap", "after"])
async def test_a_reply_cut_by_a_dropped_line_goes_on_after_the_words_heard(
    chat: Chat, finishes: str
) -> None:
    # TASK-4301. The voice was given raw markdown; the turn has clean speech.
    said = "First, **see** [the guide](http://x.y) and"
    whole = "First, see the guide and wait. Then call me."
    began = time.time()
    done = [chat.text(whole[30:], 30), chat.complete(whole)]
    chat.dial()
    await chat.send(chat.start(), chat.text(whole[:30], 0))
    if finishes == "before the drop":
        await chat.send(*done)
    await chat.hang_up()
    if finishes == "in the gap":
        await chat.send(*done)
    assert chat.spoken == []
    chat.dial()
    release_from_call(chat.msg, began + 1, heard_text=said)
    await chat.changed()
    if finishes == "after":
        assert chat.in_call == []
        await chat.send(*done)
    assert chat.in_call == [(" wait. Then call me.", chat.turn)]
    # The line drops again, two words further on.
    await chat.hang_up()
    chat.dial()
    release_from_call(chat.turn, began + 1, heard_text=" wait. Then")
    await chat.changed()
    assert chat.in_call[1:] == [(" call me.", f"{chat.turn}#1")]


@pytest.mark.asyncio
@pytest.mark.parametrize("call_is_back", [True, False])
async def test_a_page_that_reconnects_after_the_call_passes_the_rest_on(
    chat: Chat, monkeypatch: pytest.MonkeyPatch, call_is_back: bool
) -> None:
    # TASK-4301. No network at all: the call can be back before its page is.
    chat.dial()
    await chat.send(chat.start(), chat.text("One two.", 0), chat.complete("One two."))
    if call_is_back:
        await chat.hang_up()
        chat.dial()
    release_from_call(chat.msg, time.time(), heard_text="One")
    if not call_is_back:
        assert chat.call is not None
        voice_sessions.disconnect(chat.call)
        chat.call = None
    client = vars(event_stream)["_Client"]
    monkeypatch.setattr(client, "lines", ["event: hello", "data: {}", ""])
    monkeypatch.setattr(driver, "client", client)
    page = context([Session()])
    page.bot_id, page.user_id = BOT, chat.user
    await vars(driver)["_sse_loop"](page, voice="melina", chat_gain=1.0)
    assert chat.in_call == ([(" two.", chat.turn)] if call_is_back else [])
    assert page.speaking is None


@pytest.mark.asyncio
async def test_what_the_caller_heard_replaces_the_calls_own_guess(chat: Chat) -> None:
    # The dead connection thought all of it was played and let go of the rest.
    chat.dial()
    await chat.send(chat.start(), chat.text("One two three.", 0))
    release_from_call(chat.msg, time.time(), heard_until=time.time() + 1)
    await chat.hang_up()
    chat.dial()
    release_from_call(chat.msg, time.time(), heard_text="One")
    await chat.changed()
    await chat.send(chat.complete("One two three. Four."))
    assert chat.in_call == [(" two three. Four.", chat.turn)]


@pytest.mark.parametrize(
    ("text", "heard", "rest"),
    [
        ("One. Two.", "", "One. Two."),
        ("One. Two.", "One. Two.", ""),
        ("Eggs, milk.", "1. Eggs,", " milk."),
        ("It's on, now.", "It's on,", " now."),
        ("the cat and the dog", "the cat and", " the dog"),
    ],
)
def test_the_rest_starts_after_the_last_word_heard(
    text: str, heard: str, rest: str
) -> None:
    at, left = skip_heard(text, re.findall(r"\w+", heard.lower()))
    assert (text[at:], left) == (rest, [])


def test_heard_words_not_written_yet_are_kept() -> None:
    assert skip_heard("One two.", ["one", "two", "three"]) == (8, ["three"])


_tool_at = itertools.count(1)


def tool(chat: Chat) -> dict[str, Any]:
    return {
        "_type": "tool_event",
        "event": "tool_start",
        "turn_id": chat.turn,
        "call_id": f"tool-{next(_tool_at)}",
    }


def streamed(*events: dict[str, Any]) -> list[dict[str, Any]]:
    """``events`` with their places in the stream, as llm-bawt sends them."""
    began = time.time() * 1000
    return [
        {**event, "cursor": ["stream", f"{began + n:.0f}-0"]}
        for n, event in enumerate(events)
    ]


@pytest.mark.asyncio
async def test_a_call_gets_each_bubble_as_soon_as_it_is_finished(chat: Chat) -> None:
    """TASK-4963: not all of them once the bot is done with its tools."""
    chat.dial()
    await chat.send(
        chat.start(trigger_message_id="from-a-bot"), chat.text("Fixing it. ", 0)
    )
    assert chat.unasked == []  # it may still be writing this one
    await chat.send(tool(chat), tool(chat))
    assert chat.unasked == [("Fixing it. ", chat.turn)]
    await chat.send(chat.text("Testing. ", 11), tool(chat))
    await chat.send(chat.text("Done.", 20), chat.complete("Fixing it. Testing. Done."))
    assert chat.unasked == [
        ("Fixing it. ", chat.turn),
        ("Testing. ", f"{chat.turn}#1"),
        ("Done.", f"{chat.turn}#2"),
    ]
    await chat.hang_up()
    assert chat.spoken == []


@pytest.mark.asyncio
async def test_a_page_that_lags_behind_neither_repeats_nor_splits_a_bubble(
    chat: Chat,
) -> None:
    chat.dial()
    events = streamed(
        chat.start(trigger_message_id="from-a-bot"),
        chat.text("One. ", 0),
        tool(chat),
        chat.text("Two, ", 5),
        chat.text("still two. ", 10),
        tool(chat),
        chat.complete("One. Two, still two. "),
    )
    ahead, behind = chat.pages

    async def read(page: Any, *some: dict[str, Any]) -> None:
        for event in some:
            await handle_event(dict(event), page, bot_id=BOT, user_id=chat.user)

    await read(ahead, *events[:4])
    await read(behind, *events[:3])
    assert chat.unasked == [("One. ", chat.turn)]
    await read(ahead, *events[4:])
    await read(behind, *events[3:])
    assert [text for text, _ in chat.unasked] == ["One. ", "Two, still two. "]


@pytest.mark.asyncio
@pytest.mark.parametrize("unheard", [0, 1, 2])
async def test_bubbles_an_ended_call_never_said_are_read_in_chat_once(
    chat: Chat, unheard: int
) -> None:
    chat.dial()
    await chat.send(
        chat.start(trigger_message_id="from-a-bot"),
        chat.text("One. ", 0),
        tool(chat),
        chat.text("Two. ", 5),
        tool(chat),
    )
    refs = [ref for _, ref in chat.unasked]
    await chat.hang_up(*refs[2 - unheard :])
    await chat.send(chat.text("Three.", 10), chat.complete("One. Two. Three."))
    assert chat.spoken == [["Three.", "Two. Three.", "One. Two. Three."][unheard]]


@pytest.mark.asyncio
async def test_bubbles_a_dropped_call_never_said_go_to_the_next_call(
    chat: Chat,
) -> None:
    chat.dial()
    await chat.send(
        chat.start(trigger_message_id="from-a-bot"),
        chat.text("One. ", 0),
        tool(chat),
        chat.text("Two. ", 5),
        tool(chat),
        chat.complete("One. Two. "),
    )
    first, second = (ref for _, ref in chat.unasked)
    assert chat.call is not None
    voice_sessions.disconnect(chat.call)
    chat.unasked.clear()
    chat.dial()
    release_from_call(first, chat.began, heard_text="One.")
    release_from_call(second, chat.began)
    await chat.changed()
    assert [text for text, _ in chat.unasked] == [" Two. "]
    await chat.changed()
    assert len(chat.unasked) == 1


@pytest.mark.asyncio
async def test_a_bubble_unfinished_when_they_send_stays_text(chat: Chat) -> None:
    """TASK-4930, while the bot goes on writing the same turn."""
    chat.dial()
    await chat.send(
        chat.start(trigger_message_id="from-a-bot"),
        chat.text("One. ", 0),
        tool(chat),
        chat.text("Old. ", 5),
    )
    cut_held(chat.user, BOT, "new-message", now())
    release_from_call(chat.turn, chat.began)  # the call dropped it as well
    await chat.send(tool(chat), chat.text("New. ", 10), tool(chat))
    assert [text for text, _ in chat.unasked] == ["One. ", "New. "]
