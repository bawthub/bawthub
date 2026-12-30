# pyright: reportPrivateUsage=false
"""TASK-4731: a call on one device doesn't silence the answer to a message sent
from another; only replies nobody asked for there stay quiet."""

import asyncio
from collections.abc import Callable, Iterator
from typing import Any

import pytest

from bawthub.page_place import Place
from bawthub.tts import chat_tts_driver as driver
from bawthub.tts import chat_turn, held_turns, speaker_choice
from bawthub.voice_sessions import voice_sessions
from tests.test_chat_tts_recovery import (
    Session,
    Template,
    context,
    handle_event,
    messages,
    wait_for_turn_end,
)

USER, BOT = "elsewhere-user", "sample-bot"
DESK, PHONE = Place("desk"), Place("phone")
Call = Callable[..., list[str]]


@pytest.fixture(autouse=True)
def fresh(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.setattr(chat_turn, "OPENING_HOLD_CHARS", 0)
    registries: tuple[Any, ...] = (
        chat_turn.SHARED,
        speaker_choice.LISTENERS,
        speaker_choice.CHOSEN,
        speaker_choice.RUNNING,
        vars(held_turns)["_HELD"],
    )
    for registry in registries:
        registry.clear()
    yield
    for registry in registries:
        registry.clear()


@pytest.fixture
def call() -> Iterator[Call]:
    """Opens a call; returns the list of what it is given to say."""
    opened: list[str] = []

    def dial(place: Place = PHONE, bot: str = BOT) -> list[str]:
        task: Any = asyncio.current_task()
        opened.append(voice_sessions.connect(task, place=place))
        said: list[str] = []
        voice_sessions.set_speaker(
            opened[-1], lambda text, _at, _turn, **_: said.append(text)
        )
        voice_sessions.admit(opened[-1], bot, USER)
        return said

    yield dial
    for connection in opened:
        voice_sessions.disconnect(connection)


def page(place: Place, *sent: str) -> Any:
    ctx = context([])
    ctx.bot_id, ctx.user_id = BOT, USER
    ctx.template = Template([Session(), Session()])
    listener = speaker_choice.Listener(ctx.websocket, "p", attached=True, place=place)
    listener.sent.extend(sent)
    speaker_choice.add_listener(USER, BOT, listener)
    return ctx


def start(trigger: str, kind: str = "user", turn: str = "t") -> dict[str, Any]:
    return {
        "_type": "turn_start",
        "turn_id": turn,
        "trigger_message_id": trigger,
        "tts_scrubbed": True,
        "author": {"entity_type": kind, "entity_id": "x"},
    }


def said(text: str, offset: int = 0, turn: str = "t") -> dict[str, Any]:
    return {
        "_type": "tts_delta",
        "turn_id": turn,
        "delta": text,
        "tts_offset": offset,
    }


def done(text: str, turn: str = "t") -> dict[str, Any]:
    return {
        "_type": "turn_complete",
        "turn_id": turn,
        "status": "completed",
        "tts_text": text,
    }


async def play(ctxs: list[Any], *events: dict[str, Any]) -> None:
    for event in events:
        for ctx in ctxs:
            await handle_event(event, ctx, bot_id=BOT, user_id=USER)


def spoke(ctx: Any) -> bool:
    return any(m["type"] == "audio" for m in messages(ctx))


@pytest.mark.asyncio
@pytest.mark.parametrize("bot", [BOT, "other-bot"])
async def test_an_answer_is_read_where_it_was_asked(call: Call, bot: str) -> None:
    desk, phone = page(DESK, "mine"), page(PHONE)
    in_call = call(bot=bot)
    tool = {"_type": "tool_event", "event": "tool_start", "turn_id": "t"}
    await play(
        [phone, desk],
        start("mine"),
        said("Opening it. "),
        tool,
        said("It is open.", 12),
        done("Opening it. It is open."),
    )
    await wait_for_turn_end(desk)
    assert spoke(desk)
    assert not spoke(phone)
    assert in_call == []  # never twice


@pytest.mark.asyncio
async def test_a_call_on_the_same_computer_stays_the_only_speaker(call: Call) -> None:
    desk = page(DESK, "mine")
    in_call = call(DESK)
    await play([desk], start("mine"), said("Hello."), done("Hello."))
    assert not spoke(desk)
    assert in_call == ["Hello."]


@pytest.mark.asyncio
async def test_a_reply_nobody_asked_for_there_stays_quiet(call: Call) -> None:
    desk = page(DESK, "mine")
    call(bot="other-bot")
    await play([desk], start("relay", "bot"), said("News."), done("News."))
    assert not spoke(desk)


@pytest.mark.asyncio
@pytest.mark.parametrize("place,goes_on", [(PHONE, True), (DESK, False)])
async def test_a_call_opening_mid_answer(
    call: Call, place: Place, goes_on: bool
) -> None:
    desk = page(DESK, "mine")
    stop_listening = vars(driver)["_stop_on_call_open"](desk)
    try:
        await play([desk], start("mine"), said("Hello "))
        assert desk.speaking is not None
        call(place)
        await asyncio.sleep(0)
        await play([desk], said("there.", 6))
        assert (desk.speaking is not None) is goes_on
    finally:
        stop_listening()
        await desk.cancel_current()


@pytest.mark.asyncio
async def test_a_reply_nobody_asked_for_does_not_cut_the_answer(call: Call) -> None:
    desk = page(DESK, "mine")
    call(bot="other-bot")
    await play([desk], start("mine"), said("Hello "))
    await play([desk], start("relay", "bot", "u"))
    assert desk.speaking is not None and desk.speaking.turn_id == "t"
    await play([desk], done("Hello "))
    await wait_for_turn_end(desk)
    assert spoke(desk)


@pytest.mark.asyncio
async def test_the_next_answer_is_read_too(call: Call) -> None:
    desk = page(DESK, "one", "two")
    call(bot="other-bot")
    for turn, message in (("t1", "one"), ("t2", "two")):
        await play(
            [desk],
            start(message, turn=turn),
            said("Hello.", turn=turn),
            done("Hello.", turn),
        )
        await wait_for_turn_end(desk)
    heard = {m["turn_id"] for m in messages(desk) if m["type"] == "audio"}
    assert heard == {"t1", "t2"}


@pytest.mark.asyncio
@pytest.mark.parametrize("bot", [BOT, "other-bot"])
async def test_a_message_sent_into_a_running_turn_is_answered_aloud(
    call: Call, bot: str
) -> None:
    desk, phone = page(DESK, "mine"), page(PHONE)
    in_call = call(bot=bot)
    await play(
        [phone, desk],
        start("relay", "bot"),
        said("Working. "),
        {
            "_type": "steer_lifecycle",
            "turn_id": "t",
            "state": "started",
            "message_id": "mine",
        },
        said("Yes.", 9),
        done("Working. Yes."),
    )
    await wait_for_turn_end(desk)
    assert spoke(desk)
    assert not spoke(phone)
    assert in_call == []


@pytest.mark.asyncio
async def test_the_call_takes_over_when_the_asking_page_is_gone(call: Call) -> None:
    phone = page(PHONE)
    in_call = call()
    await play([phone], start("mine"), said("Hello."), done("Hello."))
    assert not spoke(phone)
    assert in_call == ["Hello."]
