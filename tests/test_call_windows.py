"""TASK-3794: the avatar window and the browser share one call."""

import asyncio
import math
from typing import Any

import pytest

from bawthub import call_windows as cw
from bawthub.page_place import Place
from bawthub.voice_sessions import voice_sessions

pytestmark = pytest.mark.anyio


@pytest.fixture
def anyio_backend():
    return "asyncio"


PC = Place("pc-browser")
LAPTOP = Place("laptop-browser")
# A page from before browsers sent their id.
UNKNOWN = Place()


class FakePage(cw.Page):
    """Plays a real window: it only runs what it is told to, and records frames."""

    def __init__(
        self, place: Place = PC, avatar: bool = False, user: str = "user-a"
    ) -> None:
        self.frames: list[dict[str, Any]] = []
        self.cut = False
        super().__init__(
            user_id=user,
            place=place,
            send=self.frames.append,
            close=lambda: setattr(self, "cut", True),
            avatar=avatar,
        )

    def got(self, kind: str):
        return [f for f in self.frames if f["type"] == kind]

    def last(self):
        return self.frames[-1]


@pytest.fixture
def short_waits(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(cw, "START_S", 0.02)
    monkeypatch.setattr(cw, "STOP_S", 0.02)
    monkeypatch.setattr(cw, "BROWSER_GONE_S", 0.02)
    monkeypatch.setattr(cw, "AWAY_CHECK_S", 0.01)


def _open(*pages: FakePage):
    hub = cw.CallWindows()
    for page in pages:
        hub.join(page)
    return hub


def _call_in_avatar():
    browser, avatar = FakePage(), FakePage(avatar=True)
    hub = _open(browser, avatar)
    hub.receive(browser, {"type": "start", "bot_id": "bot-a"})
    hub.receive(avatar, {"type": "running", "bot_id": "bot-a", "state": {"n": 1}})
    return hub, browser, avatar


async def test_start_in_the_browser_runs_in_the_open_avatar():
    browser, avatar = FakePage(), FakePage(avatar=True)
    hub = _open(browser, avatar)
    hub.receive(
        browser, {"type": "start", "bot_id": "bot-a", "settings": {"speechRate": 1.3}}
    )
    [run] = avatar.got("run")
    assert run["bot_id"] == "bot-a" and run["settings"] == {"speechRate": 1.3}
    assert not browser.got("run")
    hub.receive(avatar, {"type": "running", "bot_id": "bot-a"})
    assert browser.last()["running"] is True


async def test_the_avatar_follows_the_bot_in_use():
    browser, avatar, theirs = (
        FakePage(),
        FakePage(avatar=True),
        FakePage(avatar=True, user="user-b"),
    )
    hub = _open(browser, avatar, theirs)
    hub.receive(browser, {"type": "using", "bot_id": "bot-b"})
    assert avatar.got("follow") == [{"type": "follow", "bot_id": "bot-b"}]
    browser.automated = True
    hub.receive(browser, {"type": "using", "bot_id": "bot-c"})
    hub.receive(avatar, {"type": "using", "bot_id": "bot-c"})
    assert len(avatar.got("follow")) == 1
    assert not theirs.frames and not browser.frames


async def test_without_an_avatar_the_page_runs_its_own_call():
    browser = FakePage()
    hub = _open(browser)
    hub.receive(browser, {"type": "start", "bot_id": "bot-a"})
    assert len(browser.got("run")) == 1


async def test_a_page_that_sends_no_browser_id_keeps_its_call(short_waits: None):
    page = FakePage(UNKNOWN)
    page.page_id = "page-1"
    hub = _open(page)
    hub.receive(page, {"type": "start", "bot_id": "bot-a"})
    hub.receive(page, {"type": "running", "bot_id": "bot-a"})
    await asyncio.sleep(0.05)
    assert not page.got("stop") and not page.cut
    assert len(hub.calls) == 1

    back = FakePage(UNKNOWN)
    back.page_id = "page-1"
    hub.join(back)
    hub.receive(back, {"type": "running", "bot_id": "bot-a"})
    hub.receive(back, {"type": "ended"})
    assert hub.calls == []


@pytest.mark.parametrize("place", [LAPTOP, UNKNOWN])
async def test_an_avatar_on_another_computer_is_left_alone(place: Place):
    away, avatar = FakePage(place), FakePage(avatar=True)
    hub = _open(away, avatar)
    hub.receive(away, {"type": "running", "bot_id": "bot-a"})
    assert avatar.frames == [] and not away.got("release")


async def test_another_users_avatar_is_left_alone():
    browser, avatar = FakePage(), FakePage(avatar=True, user="user-b")
    hub = _open(browser, avatar)
    hub.receive(browser, {"type": "running", "bot_id": "bot-a"})
    assert avatar.frames == []


async def test_avatar_opened_mid_call_starts_only_after_the_browser_let_go():
    browser = FakePage()
    hub = _open(browser)
    hub.receive(browser, {"type": "running", "bot_id": "bot-a"})
    avatar = FakePage(avatar=True)
    hub.join(avatar)
    assert browser.last() == {"type": "release"}
    assert avatar.frames == []
    state = {"callDuration": 42, "isMuted": True}
    hub.receive(browser, {"type": "released", "state": state})
    [run] = avatar.got("run")
    assert run["state"] == state


async def test_avatar_that_closes_before_the_move_leaves_the_call_where_it_is():
    browser, avatar = FakePage(), FakePage(avatar=True)
    hub = _open(browser)
    hub.receive(browser, {"type": "running", "bot_id": "bot-a"})
    hub.join(avatar)
    hub.leave(avatar)
    assert browser.last() == {"type": "keep"}
    hub.join(FakePage(avatar=True))
    assert browser.last() == {"type": "release"}


async def test_let_go_just_as_the_avatar_closed_comes_straight_back():
    browser, avatar = FakePage(), FakePage(avatar=True)
    hub = _open(browser)
    hub.receive(browser, {"type": "running", "bot_id": "bot-a"})
    hub.join(avatar)
    hub.leave(avatar)
    hub.receive(browser, {"type": "released"})
    assert browser.last()["type"] == "run"


async def test_closing_the_avatar_gives_the_call_back():
    hub, browser, avatar = _call_in_avatar()
    hub.leave(avatar)
    [run] = browser.got("run")
    assert run["bot_id"] == "bot-a" and run["state"] == {"n": 1}


async def test_the_call_goes_back_to_the_tab_it_was_started_from():
    first, second, avatar = FakePage(), FakePage(), FakePage(avatar=True)
    hub = _open(first, second, avatar)
    hub.receive(first, {"type": "start", "bot_id": "bot-a"})
    hub.leave(avatar)
    assert first.got("run") and not second.got("run")


async def test_a_frozen_avatar_is_cut_off_and_the_browser_takes_over():
    hub, browser, avatar = _call_in_avatar()
    avatar.heard_at = 100.0
    assert not hub.drop_silent(avatar, 100.0 + cw.SILENCE_S - 0.1)
    assert hub.drop_silent(avatar, 100.0 + cw.SILENCE_S)
    assert avatar.cut and browser.got("run")


async def test_an_avatar_that_cannot_open_the_mic_hands_back_with_a_reason():
    browser, avatar = FakePage(), FakePage(avatar=True)
    hub = _open(browser, avatar)
    hub.receive(browser, {"type": "start", "bot_id": "bot-a"})
    hub.receive(avatar, {"type": "failed"})
    [run] = browser.got("run")
    assert run["notice"] == cw.AVATAR_REFUSED
    hub.receive(browser, {"type": "running", "bot_id": "bot-a"})
    assert not browser.got("release"), "it must not bounce back to the same window"


async def test_an_avatar_that_never_starts_must_stop_before_the_browser_runs(
    short_waits: None,
):
    browser, avatar = FakePage(), FakePage(avatar=True)
    now = asyncio.get_running_loop().time
    seen: list[tuple[str, float]] = []
    browser_runs = asyncio.Event()

    def to_avatar(frame: cw.Frame) -> None:
        seen.append((f"avatar {frame['type']}", now()))

    def to_browser(frame: cw.Frame) -> None:
        if frame["type"] == "run":
            seen.append(("browser run", now()))
            browser_runs.set()

    avatar.send, browser.send = to_avatar, to_browser
    avatar.close = lambda: seen.append(("avatar cut", now()))
    hub = _open(browser, avatar)
    hub.receive(browser, {"type": "start", "bot_id": "bot-a"})
    await asyncio.wait_for(browser_runs.wait(), 5)
    steps, times = zip(*seen, strict=True)
    assert steps == ("avatar run", "avatar stop", "avatar cut", "browser run")
    assert times[2] - times[1] > cw.STOP_S / 2, "it gets time to stop by itself"


async def test_buttons_reach_the_window_running_the_call_and_its_state_comes_back():
    hub, browser, avatar = _call_in_avatar()
    mute = {"type": "command", "name": "mute", "value": True}
    hub.receive(browser, mute)
    assert avatar.last() == mute
    hub.receive(avatar, {"type": "state", "state": {"isMuted": True}})
    assert browser.last() == {"type": "state", "state": {"isMuted": True}}
    late = FakePage()
    hub.join(late)
    assert late.last()["state"] == {"n": 1, "isMuted": True}
    hub.receive(avatar, {"type": "ended", "message": None})
    assert browser.last()["type"] == late.last()["type"] == "idle"
    assert hub.calls == []


async def test_hanging_up_before_it_connected_stops_the_avatar():
    browser, avatar = FakePage(), FakePage(avatar=True)
    hub = _open(browser, avatar)
    hub.receive(browser, {"type": "start", "bot_id": "bot-a"})
    hub.receive(browser, {"type": "command", "name": "hang_up"})
    assert avatar.last() == {"type": "stop"} and browser.last()["type"] == "idle"
    hub.receive(avatar, {"type": "running", "bot_id": "bot-a"})
    assert avatar.last() == {"type": "stop"} and hub.calls == []


async def test_two_tabs_never_both_run_a_call():
    first, second = FakePage(), FakePage()
    hub = _open(first, second)
    hub.receive(first, {"type": "running", "bot_id": "bot-a"})
    hub.receive(second, {"type": "running", "bot_id": "bot-b"})
    assert second.got("stop") and not first.got("stop")
    assert second.last()["bot_id"] == "bot-a"


async def test_a_browser_reload_keeps_the_avatars_call_but_closing_it_ends_the_call(
    short_waits: None,
):
    hub, browser, avatar = _call_in_avatar()
    hub.leave(browser)
    back = FakePage()
    hub.join(back)
    await asyncio.sleep(0.03)
    assert back.last()["type"] == "call" and not avatar.got("stop")
    hub.leave(back)
    await asyncio.sleep(0.03)
    assert avatar.last() == {"type": "stop"} and hub.calls == []


def _named(page_id: str) -> FakePage:
    page = FakePage()
    page.page_id = page_id
    return page


async def _realtime(page_id: str) -> str:
    task = asyncio.current_task()
    assert task is not None
    return voice_sessions.connect(task, page_id=page_id)


async def test_a_browser_cut_off_mid_call_keeps_it_so_no_second_mic_opens(
    short_waits: None,
):
    browser, tab, avatar = _named("p1"), _named("p2"), FakePage(avatar=True)
    connection = await _realtime("p1")
    hub = _open(browser, tab)
    hub.receive(browser, {"type": "running", "bot_id": "bot-a"})
    hub.leave(browser)
    hub.join(avatar)
    hub.receive(tab, {"type": "start", "bot_id": "bot-b"})
    await asyncio.sleep(0.05)
    assert not avatar.got("run") and not tab.got("run")
    assert tab.last()["bot_id"] == "bot-a", "it shows the call that is still on"

    hub.receive(tab, {"type": "command", "name": "mute", "value": True})
    back = _named("p1")
    hub.join(back)
    assert back.got("command") and not back.got("call")
    hub.receive(back, {"type": "running", "bot_id": "bot-a"})
    assert not back.got("stop") and len(back.got("release")) == 1
    hub.receive(back, {"type": "released"})
    assert len(avatar.got("run")) == 1
    voice_sessions.disconnect(connection)


async def test_a_cut_off_browser_that_hung_up_frees_the_call(short_waits: None):
    browser, tab = _named("p1"), _named("p2")
    connection = await _realtime("p1")
    hub = _open(browser, tab)
    hub.receive(browser, {"type": "running", "bot_id": "bot-a"})
    hub.leave(browser)
    voice_sessions.disconnect(connection)
    await asyncio.sleep(0.05)
    assert hub.calls == [] and tab.last()["type"] == "idle"


async def test_a_browser_cut_off_while_starting_keeps_its_turn(short_waits: None):
    browser, tab, avatar = _named("p1"), _named("p2"), FakePage(avatar=True)
    hub = _open(browser, tab)
    hub.receive(browser, {"type": "start", "bot_id": "bot-a"})
    hub.leave(browser)
    hub.join(avatar)
    hub.receive(tab, {"type": "command", "name": "hang_up"})
    hub.receive(tab, {"type": "start", "bot_id": "bot-b"})
    assert not avatar.got("run") and not tab.got("run")
    back = _named("p1")
    hub.join(back)
    assert back.got("stop")
    hub.receive(back, {"type": "failed"})
    assert hub.calls == []


async def test_a_call_cut_off_before_it_dialed_keeps_its_turn(short_waits: None):
    browser, tab = _named("p1"), _named("p2")
    hub = _open(browser, tab)
    hub.receive(browser, {"type": "running", "bot_id": "bot-a"})
    hub.leave(browser)
    hub.receive(tab, {"type": "start", "bot_id": "bot-b"})
    assert len(hub.calls) == 1 and not tab.got("run")
    await asyncio.sleep(0.05)
    assert hub.calls == [], "it gave up by itself before then"


async def test_hanging_up_while_cut_off_frees_the_call_on_return():
    browser, tab = _named("p1"), _named("p2")
    connection = await _realtime("p1")
    hub = _open(browser, tab)
    hub.receive(browser, {"type": "running", "bot_id": "bot-a"})
    hub.leave(browser)
    voice_sessions.disconnect(connection)
    back = _named("p1")
    hub.join(back)
    hub.receive(back, {"type": "failed"})
    assert hub.calls == [] and tab.last()["type"] == "idle"


async def test_a_page_that_reconnects_before_its_old_connection_is_noticed():
    browser = _named("p1")
    connection = await _realtime("p1")
    hub = _open(browser)
    hub.receive(browser, {"type": "running", "bot_id": "bot-a"})
    back = _named("p1")
    hub.join(back)
    hub.receive(back, {"type": "running", "bot_id": "bot-a"})
    assert browser.cut and hub.pages == [back] and not back.got("stop")
    voice_sessions.disconnect(connection)


def test_the_socket_moves_a_call_between_two_windows():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    app = FastAPI()
    app.include_router(cw.router)
    agent = {"user-agent": "Windows"}
    url = "/v1/calls/windows?user_id=user-a&browser=pc-browser"

    def next_of(ws: Any, kind: str):
        while (frame := ws.receive_json())["type"] != kind:
            pass
        return frame

    with (
        TestClient(app) as client,
        client.websocket_connect(url, headers=agent) as browser,
    ):
        browser.send_json({"type": "running", "bot_id": "bot-a"})
        with client.websocket_connect(url + "&stage=1", headers=agent) as avatar:
            next_of(browser, "release")
            browser.send_json({"type": "released", "state": {"callDuration": 7}})
            assert next_of(avatar, "run")["state"] == {"callDuration": 7}
            avatar.send_json({"type": "running", "bot_id": "bot-a"})
            while not next_of(browser, "call")["running"]:
                pass
        assert next_of(browser, "run")["bot_id"] == "bot-a"
        browser.send_json({"type": "running", "bot_id": "bot-a"})
        browser.send_json({"type": "ended"})
    assert cw.call_windows.pages == [] and cw.call_windows.calls == []


# TASK-4667: an avatar shares a browser's call once both saw the same mouse move.


def _moves(start: float = 1_000.0, zoom: float = 1.0, left: float = 0.0):
    """A second of mouse movement along a curve, every 20 ms."""
    return [
        [start + t, left + zoom * t * 0.4, zoom * 200 * math.sin(t / 300)]
        for t in range(0, 1_000, 20)
    ]


def _window(browser: str, avatar: bool = False) -> FakePage:
    return FakePage(Place(browser), avatar=avatar)


def _move_mouse(hub: cw.CallWindows, browser: FakePage, points: Any, **screens: Any):
    """The mouse moves over ``browser``; each avatar reports its own screen."""
    hub.receive(browser, {"type": "moving"})
    hub.receive(browser, {"type": "trail", "points": points})
    for page in tuple(hub.pages):
        if page.avatar and page.got("track"):  # type: ignore[attr-defined]
            hub.receive(page, {"type": "trail", "points": screens[page.place.browser]})


async def test_a_call_stays_on_its_computer_beside_a_strange_avatar():
    """Two alike computers behind one proxy: nothing else tells them apart."""
    browser, avatar = _window("strange-1"), _window("strange-2", avatar=True)
    hub = _open(avatar, browser)
    assert browser.got("locate")
    _move_mouse(hub, browser, _moves(), **{"strange-2": [[1_000, 5, 5], [2_000, 5, 5]]})
    hub.receive(browser, {"type": "start", "bot_id": "bot-a"})
    assert browser.got("run") and not avatar.got("run")


async def test_the_avatar_that_saw_the_mouse_gets_the_call():
    browser = _window("home-1")
    beside, away = _window("home-2", avatar=True), _window("home-3", avatar=True)
    hub = _open(browser, away, beside)
    _move_mouse(
        hub,
        browser,
        _moves(),
        **{
            "home-2": _moves(start=990, zoom=1.5, left=640),
            "home-3": [[t, -y, x] for t, x, y in _moves()],
        },
    )
    hub.receive(browser, {"type": "start", "bot_id": "bot-a"})
    assert beside.got("run") and not away.got("run") and not browser.got("run")
    hub.receive(browser, {"type": "moving"})
    assert browser.last() == {"type": "located"}
    # A reload is the same browser on the same computer.
    hub.leave(browser)
    again = _window("home-1")
    hub.join(again)
    assert again.last()["type"] == "call" and not again.got("locate")


async def test_a_call_already_running_moves_once_the_avatar_is_placed():
    browser, avatar = _window("late-1"), _window("late-2", avatar=True)
    hub = _open(browser, avatar)
    hub.receive(browser, {"type": "running", "bot_id": "bot-a"})
    assert not browser.got("release")
    _move_mouse(hub, browser, _moves(), **{"late-2": _moves()})
    assert browser.last() == {"type": "release"}


@pytest.mark.parametrize(
    "screen",
    [
        [],
        "nonsense",
        [[float("nan"), 1, 2]],
        _moves(start=60_000),  # the same path at another time
        [[t, 1_000 - x, y] for t, x, y in _moves()],
        [[t, x / 20, y / 20] for t, x, y in _moves()],  # hardly moved
    ],
)
async def test_other_movement_proves_nothing(screen: Any):
    browser, avatar = _window("other-1"), _window("other-2", avatar=True)
    hub = _open(browser, avatar)
    _move_mouse(hub, browser, _moves(), **{"other-2": screen})
    assert not browser.beside(avatar)


async def test_a_page_that_sends_no_id_is_never_placed():
    browser, avatar = FakePage(UNKNOWN), _window("old-2", avatar=True)
    hub = _open(browser, avatar)
    assert not browser.frames
    hub.receive(browser, {"type": "start", "bot_id": "bot-a"})
    assert browser.got("run") and not avatar.got("run")
