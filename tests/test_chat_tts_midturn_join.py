# pyright: reportPrivateUsage=false
"""TASK-3364: a turns socket reopened mid-reply keeps speaking that reply.

Switching the bot's voice reopens the socket with the new voice; so does a
reload or network blip. The new connection never sees the turn's start, so it
picks the turn up at the next text, in its own voice, without replaying what
was already said.
"""

from collections.abc import Iterator
from typing import Any

import pytest

from bawthub.tts import chat_tts_driver as driver
from bawthub.tts import chat_turn, speaker_choice
from tests.test_chat_tts_recovery import (
    Session,
    context,
    handle_event,
    messages,
    wait_for_turn_end,
)

IDS: dict[str, Any] = {"bot_id": "b", "user_id": "u"}


@pytest.fixture(autouse=True)
def fast(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.setattr(chat_turn, "OPENING_HOLD_CHARS", 0)
    registries = (
        chat_turn.SHARED,
        speaker_choice.LISTENERS,
        speaker_choice.CHOSEN,
        speaker_choice.RUNNING,
    )
    for registry in registries:
        registry.clear()
    yield
    # Pages left registered would pick the speaker in later test modules.
    for registry in registries:
        registry.clear()


def page(session: Session, label: str) -> tuple[Any, Any]:
    ctx = context([session])
    listener = speaker_choice.Listener(ctx.websocket, label, attached=True)
    remove = speaker_choice.add_listener("u", "b", listener)
    return ctx, remove


def spoke(ctx: Any) -> bool:
    return any(m["type"] == "audio" for m in messages(ctx))


async def close(ctx: Any, remove: Any) -> None:
    """What the route does when the page closes the socket."""
    remove()
    await ctx.cancel_current()


@pytest.mark.asyncio
async def test_voice_switch_mid_reply_continues_in_new_voice(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    saved: list[bool] = []
    monkeypatch.setattr(driver.ResponseRecorder, "begin", lambda _self: None)
    monkeypatch.setattr(
        driver.ResponseRecorder,
        "finish",
        lambda _self, complete: saved.append(complete),
    )
    old_s, new_s = Session(), Session()
    old, remove_old = page(old_s, "old-voice")
    await handle_event({"_type": "turn_start", "turn_id": "t"}, old, **IDS)
    await handle_event(
        {"_type": "text_delta", "turn_id": "t", "delta": "First part."}, old, **IDS
    )
    await close(old, remove_old)
    new, _ = page(new_s, "new-voice")
    await handle_event(
        {"_type": "text_delta", "turn_id": "t", "delta": " Rest of it."}, new, **IDS
    )
    await handle_event(
        {"_type": "turn_complete", "turn_id": "t", "status": "ok"}, new, **IDS
    )
    await wait_for_turn_end(new)
    assert "".join(new_s.sent) == " Rest of it."
    assert spoke(new)
    assert any(m["type"] == "turn_start" for m in messages(new))
    # TASK-4961: neither half is saved as the whole reply.
    assert saved == [False, False]


@pytest.mark.asyncio
async def test_scrubbed_join_speaks_from_next_block_and_never_replays() -> None:
    old_s, new_s = Session(), Session()
    old, remove_old = page(old_s, "old")
    start = {"_type": "turn_start", "turn_id": "t", "tts_scrubbed": True}
    await handle_event(start, old, **IDS)
    await handle_event(
        {"_type": "tts_delta", "turn_id": "t", "delta": "One. ", "tts_offset": 0},
        old,
        **IDS,
    )
    await close(old, remove_old)
    new, _ = page(new_s, "new")
    await handle_event(
        {"_type": "tts_delta", "turn_id": "t", "delta": "Two. ", "tts_offset": 5},
        new,
        **IDS,
    )
    await handle_event(
        {"_type": "tts_delta", "turn_id": "t", "delta": "Three.", "tts_offset": 10},
        new,
        **IDS,
    )
    await handle_event(
        {
            "_type": "turn_complete",
            "turn_id": "t",
            "status": "ok",
            "tts_text": "One. Two. Three. Four.",
        },
        new,
        **IDS,
    )
    await wait_for_turn_end(new)
    # The missing tail is repaired; the part said in the old voice is not.
    assert "".join(new_s.sent) == "Two. Three. Four."


@pytest.mark.asyncio
async def test_finished_turn_is_not_joined() -> None:
    old, remove_old = page(Session(), "old")
    await handle_event({"_type": "turn_start", "turn_id": "t"}, old, **IDS)
    await handle_event(
        {"_type": "turn_complete", "turn_id": "t", "status": "ok"}, old, **IDS
    )
    await close(old, remove_old)
    new_s = Session()
    new, _ = page(new_s, "new")
    await handle_event(
        {"_type": "text_delta", "turn_id": "t", "delta": "late"}, new, **IDS
    )
    assert new.speaking is None
    assert new_s.sent == []


@pytest.mark.asyncio
async def test_new_page_does_not_join_while_the_speaker_is_still_open() -> None:
    desk_s = Session()
    desk, _ = page(desk_s, "desk")
    await handle_event({"_type": "turn_start", "turn_id": "t"}, desk, **IDS)
    fold, _ = page(Session(), "fold")
    await handle_event(
        {"_type": "text_delta", "turn_id": "t", "delta": "Hello."}, fold, **IDS
    )
    assert fold.speaking is None
    await desk.speaking.cancel()


@pytest.mark.asyncio
async def test_unspoken_turn_is_not_joined() -> None:
    old, remove_old = page(Session(), "old")
    await handle_event(
        {"_type": "turn_start", "turn_id": "t", "speak": False}, old, **IDS
    )
    await close(old, remove_old)
    new_s = Session()
    new, _ = page(new_s, "new")
    await handle_event(
        {"_type": "text_delta", "turn_id": "t", "delta": "Reset."}, new, **IDS
    )
    # The rejoin replays turn_start, which still honours speak=False.
    assert new.speaking is None
    assert new_s.sent == []


@pytest.mark.asyncio
async def test_turn_no_page_saw_start_speaks_on_most_recent_page() -> None:
    """TASK-3547: an agent turn began before any page of its chat connected.

    Every page attaches at the stream tail and never sees turn_start; its
    speech still plays, on one page only (the one used most recently).
    """
    idle_s, used_s = Session(), Session()
    idle, _ = page(idle_s, "idle")
    used, _ = page(used_s, "used")
    for listener in speaker_choice.LISTENERS[("u", "b")]:
        if listener.label == "used":
            listener.active_at = 10.0**9
    block = {
        "_type": "tts_delta",
        "turn_id": "t",
        "delta": "Bubble one. ",
        "tts_offset": 40,
    }
    await handle_event(block, idle, **IDS)
    await handle_event(block, used, **IDS)
    await handle_event(
        {"_type": "turn_complete", "turn_id": "t", "status": "ok"}, used, **IDS
    )
    await handle_event(
        {"_type": "turn_complete", "turn_id": "t", "status": "ok"}, idle, **IDS
    )
    await wait_for_turn_end(used)
    assert "".join(used_s.sent) == "Bubble one. "
    assert spoke(used)
    assert idle_s.sent == []
    assert idle.speaking is None


@pytest.mark.asyncio
async def test_unstarted_turn_is_not_joined_on_raw_text() -> None:
    """Raw markdown text_delta alone never starts an unseen turn: its scrubbed
    tts_delta follows."""
    new_s = Session()
    new, _ = page(new_s, "new")
    await handle_event(
        {"_type": "text_delta", "turn_id": "t", "delta": "**Bold**"}, new, **IDS
    )
    assert new.speaking is None
