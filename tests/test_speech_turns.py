"""TASK-4109: the windows of one computer read replies aloud one at a time."""

import asyncio
from typing import Any

import pytest

from bawthub import call_windows as cw
from bawthub import speech_turns
from bawthub.page_place import Place

pytestmark = pytest.mark.anyio


@pytest.fixture
def anyio_backend():
    return "asyncio"


PC = Place("Windows", "10.0.0.1", "16")
PHONE = Place("Android", "10.0.0.1", "8")


class Window(cw.Page):
    def __init__(self, page_id: str, avatar: bool = False, place: Place = PC) -> None:
        self.frames: list[dict[str, Any]] = []
        super().__init__(
            user_id="user-a",
            place=place,
            send=self.frames.append,
            avatar=avatar,
            page_id=page_id,
        )

    def may_speak(self, reply: str) -> bool:
        return {"type": "speak", "reply": reply} in self.frames


def _open(*windows: Window) -> cw.CallWindows:
    hub = cw.CallWindows()
    for window in windows:
        hub.join(window)
    return hub


def _ask(hub: cw.CallWindows, window: Window, reply: str, read_aloud: bool = False):
    hub.receive(window, {"type": "speak", "reply": reply, "read_aloud": read_aloud})


def _done(hub: cw.CallWindows, window: Window):
    hub.receive(window, {"type": "spoken"})


async def test_a_reply_waits_for_the_one_playing_in_the_other_window():
    browser, avatar = Window("b"), Window("a", avatar=True)
    hub = _open(browser, avatar)
    _ask(hub, avatar, "a1")
    _ask(hub, browser, "b1")
    assert avatar.may_speak("a1") and not browser.may_speak("b1")
    _done(hub, avatar)
    assert browser.may_speak("b1")
    _ask(hub, avatar, "a2")
    assert not avatar.may_speak("a2"), "a reply already playing finishes first"
    _done(hub, browser)
    assert avatar.may_speak("a2")


async def test_the_avatar_goes_before_a_browser_that_waited_longer():
    browser, tab, avatar = Window("b"), Window("t"), Window("a", avatar=True)
    hub = _open(browser, tab, avatar)
    _ask(hub, tab, "t1")
    _ask(hub, browser, "b1")
    _ask(hub, avatar, "a1")
    _ask(hub, tab, "t2")  # its next reply gives the turn up and lines up again
    assert avatar.may_speak("a1") and not browser.may_speak("b1")
    _done(hub, avatar)
    assert browser.may_speak("b1") and not tab.may_speak("t2")
    _done(hub, browser)
    assert tab.may_speak("t2")


async def test_another_computer_is_not_held_up():
    avatar, phone = Window("a", avatar=True), Window("p", place=PHONE)
    hub = _open(avatar, phone)
    _ask(hub, avatar, "a1")
    _ask(hub, phone, "p1")
    assert phone.may_speak("p1")


async def test_two_views_of_one_bot_read_the_same_reply_together():
    avatar, viewer = Window("a", avatar=True), Window("v")
    hub = _open(avatar, viewer)
    _ask(hub, avatar, "bot|t1")
    _ask(hub, viewer, "bot|t1")
    assert avatar.may_speak("bot|t1") and viewer.may_speak("bot|t1")


async def test_read_aloud_stops_the_other_window_then_starts():
    browser, avatar = Window("b"), Window("a", avatar=True)
    hub = _open(browser, avatar)
    _ask(hub, avatar, "read-aloud#1", read_aloud=True)
    _ask(hub, browser, "read-aloud#1", read_aloud=True)
    assert avatar.frames[-1] == {"type": "hush"}
    assert not browser.may_speak("read-aloud#1"), "not before the other has stopped"
    _done(hub, avatar)
    assert browser.may_speak("read-aloud#1")


async def test_a_window_that_closes_mid_reply_frees_the_turn(
    monkeypatch: pytest.MonkeyPatch,
):
    monkeypatch.setattr(speech_turns, "AWAY_S", 0.01)
    browser, avatar = Window("b"), Window("a", avatar=True)
    hub = _open(browser, avatar)
    _ask(hub, avatar, "a1")
    _ask(hub, browser, "b1")
    hub.leave(avatar)
    await asyncio.sleep(0.05)
    assert browser.may_speak("b1")


@pytest.mark.parametrize("avatar", [True, False])
async def test_a_window_that_stops_answering_frees_the_turn(avatar: bool):
    stuck, browser = Window("s", avatar=avatar), Window("b")
    hub = _open(stuck, browser)
    _ask(hub, stuck, "s1")
    _ask(hub, browser, "b1")
    hub.drop_silent(stuck, stuck.heard_at + cw.SILENCE_S - 0.1)
    assert not browser.may_speak("b1")
    hub.drop_silent(stuck, stuck.heard_at + cw.SILENCE_S)
    assert browser.may_speak("b1")


async def test_a_dropped_connection_keeps_its_turn_until_it_is_back():
    browser, avatar = Window("b"), Window("a", avatar=True)
    hub = _open(browser, avatar)
    _ask(hub, browser, "b1")
    _ask(hub, avatar, "a1")
    hub.leave(browser)
    assert not avatar.may_speak("a1"), "it is still playing"
    back = Window("b")
    hub.join(back)
    _ask(hub, back, "b1")
    assert back.may_speak("b1") and not avatar.may_speak("a1")
    _done(hub, back)
    assert avatar.may_speak("a1")


async def test_a_window_that_leaves_while_waiting_gets_no_turn():
    browser, avatar = Window("b"), Window("a", avatar=True)
    hub = _open(browser, avatar)
    _ask(hub, browser, "b1")
    _ask(hub, avatar, "a1")
    hub.leave(avatar)
    _done(hub, browser)
    assert hub.speech.turns == [] and not avatar.may_speak("a1")
