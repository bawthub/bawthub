"""TASK-4440: a call gets its bot's other replies with no chat page open."""

import asyncio
import json
import time
from collections.abc import AsyncIterator, Awaitable, Callable, Iterator
from typing import Any

import httpx
import pytest
import pytest_asyncio

from bawthub.tts import call_follow, held_turns, speaker_choice
from bawthub.tts import chat_tts_driver as driver
from bawthub.tts.call_follow import follow_call
from bawthub.tts.call_turns import mark_call_turn, release_from_call
from bawthub.voice_sessions import voice_sessions
from tests.test_chat_tts_recovery import Session, context, handle_event

BOT, USER = "helper-bot", "off-chat-caller"
WHOLE = "First, see the guide. Then call me."


class Events(httpx.AsyncByteStream):
    """llm-bawt's event stream, as every reader of it gets it."""

    def __init__(self) -> None:
        self.readers: list[asyncio.Queue[dict[str, Any] | None]] = []

    def send(self, *events: dict[str, Any] | None) -> None:
        for event in events:
            for reader in self.readers:
                reader.put_nowait(event)

    async def __aiter__(self) -> AsyncIterator[bytes]:
        mine: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()
        self.readers.append(mine)
        try:
            yield b"event: hello\ndata: {}\n\n"
            while (event := await mine.get()) is not None:
                yield f"event: event\ndata: {json.dumps(event)}\n\n".encode()
        finally:
            self.readers.remove(mine)


async def until(done: Callable[[], bool]) -> None:
    async with asyncio.timeout(3):
        while not done():
            await asyncio.sleep(0.005)


class Caller:
    def __init__(self, events: Events) -> None:
        self.events = events
        self.heard: list[str] = []
        self.call: str | None = None

    async def dial(self) -> None:
        task = asyncio.current_task()
        assert task is not None
        self.call = voice_sessions.connect(task)
        voice_sessions.set_speaker(
            self.call, lambda text, *_a, **_k: self.heard.append(text)
        )
        voice_sessions.admit(self.call, BOT, USER)
        follow_call(USER, BOT)
        await until(lambda: bool(self.events.readers))

    def drop(self) -> None:
        if self.call is not None:
            voice_sessions.disconnect(self.call)
        self.call = None


@pytest.fixture(autouse=True)
def quick(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.setattr(call_follow, "CHECK_SEC", 0.01)
    monkeypatch.setattr(call_follow, "RETRY_SEC", 0.01)
    monkeypatch.setattr(call_follow, "LINGER_SEC", 5.0)
    yield


@pytest_asyncio.fixture
async def caller(monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[Caller]:
    events = Events()

    def client(*_: Any) -> httpx.AsyncClient:
        answer = lambda _r: httpx.Response(200, stream=events)  # noqa: E731
        return httpx.AsyncClient(transport=httpx.MockTransport(answer))

    monkeypatch.setattr(driver, "client", client)
    made = Caller(events)
    yield made
    made.drop()
    for task in list(vars(call_follow)["_following"].values()):
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


def start(turn: str, trigger: str) -> dict[str, Any]:
    return {
        "_type": "turn_start",
        "turn_id": turn,
        "ts": time.time(),
        "tts_scrubbed": True,
        "trigger_message_id": trigger,
    }


def text(turn: str, delta: str, offset: int) -> dict[str, Any]:
    return {
        "_type": "tts_delta",
        "turn_id": turn,
        "delta": delta,
        "tts_offset": offset,
    }


def done(turn: str, whole: str = WHOLE) -> dict[str, Any]:
    return {
        "_type": "turn_complete",
        "turn_id": turn,
        "status": "ok",
        "tts_text": whole,
    }


def held(turn: str) -> Any:
    return held_turns.held_turn(USER, BOT, turn)


@pytest.mark.asyncio
async def test_another_bots_delivery_is_spoken_in_the_call(caller: Caller) -> None:
    await caller.dial()
    caller.events.send(start("t1", "delivery"), done("t1", "News."))
    await until(lambda: caller.heard == ["News."])


@pytest.mark.asyncio
@pytest.mark.parametrize("finishes", ["before the drop", "in the gap", "after"])
async def test_the_rest_of_a_cut_reply_reaches_the_redialed_call(
    caller: Caller, finishes: str
) -> None:
    mark_call_turn("asked")
    await caller.dial()
    caller.events.send(start("t2", "asked"), text("t2", WHOLE[:21], 0))
    await until(lambda: held("t2") is not None and held("t2").end == 21)

    async def finish() -> None:
        caller.events.send(text("t2", WHOLE[21:], 21), done("t2"))
        await until(lambda: held("t2").complete is not None)

    if finishes == "before the drop":
        await finish()
    caller.drop()
    if finishes == "in the gap":
        await finish()
    await caller.dial()
    assert len(caller.events.readers) == 1  # it was never let go
    release_from_call("asked", time.time(), heard_text="First, see")
    voice_sessions.reply_released(USER)
    if finishes == "after":
        caller.events.send(text("t2", WHOLE[21:], 21), done("t2"))
    await until(lambda: bool(caller.heard))
    await asyncio.sleep(0.05)
    assert caller.heard == [" the guide. Then call me."]


@pytest.mark.asyncio
@pytest.mark.parametrize("page_first", [True, False])
async def test_a_page_with_the_chat_open_does_not_make_it_twice(
    caller: Caller, page_first: bool
) -> None:
    page = context([Session()])
    events = [start("t3", "delivery"), text("t3", WHOLE, 0), done("t3")]

    async def on_the_page() -> None:
        for event in events:
            await handle_event(event, page, bot_id=BOT.upper(), user_id=USER)

    async def in_the_call() -> None:
        caller.events.send(*events)
        await asyncio.sleep(0.05)

    readers: list[Callable[[], Awaitable[None]]] = [on_the_page, in_the_call]
    await caller.dial()
    for read in readers if page_first else reversed(readers):
        await read()
    assert caller.heard == [WHOLE]


def listening_page(
    attached: bool = True, attached_at: float = 0.0
) -> Callable[[], None]:
    page = speaker_choice.Listener(
        object(), "page", attached=attached, attached_at=attached_at
    )
    return speaker_choice.add_listener(USER, BOT.upper(), page)


@pytest.mark.asyncio
@pytest.mark.parametrize("page", ["none", "connecting", "attached late", "open"])
async def test_a_reply_that_came_and_went_while_redialing(
    caller: Caller, page: str
) -> None:
    # With the chat open its page reads it aloud, so the call must not. A page
    # still connecting when the reply began never receives it.
    close = {
        "none": lambda: lambda: None,
        "connecting": lambda: listening_page(attached=False),
        "attached late": lambda: listening_page(attached_at=time.time() + 60),
        "open": listening_page,
    }[page]()
    await caller.dial()
    caller.drop()
    caller.events.send(start("t6", "delivery"), text("t6", "News.", 0))
    caller.events.send(done("t6", "News."))
    await asyncio.sleep(0.05)
    await caller.dial()
    await asyncio.sleep(0.05)
    close()
    assert caller.heard == ([] if page == "open" else ["News."])


@pytest.mark.asyncio
async def test_a_page_that_already_took_the_reply_keeps_it(caller: Caller) -> None:
    await caller.dial()
    caller.drop()
    page = speaker_choice.Listener(object(), "page")
    speaker_choice.CHOSEN[(USER, BOT.upper(), "t8")] = (page, "test")
    caller.events.send(start("t8", "delivery"), done("t8", "News."))
    await asyncio.sleep(0.05)
    del speaker_choice.CHOSEN[(USER, BOT.upper(), "t8")]
    assert held("t8") is None


@pytest.mark.asyncio
async def test_a_page_that_connects_midway_speaks_the_kept_reply_once(
    caller: Caller,
) -> None:
    session = Session()
    page = context([session])
    events = [start("t9", "delivery"), text("t9", WHOLE[:21], 0)]
    await caller.dial()
    caller.drop()
    caller.events.send(*events)
    await until(lambda: held("t9") is not None and held("t9").end == 21)
    for event in [text("t9", WHOLE[21:], 21), done("t9")]:
        caller.events.send(event)
        await handle_event(event, page, bot_id=BOT, user_id=USER)
    await asyncio.sleep(0.05)
    assert "".join("".join(session.sent).split()) == "".join(WHOLE.split())
    assert caller.heard == []


@pytest.mark.asyncio
async def test_a_finished_reply_no_page_took_is_not_kept_for_a_later_call(
    caller: Caller, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(call_follow, "LINGER_SEC", 0.05)
    close = listening_page(attached=False)
    await caller.dial()
    caller.drop()
    caller.events.send(start("t10", "delivery"), done("t10", "News."))
    await until(lambda: held("t10") is not None)
    await until(lambda: held("t10") is None)
    close()


@pytest.mark.asyncio
async def test_an_open_page_keeps_what_the_ended_call_left(
    caller: Caller, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(call_follow, "LINGER_SEC", 0.05)
    mark_call_turn("asked-page")
    close = listening_page()
    await caller.dial()
    caller.events.send(start("t7", "asked-page"), text("t7", WHOLE, 0))
    await until(lambda: held("t7") is not None and held("t7").end > 0)
    caller.drop()
    await until(lambda: not caller.events.readers)
    await asyncio.sleep(0.02)
    close()
    assert held("t7") is not None


@pytest.mark.asyncio
async def test_a_lost_stream_is_read_again(caller: Caller) -> None:
    await caller.dial()
    first = caller.events.readers[0]
    caller.events.send(None)
    await until(lambda: caller.events.readers not in ([], [first]))
    caller.events.send(start("t4", "delivery"), done("t4", "News."))
    await until(lambda: caller.heard == ["News."])


@pytest.mark.asyncio
async def test_what_an_ended_call_left_is_not_said_in_a_later_one(
    caller: Caller, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(call_follow, "LINGER_SEC", 0.05)
    mark_call_turn("asked-last")
    await caller.dial()
    caller.events.send(start("t5", "asked-last"), text("t5", WHOLE, 0), done("t5"))
    await until(lambda: held("t5") is not None and held("t5").complete is not None)
    release_from_call("asked-last", time.time())
    caller.drop()
    await until(lambda: not caller.events.readers and held("t5") is None)
    await caller.dial()
    await asyncio.sleep(0.05)
    assert caller.heard == []
