"""TASK-3274: one reply uses one TTS stream; a full server waits, then notices."""

from typing import Any

import pytest

from bawthub.exceptions import MissingServiceAtCapacity
from bawthub.tts import chat_tts_driver as driver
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
    monkeypatch.setattr(driver, "SLOT_RETRY_S", 0.01)
    vars(driver)["_SHARED"].clear()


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


@pytest.mark.asyncio
async def test_full_server_gives_up_with_plain_notice(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(driver, "SLOT_WAIT_S", 0.05)
    # No slot means no saved-audio reservation, so the bubble shows what an
    # unspoken reply shows (Read aloud), never a dead "Saving audio…" bar.
    began: list[str] = []
    monkeypatch.setattr(
        driver.ResponseRecorder, "begin", lambda self: began.append(self.turn_id)
    )
    ctx = context([FullSession() for _ in range(100)])
    await handle_event({"_type": "turn_start", "turn_id": "t"}, **ctx, **IDS)
    await handle_event(
        {"_type": "text_delta", "turn_id": "t", "delta": "Hello."}, **ctx, **IDS
    )
    errors = [m for m in messages(ctx) if m["type"] == "error"]
    assert len(errors) == 1
    assert "Voice is busy" in errors[0]["message"]
    assert not vars(driver)["_SHARED"]
    assert began == []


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
async def test_two_silent_bots_leave_the_slots_for_a_third(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(driver, "SLOT_WAIT_S", 0.05)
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
