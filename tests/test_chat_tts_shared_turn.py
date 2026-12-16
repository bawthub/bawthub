"""TASK-3274: one reply uses one TTS stream; a full server waits, then notices."""

import asyncio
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
    await asyncio.sleep(0.2)
    errors = [m for m in messages(ctx) if m["type"] == "error"]
    assert len(errors) == 1
    assert "Voice is busy" in errors[0]["message"]
    assert not vars(driver)["_SHARED"]
    assert began == []
