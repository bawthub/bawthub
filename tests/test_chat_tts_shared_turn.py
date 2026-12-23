"""TASK-3274: one reply uses one TTS stream; replies wait in line for a free one."""

import asyncio
import json
from collections.abc import AsyncIterator
from typing import Any

import pytest

from bawthub.exceptions import MissingServiceAtCapacity, MissingServiceUnavailable
from bawthub.tts import chat_tts_driver as driver
from bawthub.tts import stream_line
from tests.test_chat_tts_recovery import (
    Session,
    Template,
    context,
    handle_event,
    messages,
    wait_for_turn_end,
)


@pytest.fixture(autouse=True)
def fast(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(driver, "OPENING_HOLD_CHARS", 0)
    monkeypatch.setattr(stream_line, "SLOT_RETRY_S", 0.01)
    vars(driver)["_SHARED"].clear()
    vars(stream_line)["_LINES"].clear()


class FullSession(Session):
    def __init__(self) -> None:
        super().__init__()

    async def __aenter__(self) -> "Session":
        raise MissingServiceAtCapacity("tts")


class CountingTemplate(Template):
    def __init__(self, sessions: list[Session]) -> None:
        super().__init__(sessions)
        self.calls = 0

    def new_session(self, **kwargs: object) -> Session:
        self.calls += 1
        return super().new_session(**kwargs)


IDS: dict[str, Any] = {"bot_id": "b", "user_id": "u"}


async def run_turn(ctxs: list[Any], turn_id: str = "t") -> None:
    for ctx in ctxs:
        await handle_event({"_type": "turn_start", "turn_id": turn_id}, **ctx, **IDS)
    for ctx in ctxs:
        await handle_event(
            {"_type": "text_delta", "turn_id": turn_id, "delta": "Hello."}, **ctx, **IDS
        )
    for ctx in ctxs:
        await handle_event(
            {"_type": "turn_complete", "turn_id": turn_id, "status": "ok"}, **ctx, **IDS
        )
    for ctx in ctxs:
        await wait_for_turn_end(ctx)


@pytest.mark.asyncio
async def test_two_windows_share_one_stream() -> None:
    session = Session()
    template = CountingTemplate([session])
    a, b = context([]), context([])
    a["template"] = b["template"] = template
    await run_turn([a, b])
    assert template.calls == 1
    assert session.sent == ["Hello."]
    for ctx in (a, b):
        out = messages(ctx)
        assert any(m["type"] == "audio" for m in out)
        assert any(m["type"] == "done" for m in out)
    assert not vars(driver)["_SHARED"]


@pytest.mark.asyncio
async def test_full_server_waits_then_speaks() -> None:
    ok = Session()
    ctx = context([FullSession(), FullSession(), ok])
    await run_turn([ctx])
    out = messages(ctx)
    assert any(m["type"] == "audio" for m in out)
    assert not any(m["type"] == "error" for m in out)
    assert ok.sent == ["Hello."]


class DownSession(Session):
    async def __aenter__(self) -> "Session":
        raise MissingServiceUnavailable("tts")


@pytest.mark.asyncio
async def test_unreachable_server_gives_up_and_says_so(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(driver, "SERVER_DOWN_S", 0.05)
    # No stream means no saved-audio reservation, so the bubble shows what an
    # unspoken reply shows (Read aloud), never a dead "Saving audio…" bar.
    began: list[str] = []
    monkeypatch.setattr(
        driver.ResponseRecorder, "begin", lambda self: began.append(self.turn_id)
    )
    ctx = context([DownSession() for _ in range(100)])
    await start(ctx, "t", "b")
    errors = [m for m in messages(ctx) if m["type"] == "error"]
    assert len(errors) == 1
    assert "can't be reached" in errors[0]["message"]
    assert "busy" not in errors[0]["message"]
    assert not vars(driver)["_SHARED"]
    assert began == []


@pytest.mark.asyncio
async def test_a_short_outage_is_ridden_out() -> None:
    ok = Session()
    ctx = context([DownSession(), DownSession(), ok])
    await run_turn([ctx])
    assert ok.sent == ["Hello."]
    assert not any(m["type"] == "error" for m in messages(ctx))


async def start(ctx: Any, turn_id: str, bot_id: str) -> None:
    ids = {"bot_id": bot_id, "user_id": "u"}
    await handle_event({"_type": "turn_start", "turn_id": turn_id}, **ctx, **ids)
    await handle_event(
        {"_type": "text_delta", "turn_id": turn_id, "delta": "Hello."}, **ctx, **ids
    )


async def finish(ctx: Any, turn_id: str, bot_id: str) -> None:
    await handle_event(
        {"_type": "turn_complete", "turn_id": turn_id, "status": "ok"},
        **ctx,
        bot_id=bot_id,
        user_id="u",
    )
    await wait_for_turn_end(ctx)


@pytest.mark.asyncio
async def test_replies_beyond_the_slots_wait_and_are_read_in_order() -> None:
    server = TwoSlots()
    ctxs = [context([]) for _ in range(5)]
    for ctx in ctxs:
        ctx["template"] = server  # type: ignore[typeddict-item]
    for i in (0, 1):
        await start(ctxs[i], f"t{i}", f"b{i}")
    waiting = []
    for i in (2, 3, 4):
        waiting.append(asyncio.create_task(start(ctxs[i], f"t{i}", f"b{i}")))
        await asyncio.sleep(0.02)
    await asyncio.sleep(0.1)
    assert not any(task.done() for task in waiting)
    for i in range(5):
        await finish(ctxs[i], f"t{i}", f"b{i}")
        for later, task in enumerate(waiting, start=2):
            if later <= i + 2:
                await asyncio.wait_for(asyncio.shield(task), 2)
            else:
                assert not task.done(), f"t{later} spoke before its turn"
    for ctx in ctxs:
        kinds = [m["type"] for m in messages(ctx)]
        assert "audio" in kinds and "error" not in kinds
    assert server.open == 0


async def waiting_reply() -> tuple[Any, Any, asyncio.Task[None]]:
    """A reply waiting for a stream on a full server."""
    server = TwoSlots()
    server.open = 2
    ctx: Any = context([])
    ctx["template"] = server
    task = asyncio.create_task(start(ctx, "t", "b"))
    await asyncio.sleep(0.05)
    assert ctx["current"]["synth"].waiting_for_stream
    return server, ctx, task


@pytest.mark.asyncio
async def test_stop_ends_the_wait_at_once() -> None:
    server, ctx, task = await waiting_reply()
    await ctx["cancel_current"]()
    await asyncio.wait_for(task, 1)
    server.open = 0
    await asyncio.sleep(0.05)
    assert server.open == 0, "a stopped reply took a stream"
    assert not any(m["type"] in ("audio", "error") for m in messages(ctx))
    # The line moves on.
    ctx2: Any = context([])
    ctx2["template"] = server
    await run_turn([ctx2], "next")
    assert any(m["type"] == "audio" for m in messages(ctx2))


@pytest.mark.asyncio
async def test_closing_the_page_ends_the_wait() -> None:
    server, ctx, task = await waiting_reply()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    await ctx["cancel_current"]()
    server.open = 0
    await asyncio.sleep(0.05)
    assert server.open == 0


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "event,ends",
    [
        ({"_type": "turn_complete", "turn_id": "t", "status": "cancelled"}, True),
        ({"_type": "turn_complete", "turn_id": "t", "status": "ok"}, False),
        ({"_type": "turn_start", "turn_id": "n", "trigger_role": "user"}, True),
        ({"_type": "turn_start", "turn_id": "n", "trigger_role": "bot"}, False),
    ],
)
async def test_an_event_behind_the_wait_can_end_it(
    monkeypatch: pytest.MonkeyPatch, event: dict[str, Any], ends: bool
) -> None:
    monkeypatch.setattr(
        driver, "_interrupts", lambda e, _prior: e.get("trigger_role") == "user"
    )
    _server, ctx, task = await waiting_reply()
    await vars(driver)["_end_wait"](
        event,
        ctx["websocket"],
        ctx["send_lock"],
        ctx["current"],
        ctx["cancel_current"],
    )
    await asyncio.sleep(0.02)
    assert task.done() is ends
    done = [m for m in messages(ctx) if m["type"] == "done"]
    assert [m.get("cancelled") for m in done] == ([True] if ends else [])
    await ctx["cancel_current"]()
    await task


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "last",
    [
        {"_type": "turn_complete", "turn_id": "t", "status": "cancelled"},
        {"_type": "turn_start", "turn_id": "n", "speak": False, "newer": True},
    ],
)
async def test_an_end_read_before_the_wait_starts_still_ends_it(
    monkeypatch: pytest.MonkeyPatch, last: dict[str, Any]
) -> None:
    """Review: start, text and the end arrive in one chunk, all read before
    the reply starts waiting on the full server."""
    monkeypatch.setattr(driver, "_interrupts", lambda e, _prior: bool(e.get("newer")))
    server = TwoSlots()
    server.open = 2
    ctx: Any = context([])
    ctx["template"] = server
    events = [
        {"_type": "turn_start", "turn_id": "t"},
        {"_type": "text_delta", "turn_id": "t", "delta": "Hello."},
        last,
    ]
    lines = ["event: hello", "data: {}", ""]
    for event in events:
        lines += ["event: event", f"data: {json.dumps(event)}", ""]

    class Stream:
        async def __aenter__(self) -> "Stream":
            return self

        async def __aexit__(self, *_exc: object) -> None:
            return None

        def raise_for_status(self) -> None:
            return None

        async def aiter_lines(self) -> AsyncIterator[str]:
            for line in lines:
                yield line  # no pause: one buffered chunk

    class Client:
        def __init__(self, **_kwargs: object) -> None: ...

        async def __aenter__(self) -> "Client":
            return self

        async def __aexit__(self, *_exc: object) -> None:
            return None

        def stream(self, *_a: object, **_k: object) -> Stream:
            return Stream()

    monkeypatch.setattr(driver.httpx, "AsyncClient", Client)
    await asyncio.wait_for(
        vars(driver)["_sse_loop"](
            **ctx, bot_id="b", user_id="u", voice="v", chat_gain=1.0
        ),
        2,
    )
    assert ctx["current"]["synth"] is None
    assert server.open == 2, "the ended reply took a stream"
    kinds = [m["type"] for m in messages(ctx)]
    assert kinds.count("done") == 1 and "audio" not in kinds and "error" not in kinds


class TwoSlots:
    """Like Moshi: serves two sessions at once and refuses a third."""

    def __init__(self) -> None:
        self.open = 0

    def new_session(self, **_kwargs: object) -> Session:
        server = self

        class SlotSession(Session):
            async def __aenter__(self) -> "Session":
                if server.open >= 2:
                    raise MissingServiceAtCapacity("tts")
                server.open += 1
                return self

            async def __aexit__(self, *args: object) -> None:
                server.open -= 1
                await super().__aexit__(*args)

        return SlotSession()


@pytest.mark.asyncio
async def test_two_silent_bots_leave_the_slots_for_a_third() -> None:
    server: Any = TwoSlots()
    silent = [context([]), context([])]
    third = context([])
    for ctx in (*silent, third):
        ctx["template"] = server
    for i, ctx in enumerate(silent):
        ids = {"bot_id": f"silent{i}", "user_id": "u"}
        await handle_event({"_type": "turn_start", "turn_id": f"s{i}"}, **ctx, **ids)
    assert server.open == 0, "a bot with nothing to say took a speech slot"
    await run_turn([third])
    out = messages(third)
    assert any(m["type"] == "audio" for m in out)
    assert not any(m["type"] == "error" for m in out)

    # A turn that never says anything still ends normally.
    for i, ctx in enumerate(silent):
        ids = {"bot_id": f"silent{i}", "user_id": "u"}
        await handle_event(
            {"_type": "turn_complete", "turn_id": f"s{i}", "status": "ok"}, **ctx, **ids
        )
        await wait_for_turn_end(ctx)
        assert [m["type"] for m in messages(ctx)].count("done") == 1
        assert not any(m["type"] == "error" for m in messages(ctx))
    assert server.open == 0


@pytest.mark.asyncio
async def test_saved_audio_is_reserved_once_a_slot_is_won(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    began: list[str] = []
    monkeypatch.setattr(
        driver.ResponseRecorder, "begin", lambda self: began.append(self.turn_id)
    )
    ctx = context([Session()])
    await handle_event({"_type": "turn_start", "turn_id": "t"}, **ctx, **IDS)
    assert began == []
    await handle_event(
        {"_type": "text_delta", "turn_id": "t", "delta": "Hello."}, **ctx, **IDS
    )
    assert began == ["t"]
    await handle_event(
        {"_type": "turn_complete", "turn_id": "t", "status": "ok"}, **ctx, **IDS
    )
    await wait_for_turn_end(ctx)
