# pyright: reportPrivateUsage=false
"""TASK-3276: a reply is read aloud on one device, not every open page."""

import asyncio
import logging
from collections.abc import Iterator
from types import SimpleNamespace
from typing import Any

import pytest
from starlette.websockets import WebSocketDisconnect

from bawthub.page_place import Place, place_of
from bawthub.tts import chat_tts_driver as driver
from tests.test_chat_tts_recovery import (
    Session,
    Template,
    context,
    handle_event,
    messages,
    wait_for_turn_end,
)

IDS: dict[str, Any] = {"bot_id": "b", "user_id": "u"}


@pytest.fixture(autouse=True)
def fast(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.setattr(driver, "OPENING_HOLD_CHARS", 0)
    names = ("_SHARED", "_LISTENERS", "_CHOSEN", "_RUNNING")
    for name in names:
        vars(driver)[name].clear()
    yield
    # Pages left registered would pick the speaker in later test modules.
    for name in names:
        vars(driver)[name].clear()


def pages(n: int) -> list[tuple[dict[str, Any], Any]]:
    session = Session()
    template = Template([session])
    out = []
    for i in range(n):
        ctx: dict[str, Any] = dict(context([]))
        ctx["template"] = template
        listener = driver._Listener(ctx["websocket"], f"p{i}", attached=True)
        driver._add_listener("u", "b", listener)
        out.append((ctx, listener))
    return out


async def run_turn(ctxs: list[dict[str, Any]], start: dict[str, Any]) -> None:
    for ctx in ctxs:
        await handle_event(
            {"_type": "turn_start", "turn_id": "t", **start}, **ctx, **IDS
        )
    for ctx in ctxs:
        await handle_event(
            {"_type": "text_delta", "turn_id": "t", "delta": "Hello."}, **ctx, **IDS
        )
    for ctx in ctxs:
        await handle_event(
            {"_type": "turn_complete", "turn_id": "t", "status": "ok"}, **ctx, **IDS
        )
    for ctx in ctxs:
        await wait_for_turn_end(ctx)  # type: ignore[arg-type]


def spoke(ctx: dict[str, Any]) -> bool:
    return any(m["type"] == "audio" for m in messages(ctx))  # type: ignore[arg-type]


@pytest.mark.asyncio
async def test_sender_page_speaks_its_reply() -> None:
    (desk, desk_l), (fold, fold_l) = pages(2)
    fold_l.note_frame({"type": "active", "ago_ms": 0})  # Fold touched later
    desk_l.note_frame({"type": "sent", "message_id": "m1"})
    await run_turn([desk, fold], {"trigger_message_id": "m1"})
    assert spoke(desk)
    assert not spoke(fold)
    assert not any(m["type"] == "turn_start" for m in messages(fold))  # type: ignore[arg-type]


@pytest.mark.asyncio
async def test_delivery_speaks_on_most_recent_input() -> None:
    (desk, desk_l), (fold, fold_l) = pages(2)
    desk_l.note_frame({"type": "active", "ago_ms": 60_000})
    fold_l.note_frame({"type": "active", "ago_ms": 1_000})
    await run_turn([desk, fold], {"trigger_message_id": "delivery-1"})
    assert spoke(fold)
    assert not spoke(desk)


@pytest.mark.asyncio
async def test_no_input_anywhere_speaks_on_newest_page() -> None:
    (old, _), (new, _) = pages(2)
    await run_turn([old, new], {})
    assert spoke(new)
    assert not spoke(old)


@pytest.mark.asyncio
async def test_unregistered_connection_keeps_old_behaviour() -> None:
    ctx: dict[str, Any] = dict(context([Session()]))
    await run_turn([ctx], {"trigger_message_id": "m"})
    assert spoke(ctx)


def test_closed_page_is_forgotten() -> None:
    ctx: dict[str, Any] = dict(context([]))
    remove = driver._add_listener("u", "b", driver._Listener(ctx["websocket"], "x"))
    remove()
    assert driver._speaker_for("u", "b", "m") == (None, "no listeners")


@pytest.mark.asyncio
async def test_choice_is_fixed_once_made() -> None:
    (desk, desk_l), (fold, fold_l) = pages(2)
    desk_l.note_frame({"type": "active", "ago_ms": 0})
    await handle_event({"_type": "turn_start", "turn_id": "t"}, **desk, **IDS)
    fold_l.note_frame({"type": "active", "ago_ms": 0})  # input lands in between
    await handle_event({"_type": "turn_start", "turn_id": "t"}, **fold, **IDS)
    assert desk["current"]["synth"] is not None
    assert fold["current"]["synth"] is None
    await desk["current"]["synth"].cancel()


def close(listener: Any) -> None:
    driver._LISTENERS[("u", "b")].remove(listener)


@pytest.mark.asyncio
async def test_sender_page_closed_before_reply_falls_to_another_page() -> None:
    (_, desk_l), (fold, _) = pages(2)
    desk_l.note_frame({"type": "sent", "message_id": "m1"})
    close(desk_l)  # the sender's tab went away before the reply started
    await run_turn([fold], {"trigger_message_id": "m1"})
    assert spoke(fold)


@pytest.mark.asyncio
async def test_speaker_closed_mid_reply_is_not_moved_to_another_page() -> None:
    # The other pages declined at turn_start, so the rest of a reply whose page
    # closed stays text-only; it isn't restarted halfway on another device.
    (desk, desk_l), (fold, _) = pages(2)
    desk_l.note_frame({"type": "sent", "message_id": "m1"})
    start = {"_type": "turn_start", "turn_id": "t", "trigger_message_id": "m1"}
    await handle_event(start, **desk, **IDS)
    await handle_event(start, **fold, **IDS)
    close(desk_l)
    await desk["current"]["synth"].cancel()  # what the route does on disconnect
    for event in (
        {"_type": "text_delta", "turn_id": "t", "delta": "Hello."},
        {"_type": "turn_complete", "turn_id": "t", "status": "ok"},
    ):
        await handle_event(event, **fold, **IDS)
    await wait_for_turn_end(fold)  # type: ignore[arg-type]
    assert not spoke(fold)


class _Page:
    """One page through the real route, with a scripted SSE stream."""

    def __init__(self, frames: list[str]) -> None:
        from unittest.mock import AsyncMock

        self.hello = asyncio.Event()
        self.gone = asyncio.Event()
        self.release_cleanup = asyncio.Event()
        self.ws = AsyncMock()
        self.ws.query_params = {"bot_id": "b", "user_id": "u", "voice": "v"}
        pending = list(frames)

        async def receive_text() -> str:
            if pending:
                return pending.pop(0)
            await self.gone.wait()
            raise WebSocketDisconnect()

        self.ws.receive_text = receive_text


@pytest.fixture
def route(monkeypatch: pytest.MonkeyPatch) -> Any:
    by_ws: dict[int, _Page] = {}

    async def sse_loop(**kwargs: Any) -> None:
        page = by_ws[id(kwargs["websocket"])]
        await page.hello.wait()
        kwargs["on_attached"]()
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            await page.release_cleanup.wait()  # slow SSE teardown
            raise

    async def select(_voice: str, strict: bool) -> tuple[object, str]:
        return object(), "v"

    monkeypatch.setattr(driver, "_sse_loop", sse_loop)
    monkeypatch.setattr(driver, "select_voice_template", select)
    monkeypatch.setattr(
        driver,
        "get_store",
        lambda: SimpleNamespace(get=lambda _c: SimpleNamespace(chat_output_gain=1.0)),
    )

    def open_page(frames: list[str]) -> tuple[_Page, "asyncio.Task[None]"]:
        page = _Page(frames)
        by_ws[id(page.ws)] = page
        return page, asyncio.create_task(driver.tts_chat_turns_route(page.ws))

    return open_page


async def settle() -> None:
    for _ in range(20):
        await asyncio.sleep(0)


def chosen_ws(trigger: str | None) -> Any:
    speaker, _ = driver._speaker_for("u", "b", trigger)
    return None if speaker is None else speaker.ws


@pytest.mark.asyncio
async def test_page_is_not_chosen_until_its_stream_is_attached(route: Any) -> None:
    # Codex (TASK-3276): a reconnecting page replays its "sent" claims before
    # its SSE subscription exists and would win a turn it never receives.
    ready, ready_task = route([])
    ready.hello.set()
    await settle()
    replaying, replaying_task = route(['{"type": "sent", "message_id": "m1"}'])
    await settle()
    assert chosen_ws("m1") is ready.ws
    replaying.hello.set()
    await settle()
    assert chosen_ws("m1") is replaying.ws
    for page in (ready, replaying):
        page.release_cleanup.set()
        page.gone.set()
    await asyncio.wait_for(asyncio.gather(ready_task, replaying_task), 2)


@pytest.mark.asyncio
async def test_closing_page_withdraws_before_its_stream_cleanup(route: Any) -> None:
    # Codex (TASK-3276): the sender disconnects while its SSE teardown is still
    # running; a turn starting then must go to the page that can still hear it.
    sender, sender_task = route(['{"type": "sent", "message_id": "m1"}'])
    other, other_task = route([])
    sender.hello.set()
    other.hello.set()
    await settle()
    assert chosen_ws("m1") is sender.ws
    sender.gone.set()  # WebSocketDisconnect; cleanup held open
    await settle()
    assert not sender_task.done()
    assert chosen_ws("m1") is other.ws
    sender.release_cleanup.set()
    other.release_cleanup.set()
    other.gone.set()
    await asyncio.wait_for(asyncio.gather(sender_task, other_task), 2)


@pytest.mark.asyncio
async def test_page_attached_after_the_turn_started_cannot_win_it() -> None:
    # Codex (TASK-3276): A's stream lags; the sender reconnects as B after m1's
    # turn started, replays its claim and attaches before A reads turn_start.
    # B's fresh stream begins past that turn_start, so A must keep it.
    (a, a_l), (b, b_l) = pages(2)
    a_l.attached_at = 100.0
    b_l.attached_at = 200.0
    b_l.note_frame({"type": "sent", "message_id": "m1"})
    await run_turn([a], {"trigger_message_id": "m1", "ts": 150.0})
    assert spoke(a)
    assert not spoke(b)
    # A later turn B was attached for still goes to its sender.
    vars(driver)["_CHOSEN"].clear()
    b_l.note_frame({"type": "sent", "message_id": "m2"})
    assert driver._speaker_for("u", "b", "m2", 250.0, a["websocket"])[0] is b_l


@pytest.mark.asyncio
async def test_headless_page_never_takes_a_persons_reply() -> None:
    (person, _), (bot_browser, bot_l) = pages(2)
    bot_l.automated = True
    bot_l.note_frame({"type": "active", "ago_ms": 0})  # newest and most recent input
    await run_turn([person, bot_browser], {"trigger_message_id": "delivery-1"})
    assert spoke(person)
    assert not spoke(bot_browser)


def test_headless_page_still_speaks_its_own_message() -> None:
    (_, _), (_, bot_l) = pages(2)
    bot_l.automated = True
    bot_l.note_frame({"type": "sent", "message_id": "m9"})
    assert driver._speaker_for("u", "b", "m9")[0] is bot_l


def test_playback_report_is_a_claim_frame(caplog: pytest.LogCaptureFixture) -> None:
    listener = driver._Listener(object(), "p9")
    caplog.set_level(logging.INFO)
    assert listener.note_frame(
        {
            "type": "playback",
            "state": "blocked",
            "turn_id": "t1",
            "frames_received": 4,
            "frames_played": 4,
        }
    )
    assert listener.note_frame(
        {"type": "playback", "state": "playing", "turn_id": "t2"}
    )
    assert listener.note_frame(
        {
            "type": "playback",
            "state": "queued",
            "turn_id": "t3",
            "frames_received": 23,
            "frames_played": 23,
            "frames_written": 0,
            "queue": "waiting:caid",
        }
    )
    levels = {r.getMessage(): r.levelno for r in caplog.records}
    assert (
        levels[
            "tts_turns: listener p9 playback blocked for t1 "
            "(frames received 4, queued 4, written ?, queue ?)"
        ]
        == logging.WARNING
    )
    assert (
        levels[
            "tts_turns: listener p9 playback playing for t2 "
            "(frames received None, queued None, written ?, queue ?)"
        ]
        == logging.INFO
    )
    # TASK-3547: the page's own queue and speaker counts are in the line.
    assert (
        levels[
            "tts_turns: listener p9 playback queued for t3 "
            "(frames received 23, queued 23, written 0, queue waiting:caid)"
        ]
        == logging.WARNING
    )


# TASK-3504: desktop avatar window follows the bot the user is using.


def _follow_setup():
    driver._LISTENERS.clear()
    got: list[str] = []
    stage = driver._Listener(object(), "s", stage=True, bot_id="al", follow=got.append)
    page = driver._Listener(object(), "p", bot_id="nyx")
    driver._add_listener("u", "al", stage)
    driver._add_listener("u", "nyx", page)
    return page, got


def test_fresh_input_moves_window():
    page, got = _follow_setup()
    driver._follow_page("u", page, {"type": "active", "ago_ms": 200})
    driver._follow_page("u", page, {"type": "sent", "message_id": "m"})
    assert got == ["nyx", "nyx"]


def test_stale_input_and_other_users_ignored():
    page, got = _follow_setup()
    driver._follow_page("u", page, {"type": "active", "ago_ms": 600_000})
    driver._follow_page("other", page, {"type": "sent", "message_id": "m"})
    page.automated = True
    driver._follow_page("u", page, {"type": "sent", "message_id": "m"})
    assert got == []


@pytest.mark.asyncio
async def test_every_open_avatar_view_speaks() -> None:
    """TASK-3573: each avatar view reads its bot's replies, not just one."""
    (phone, phone_l), (viewer, viewer_l), (desktop, desktop_l) = pages(3)
    viewer_l.note_frame({"type": "avatar", "open": True})
    desktop_l.stage = True
    phone_l.note_frame({"type": "sent", "message_id": "m1"})
    await run_turn([phone, viewer, desktop], {"trigger_message_id": "m1"})
    assert spoke(viewer)
    assert spoke(desktop)
    assert not spoke(phone)


@pytest.mark.asyncio
async def test_closed_avatar_view_goes_back_to_normal_choice() -> None:
    (phone, phone_l), (viewer, viewer_l) = pages(2)
    viewer_l.note_frame({"type": "avatar", "open": True})
    viewer_l.note_frame({"type": "avatar", "open": False})
    phone_l.note_frame({"type": "sent", "message_id": "m1"})
    await run_turn([phone, viewer], {"trigger_message_id": "m1"})
    assert spoke(phone)
    assert not spoke(viewer)


@pytest.mark.asyncio
async def test_headless_avatar_view_never_takes_a_persons_reply() -> None:
    (phone, phone_l), (bot_tab, bot_l) = pages(2)
    bot_l.automated = True
    bot_l.note_frame({"type": "avatar", "open": True})
    phone_l.note_frame({"type": "sent", "message_id": "m1"})
    await run_turn([phone, bot_tab], {"trigger_message_id": "m1"})
    assert spoke(phone)
    assert spoke(bot_tab)


# TASK-3794: the avatar takes the voice only on the computer it runs on.

DESKTOP = Place(system="Windows", cores="32")
LAPTOP = Place(system="Mac", cores="8")
PHONE = Place(system="Android", cores="8")


async def _speakers_beside_avatar(
    page_place: Place, frame: dict[str, Any], trigger: str
) -> tuple[bool, bool]:
    (avatar, avatar_l), (page, page_l) = pages(2)
    avatar_l.stage = True
    avatar_l.place = DESKTOP
    page_l.place = page_place
    page_l.note_frame(frame)
    await run_turn([avatar, page], {"trigger_message_id": trigger})
    return spoke(avatar), spoke(page)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("place", "avatar_speaks"), [(DESKTOP, True), (LAPTOP, False), (PHONE, False)]
)
@pytest.mark.parametrize(
    ("frame", "trigger"),
    [
        ({"type": "sent", "message_id": "m1"}, "m1"),
        ({"type": "active", "ago_ms": 0}, "delivery-1"),
    ],
)
async def test_avatar_speaks_only_for_its_own_computer(
    place: Place, avatar_speaks: bool, frame: dict[str, Any], trigger: str
) -> None:
    spoken = await _speakers_beside_avatar(place, frame, trigger)
    assert spoken == (avatar_speaks, not avatar_speaks)


@pytest.mark.asyncio
async def test_avatar_alone_speaks() -> None:
    ((avatar, avatar_l),) = pages(1)
    avatar_l.stage = True
    avatar_l.place = DESKTOP
    await run_turn([avatar], {"trigger_message_id": "sent-from-a-silent-page"})
    assert spoke(avatar)


@pytest.mark.asyncio
async def test_avatar_on_another_computer_does_not_join_midway() -> None:
    (avatar, avatar_l), (_, page_l) = pages(2)
    avatar_l.stage = True
    avatar_l.place = DESKTOP
    page_l.place = LAPTOP
    page_l.note_frame({"type": "sent", "message_id": "m1"})
    speaker, _ = driver._speaker_for_turn("u", "b", "t", "m1")
    assert speaker is page_l
    assert not driver._may_join("u", "b", "t", avatar["websocket"])


def test_place_comes_from_the_connection() -> None:
    def ws(agent: str, address: str, cores: str = "") -> Any:
        return SimpleNamespace(
            headers={"user-agent": agent, "x-forwarded-for": address},
            query_params={"cores": cores} if cores else {},
        )

    windows = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"
    browser = place_of(ws(windows, "192.0.2.7, 10.0.0.1", "32"))
    assert browser == Place("Windows", "192.0.2.7", "32")
    assert browser.same_computer(place_of(ws(windows + " Edg/1", "192.0.2.7")))
    assert not browser.same_computer(place_of(ws(windows, "192.0.2.7", "12")))
    assert not browser.same_computer(place_of(ws(windows, "198.51.100.4", "32")))
    phone = place_of(ws("Mozilla/5.0 (Linux; Android 16; X)", "192.0.2.7"))
    assert phone.system == "Android"
    assert place_of(object()).same_computer(phone)
