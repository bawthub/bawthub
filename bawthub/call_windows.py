"""ws /v1/calls/windows: one call shared by the windows of one computer.

The desktop avatar and the browser are separate programs, so neither can see
the other's call (TASK-3794). Every open page connects here, and this decides
which single window runs the call: the avatar whenever it is open, else the
browser. The running window owns the microphone, the voice and the realtime
socket; the others show its state and send it their button presses.

A move never overlaps. The window giving the call up reports that its
microphone and sound are off before the other one is told to start, and an
avatar that stops answering hangs up by itself before the browser is told to
take over (``CLIENT_SILENCE_S`` in callWindowLink.ts is shorter than
``SILENCE_S`` here). A moved call is a new realtime session in the same bot
thread, so nothing is redialled by hand and the conversation carries on.

A browser that loses only this connection still has its microphone open. Its
call stays its own while its realtime socket lives, so no other window can
start one before it is back. One cut off before that socket opened gives up its
start by itself (``CUT_OFF_MS`` in callWindowLink.ts) before ``START_S`` ends
the hold here.

A window is on this computer only once that is proven (TASK-4667): when the
mouse moves over a browser page with no avatar known to be beside it, the
user's avatars report where the mouse is on their own screens for a moment, and
the one that saw the same movement is on the browser's computer. Until then a
call stays in the browser it was started from.

The same connection gives the windows turns to read replies aloud, one at a
time per computer (speech_turns.py).

Process-local, like the call registry it sits beside (voice_sessions.py).
"""

import asyncio
import contextlib
import json
import logging
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

from fastapi import APIRouter, WebSocket, WebSocketDisconnect, status

from bawthub.page_place import (
    Place,
    Point,
    join_computer,
    place_of,
    same_mouse,
    trail_of,
)
from bawthub.speech_turns import SpeechTurns
from bawthub.voice_sessions import voice_sessions

logger = logging.getLogger(__name__)
router = APIRouter()

PING_S = 2.0
# An avatar silent this long is gone; it has hung up by itself before then.
SILENCE_S = 6.0
# Long enough to answer a microphone prompt.
START_S = 15.0
# After a window that never started is told to stop, before it is cut off.
STOP_S = 3.0
# The last browser page closed: long enough for a reload to come back.
BROWSER_GONE_S = 10.0
# How often to look whether a browser that dropped off is still in its call.
AWAY_CHECK_S = 1.0

AVATAR_REFUSED = (
    "The avatar window couldn't start the call, so it's running here. "
    "Allow the microphone in the avatar window to have it there."
)

Frame = dict[str, Any]


@dataclass(eq=False)
class Page:
    """One open page. ``close`` cuts its connection, which makes it hang up."""

    user_id: str
    place: Place
    send: Callable[[Frame], None]
    close: Callable[[], None] = lambda: None
    avatar: bool = False
    automated: bool = False
    label: str = field(default_factory=lambda: uuid.uuid4().hex[:8])
    # The page's own name, the same on its realtime socket and after a reconnect.
    page_id: str = ""
    heard_at: float = 0.0
    # Its latest second of mouse movement, to find the avatar beside it.
    trail: list[Point] = field(default_factory=list)

    def returns_as(self, other: "Page") -> bool:
        """``other`` is this same page on a new connection."""
        return bool(self.page_id) and (
            self.user_id == other.user_id
            and self.page_id == other.page_id
            and self.avatar == other.avatar
        )

    def beside(self, other: "Page") -> bool:
        # A page loaded before browsers sent an id is still beside itself.
        if self is other or self.returns_as(other):
            return True
        return (
            self.user_id == other.user_id
            and self.automated == other.automated
            and self.place.same_computer(other.place)
        )


@dataclass(eq=False)
class Call:
    bot_id: str
    origin: Page  # the browser page it was started from, for giving it back
    holder: Page
    settings: Frame = field(default_factory=dict)
    state: Frame = field(default_factory=dict)
    running: bool = False
    releasing: bool = False
    # Its browser dropped off but may still be in the call. Holds what the
    # other windows sent it meanwhile, for when it is back.
    away: list[Frame] | None = None
    # The holder's realtime socket was seen, so its end is the call's end.
    dialed: bool = False
    # A call that had not dialed yet has until then to do it.
    away_until: float = 0.0
    refused: set[Page] = field(default_factory=set)
    timer: asyncio.TimerHandle | None = None
    orphan_timer: asyncio.TimerHandle | None = None


class CallWindows:
    def __init__(self) -> None:
        self.pages: list[Page] = []
        self.calls: list[Call] = []
        self.speech = SpeechTurns()

    # -- who is where ------------------------------------------------------

    def _beside(self, page: Page) -> list[Page]:
        return [other for other in self.pages if other.beside(page)]

    def _call_for(self, page: Page) -> Call | None:
        return next((c for c in self.calls if c.origin.beside(page)), None)

    def _avatar_for(self, page: Page, refused: set[Page] | None = None) -> Page | None:
        return next(
            (
                other
                for other in self._beside(page)
                if other.avatar and other not in (refused or ())
            ),
            None,
        )

    def _browser_for(self, call: Call) -> Page | None:
        """The page that gets the call back: where it was started, else the newest."""
        if call.origin in self.pages and call.origin not in call.refused:
            return call.origin
        browsers = [
            page
            for page in self._beside(call.origin)
            if not page.avatar and page not in call.refused
        ]
        return browsers[-1] if browsers else None

    def _tell_others(self, call: Call, frame: Frame) -> None:
        for page in self._beside(call.origin):
            if page is not call.holder:
                page.send(frame)

    def _call_frame(self, call: Call) -> Frame:
        return {
            "type": "call",
            "bot_id": call.bot_id,
            "running": call.running,
            "state": call.state,
        }

    # -- which avatar is on a browser's computer ---------------------------

    def _unplaced_avatars(self, page: Page) -> list[Page]:
        """The avatars that could be on this browser's computer; none once one
        is known to be."""
        if page.avatar or not page.place.browser or self._avatar_for(page):
            return []
        return [
            other
            for other in self.pages
            if other.avatar
            and other.place.browser
            and other.user_id == page.user_id
            and other.automated == page.automated
        ]

    def _look_for_avatar(self, page: Page) -> None:
        if self._unplaced_avatars(page):
            page.send({"type": "locate"})

    def _compare_mouse(self, page: Page) -> None:
        browsers = [p for p in self.pages if not p.avatar] if page.avatar else [page]
        for browser in browsers:
            for avatar in self._unplaced_avatars(browser):
                if (not page.avatar or avatar is page) and same_mouse(
                    browser.trail, avatar.trail
                ):
                    self._place_beside(browser, avatar)
                    break

    def _place_beside(self, browser: Page, avatar: Page) -> None:
        call, other = self._call_for(browser), self._call_for(avatar)
        if call is not None and other is not None:
            return  # two calls can't become one; the next movement asks again
        join_computer(browser.place, avatar.place)
        logger.info(
            "call windows: browser %s is on avatar %s's computer",
            browser.label,
            avatar.label,
        )
        if call is not None:
            self._prefer_avatar(call)
        elif other is not None:
            browser.send(self._call_frame(other))

    # -- pages come and go -------------------------------------------------

    def join(self, page: Page) -> None:
        for old in [p for p in self.pages if p.returns_as(page)]:
            old.close()  # its connection died without a word
            self.leave(old)
        self.pages.append(page)
        self.speech.back(page)
        self._welcome_back(page)
        for other in self.pages if page.avatar else [page]:
            self._look_for_avatar(other)
        call = self._call_for(page)
        if not page.avatar:
            if call is not None:
                self._cancel_orphan(call)
                if call.holder is not page:
                    page.send(self._call_frame(call))
            return
        if call is not None:
            self._prefer_avatar(call)

    def leave(self, page: Page) -> None:
        if page not in self.pages:
            return
        self.pages.remove(page)
        self.speech.left(page)
        for call in tuple(self.calls):
            if call.holder is page:
                if page.avatar:
                    self._hand_to(call, self._browser_for(call))
                else:
                    self._hold(call)
            elif not call.origin.beside(page):
                continue
            elif not page.avatar:
                self._watch_orphan(call)
            elif call.releasing and not self._avatar_for(call.origin, call.refused):
                call.releasing = False
                call.holder.send({"type": "keep"})

    def _hold(self, call: Call) -> None:
        """Keep a browser's call its own until its microphone is surely off."""
        call.releasing = False
        call.away = []
        call.away_until = asyncio.get_running_loop().time() + START_S
        self._check_away(call, call.holder)

    def _check_away(self, call: Call, page: Page) -> None:
        if call not in self.calls or call.away is None or call.holder is not page:
            return
        in_call = self._dialed(call)
        starting = (
            not call.dialed and asyncio.get_running_loop().time() < call.away_until
        )
        if in_call or starting:
            self._arm(call, AWAY_CHECK_S, self._check_away)
        else:
            self._end(call)  # its tab closed, as on any call

    def _dialed(self, call: Call) -> bool:
        in_call = voice_sessions.page_in_call(call.holder.page_id)
        call.dialed = call.dialed or in_call
        return in_call

    def _welcome_back(self, page: Page) -> None:
        for call in self.calls:
            if call.origin.returns_as(page):
                call.origin = page
            if call.away is None or not call.holder.returns_as(page):
                continue
            missed, call.away = call.away, None
            call.holder = page
            self._disarm(call)
            if not call.running:
                self._arm(call, START_S, self._start_timed_out)
            for frame in missed:
                page.send(frame)

    def _to_holder(self, call: Call, frame: Frame) -> None:
        if call.away is not None:
            call.away.append(frame)
        else:
            call.holder.send(frame)

    def _watch_orphan(self, call: Call) -> None:
        """No page left with a hang-up button: end the call unless one returns."""
        if any(not page.avatar for page in self._beside(call.origin)):
            return
        self._cancel_orphan(call)
        call.orphan_timer = asyncio.get_running_loop().call_later(
            BROWSER_GONE_S, self._orphaned, call
        )

    def _cancel_orphan(self, call: Call) -> None:
        if call.orphan_timer is not None:
            call.orphan_timer.cancel()
            call.orphan_timer = None

    def _orphaned(self, call: Call) -> None:
        if call in self.calls:
            call.holder.send({"type": "stop"})
            self._end(call)

    # -- moving the call ---------------------------------------------------

    def _hand_to(self, call: Call, page: Page | None, notice: str | None = None):
        if page is None:
            self._end(call, notice)
            return
        call.holder = page
        call.running = call.releasing = call.dialed = False
        logger.info(
            "call windows: call with %s goes to %s %s",
            call.bot_id,
            "avatar" if page.avatar else "browser",
            page.label,
        )
        page.send(
            {
                "type": "run",
                "bot_id": call.bot_id,
                "settings": call.settings,
                "state": call.state,
                "notice": notice,
            }
        )
        self._tell_others(call, self._call_frame(call))
        self._arm(call, START_S, self._start_timed_out)

    def _arm(self, call: Call, delay: float, then: Callable[[Call, Page], None]):
        self._disarm(call)
        call.timer = asyncio.get_running_loop().call_later(
            delay, then, call, call.holder
        )

    def _disarm(self, call: Call) -> None:
        if call.timer is not None:
            call.timer.cancel()
            call.timer = None

    def _start_timed_out(self, call: Call, page: Page) -> None:
        if call not in self.calls or call.holder is not page or call.running:
            return
        # Its microphone may be about to open: wait for its word that it stopped.
        page.send({"type": "stop"})
        self._arm(call, STOP_S, self._stop_timed_out)

    def _stop_timed_out(self, call: Call, page: Page) -> None:
        if call in self.calls and call.holder is page and not call.running:
            page.close()
            self.leave(page)

    def _prefer_avatar(self, call: Call) -> None:
        if call.holder.avatar or not call.running or call.releasing:
            return
        if call.away is not None:
            return
        if self._avatar_for(call.origin, call.refused) is not None:
            call.releasing = True
            call.holder.send({"type": "release"})

    def _end(self, call: Call, message: str | None = None) -> None:
        self._disarm(call)
        self._cancel_orphan(call)
        self.calls.remove(call)
        self._tell_others(call, {"type": "idle", "message": message})

    def follow(self, user_id: str, bot_id: str) -> None:
        """Show the bot the user is chatting with in their avatar windows
        (TASK-3504); a window already showing it does nothing."""
        if not bot_id:
            return
        for page in self.pages:
            if page.avatar and page.user_id == user_id:
                page.send({"type": "follow", "bot_id": bot_id})

    def call_changed_bot(self, page_id: str, bot_id: str) -> None:
        """TASK-4241: the call ``page_id`` runs is another bot's now."""
        for call in self.calls:
            if page_id and call.holder.page_id == page_id:
                call.bot_id = bot_id
                self._tell_others(call, {**self._call_frame(call), "moved": True})

    # -- frames ------------------------------------------------------------

    def receive(self, page: Page, msg: Frame) -> None:
        kind = msg.get("type")
        if kind == "using":
            if not page.avatar and not page.automated:
                self.follow(page.user_id, str(msg.get("bot_id") or ""))
            return
        if kind == "speak":
            reply = str(msg.get("reply") or "")
            if reply:
                waited = msg.get("waited_ms")
                if not isinstance(waited, int | float) or not 0 <= waited < 1e9:
                    waited = 0
                read_aloud = msg.get("read_aloud") is True
                self.speech.ask(page, reply, read_aloud, waited / 1000)
            return
        if kind == "spoken":
            self.speech.done(page)
            return
        if kind == "moving":
            avatars = self._unplaced_avatars(page)
            for avatar in avatars:
                avatar.send({"type": "track"})
            if not avatars:
                page.send({"type": "located"})
            return
        if kind == "trail":
            page.trail = trail_of(msg.get("points"))
            self._compare_mouse(page)
            return
        call = self._call_for(page)
        if kind == "start":
            self._start(page, msg, call)
        elif kind == "running":
            self._running(page, msg, call)
        elif call is None:
            return
        elif page is call.holder:
            self._from_holder(call, kind, msg)
        elif kind == "settings":
            call.settings.update(_dict(msg, "settings"))
            self._to_holder(call, msg)
        elif kind == "command":
            if call.running:
                self._to_holder(call, msg)
            elif msg.get("name") == "hang_up":
                self._to_holder(call, {"type": "stop"})
                if call.away is None:
                    self._end(call)

    def _start(self, page: Page, msg: Frame, call: Call | None) -> None:
        bot_id = str(msg.get("bot_id") or "")
        if call is not None:
            page.send(self._call_frame(call))
            return
        if not bot_id:
            return
        call = Call(bot_id, origin=page, holder=page, settings=_dict(msg, "settings"))
        self.calls.append(call)
        self._hand_to(call, self._avatar_for(page) or page)

    def _running(self, page: Page, msg: Frame, call: Call | None) -> None:
        bot_id = str(msg.get("bot_id") or "")
        if call is not None and call.holder is not page:
            # Two windows started at once: one microphone, the one that had it.
            page.send({"type": "stop"})
            page.send(self._call_frame(call))
            return
        if call is None:
            if not bot_id:
                return
            if page.avatar:
                # Taken from it while it was starting.
                page.send({"type": "stop"})
                return
            call = Call(bot_id, origin=page, holder=page)
            self.calls.append(call)
        self._disarm(call)
        call.running = True
        self._dialed(call)
        call.settings.update(_dict(msg, "settings"))
        call.state.update(_dict(msg, "state"))
        self._tell_others(call, self._call_frame(call))
        self._prefer_avatar(call)

    def _from_holder(self, call: Call, kind: Any, msg: Frame) -> None:
        if not call.dialed:
            self._dialed(call)
        if kind == "state":
            patch = _dict(msg, "state")
            call.state.update(patch)
            self._tell_others(call, {"type": "state", "state": patch})
        elif kind in ("level", "typed", "attachments"):
            self._tell_others(call, msg)
        elif kind == "settings":
            call.settings.update(_dict(msg, "settings"))
        elif kind == "released":
            call.state.update(_dict(msg, "state"))
            call.settings.update(_dict(msg, "settings"))
            self._hand_to(
                call, self._avatar_for(call.origin, call.refused) or call.holder
            )
        elif kind == "ended":
            self._end(call, msg.get("message"))
        elif kind == "failed" and call.running:
            self._end(call)  # it hung up while it was cut off
        elif kind == "failed":
            call.refused.add(call.holder)
            if call.holder.avatar:
                self._hand_to(call, self._browser_for(call), AVATAR_REFUSED)
            else:
                self._end(call)

    def drop_silent(self, page: Page, now: float) -> bool:
        """Cut off an avatar that stopped answering. True when it was. A browser
        only loses its turn to speak: its call may still be live."""
        if now - page.heard_at < SILENCE_S:
            return False
        self.speech.done(page)
        if not page.avatar:
            return False
        logger.info("call windows: avatar %s stopped answering", page.label)
        page.close()
        self.leave(page)
        return True


def _dict(msg: Frame, key: str) -> Frame:
    value = msg.get(key)
    return dict(value) if isinstance(value, dict) else {}


call_windows = CallWindows()


# For a speaker box, whose microphone hears the user's other devices too
# (TASK-4709). Admitted like the other internal voice routes (voice_sessions.py).
@router.get("/v1/internal/voice/reading-aloud")
async def get_reading_aloud(user_id: str) -> dict[str, bool]:
    return {"reading": call_windows.speech.heard_by(user_id)}


@router.websocket("/v1/calls/windows")
async def call_windows_route(websocket: WebSocket) -> None:
    await websocket.accept()
    user_id = websocket.query_params.get("user_id", "").strip()
    if not user_id:
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
        return

    loop = asyncio.get_running_loop()
    # None closes the connection once everything before it was sent.
    outbox: asyncio.Queue[Frame | None] = asyncio.Queue()
    page = Page(
        user_id=user_id,
        place=place_of(websocket),
        send=outbox.put_nowait,
        close=lambda: outbox.put_nowait(None),
        avatar=websocket.query_params.get("stage") == "1",
        page_id=websocket.query_params.get("page", ""),
        automated="Headless" in websocket.headers.get("user-agent", ""),
        heard_at=loop.time(),
    )

    async def _write() -> None:
        while (frame := await outbox.get()) is not None:
            await websocket.send_text(json.dumps(frame))
        await websocket.close()

    async def _read() -> None:
        while True:
            raw = await websocket.receive_text()
            page.heard_at = loop.time()
            try:
                msg = json.loads(raw)
            except json.JSONDecodeError:
                continue
            # A page already cut off may still have frames on the way.
            if isinstance(msg, dict) and page in call_windows.pages:
                call_windows.receive(page, msg)

    async def _watch() -> None:
        while True:
            page.send({"type": "ping"})
            await asyncio.sleep(PING_S)
            if call_windows.drop_silent(page, loop.time()):
                await asyncio.Event().wait()  # the writer closes the socket

    work = [asyncio.create_task(run()) for run in (_write, _read, _watch)]
    call_windows.join(page)
    page.send({"type": "speech"})  # it can ask for turns to speak now
    try:
        await asyncio.wait(work, return_when=asyncio.FIRST_COMPLETED)
    finally:
        call_windows.leave(page)
        for task in work:
            task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            for result in await asyncio.gather(*work, return_exceptions=True):
                # Closed connections end the reader or the writer; that's normal.
                if isinstance(result, Exception) and not isinstance(
                    result, WebSocketDisconnect | RuntimeError
                ):
                    logger.error("call windows connection failed", exc_info=result)
