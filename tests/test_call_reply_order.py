"""TASK-3792: a reply a call never started speaking is spoken once elsewhere."""

import asyncio
import itertools
import time
from collections.abc import Iterator
from typing import Any

import pytest

from bawthub.tts import chat_tts_driver as driver
from bawthub.tts.call_turns import (
    mark_call_turn,
    note_chat_moved_on,
    release_from_call,
)
from bawthub.voice_sessions import voice_sessions
from tests.test_chat_tts_recovery import (
    Context,
    Session,
    context,
    handle_event,
    wait_for_turn_end,
)

BOT = "helper-bot"
_ids = itertools.count()


@pytest.fixture(autouse=True)
def no_opening_hold(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(driver, "OPENING_HOLD_CHARS", 0)


class Chat:
    """One user's chat: open pages, and calls that come and go."""

    def __init__(self, pages: int = 1) -> None:
        n = next(_ids)
        self.user, self.msg, self.turn = f"caller-{n}", f"msg-{n}", f"turn-{n}"
        self.began = time.time()
        self.sessions = [Session() for _ in range(pages)]
        self.pages: list[Context] = [context([s]) for s in self.sessions]
        self.removers = []
        for page in self.pages:
            listener = driver._Listener(page["websocket"], "page", attached=True)  # pyright: ignore[reportPrivateUsage]
            self.removers.append(driver._add_listener(self.user, BOT, listener))  # pyright: ignore[reportPrivateUsage]
        self.call: str | None = None
        self.in_call: list[tuple[str, str]] = []

    def dial(self) -> None:
        task = asyncio.current_task()
        assert task is not None
        self.call = voice_sessions.connect(task)
        voice_sessions.set_speaker(
            self.call, lambda text, _at, turn: self.in_call.append((text, turn))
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
                await handle_event(event, **page, bot_id=BOT, user_id=self.user)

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
        return ["".join(s.sent) for s in self.sessions if s.sent]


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
async def test_calling_again_and_asking_more_leaves_the_old_reply_unspoken(
    chat: Chat,
) -> None:
    chat.dial()
    await chat.send(chat.start())
    await chat.hang_up(chat.msg)
    chat.dial()
    note_chat_moved_on(chat.user, BOT, time.time() + 1)
    await chat.send(chat.complete("Old news."))
    assert chat.in_call == []
    await chat.hang_up()
    assert chat.spoken == []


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
