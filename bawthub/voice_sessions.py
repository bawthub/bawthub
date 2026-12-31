"""Realtime voice admission barrier for GPU handoffs.

This is process-local and requires a single backend worker. The coordinator must
also check its durable transition record after a restart; this registry alone
must never be used as durable permission to stop Moshi.
"""

import asyncio
import collections
import hmac
import logging
import time
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import TYPE_CHECKING

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from bawthub.bot_profile import call_bot_profile, is_private
from bawthub.page_place import Place

if TYPE_CHECKING:
    from bawthub.call_switch import CallSwitch
    from bawthub.handler import BawtHubHandler

logger = logging.getLogger(__name__)


class AdmissionDenied(Exception):
    """A new call was attempted while voice admission is closed."""


# Has a call say what follows this many words of a reply.
CarryOn = Callable[["BawtHubHandler", int], Awaitable[None]]

BOT_DELETED_REASON = "This bot was deleted, so the call ended."
BOT_GONE_REASON = "This bot no longer exists, so the call ended."
# How old a non-admin's call lets its answer to "is this bot private?" get.
BOT_CHECK_SEC = 5.0
# How long such a call goes on while llm-bawt can't say: long enough for a restart.
BOT_UNKNOWN_SEC = 30.0
# TASK-4564: how long calls to a bot whose ID is changing wait for it to be done.
RENAME_HOLD_SEC = 45.0
BOT_UNKNOWN_REASON = "This bot couldn't be checked, so the call ended."


async def _is_open(bot_id: str) -> bool | None:
    """Whether a non-admin may know of this bot; None when llm-bawt can't say."""
    try:
        profile = await call_bot_profile(bot_id)
    except Exception:  # noqa: BLE001 - no answer, whatever went wrong
        logger.exception("Could not check a call's bot")
        return None
    if profile is None:
        return False
    return not is_private(profile) if profile else None


@dataclass
class _Connection:
    task: asyncio.Task
    bot_id: str | None = None
    user_id: str | None = None
    # TASK-4325: the caller isn't an admin, so to them a private bot doesn't exist.
    open_bots_only: bool = False
    connected_at: str | None = None
    opened: float | None = None  # epoch seconds, when admitted
    ended: asyncio.Event = field(default_factory=asyncio.Event)
    end_reason: str | None = None
    # TASK-3794: the page running it, as that page names itself.
    page_id: str = ""
    # TASK-4731: the computer it runs on; unknown for a call from outside a page.
    place: Place = Place()
    # TASK-3473: speaks a reply the call didn't start (a bot delivery) after
    # whatever the call is saying now.
    speak: Callable[..., None] | None = None
    # TASK-4199: its page dialed again, so this connection is a dead one.
    replaced: asyncio.Event = field(default_factory=asyncio.Event)
    stop: Callable[[], None] | None = None
    # TASK-4241: moves this call to another bot.
    switch: "CallSwitch | None" = None


# TASK-4199: how many pages, and replies of each, are remembered for a redial.
MAX_REPLY_PAGES = 64
MAX_PAGE_REPLIES = 8
# The caller's messages remembered as reasons to move the call.
MAX_ASKED = 64


class VoiceSessions:
    """All realtime sockets, including ones waiting for their first update."""

    def __init__(self) -> None:
        self._connections: dict[str, _Connection] = {}
        # TASK-4199: each page's newest replies, oldest first: the id of its
        # ``response.created`` event, whether the caller's words went out, and
        # what has the page's next connection say the rest of it.
        self._replies: dict[str, dict[str, tuple[bool, CarryOn | None]]] = {}
        # TASK-4440: the messages each page's call sent, so the bot can still act
        # on one ("put Dora on") when the connection dropped right after it.
        self._asked: dict[str, collections.deque[str]] = {}
        # TASK-4805: whose the call and what is remembered of it are, by page.
        self._page_users: dict[str, str] = {}
        self._gpu_work: set[str] = set()
        self._real_work: set[str] = set()
        self._park: str | None = None
        self._use_listener: Callable[[], None] | None = None
        self._call_listeners: dict[str, set[Callable[[], None]]] = {}
        self._end_listeners: dict[str, set[Callable[[], None]]] = {}
        # TASK-4564: bots whose ID is changing; each resolves to the ID it then has.
        self._renaming: dict[str, asyncio.Future[str]] = {}

    def on_call_open(
        self, user_id: str, listener: Callable[[], None]
    ) -> Callable[[], None]:
        """Call ``listener`` whenever a call is admitted for ``user_id``.

        Chat read-aloud uses this to stop a reply it is already speaking
        (TASK-3241). Returns the unsubscribe function.
        """
        self._call_listeners.setdefault(user_id, set()).add(listener)

        def _unsubscribe() -> None:
            listeners = self._call_listeners.get(user_id)
            if listeners is not None:
                listeners.discard(listener)
                if not listeners:
                    self._call_listeners.pop(user_id, None)

        return _unsubscribe

    def connect(
        self, task: asyncio.Task, page_id: str = "", place: Place | None = None
    ) -> str:
        if self._park is not None:
            raise AdmissionDenied("Voice admission is closed")
        connection_id = uuid.uuid4().hex
        self._connections[connection_id] = _Connection(
            task=task, page_id=page_id, place=place or Place()
        )
        return connection_id

    def claim_page(self, page_id: str, caller: str) -> str:
        """The page a new socket may go on from: ``page_id``, or none when
        someone else's call runs there (TASK-4805).

        ``caller`` is who the proxy says is signed in; empty for one who may
        call as anyone, whose page is claimed when the call is admitted.
        """
        if not page_id or not caller:
            return page_id
        if any(c.page_id == page_id for c in self._connections.values()) and (
            self._page_users.get(page_id) != caller
        ):
            logger.warning("Not a redial: that page's call isn't this caller's")
            return ""
        self._own_page(page_id, caller)
        return page_id

    def _own_page(self, page_id: str, user_id: str) -> None:
        """What a page remembers is its owner's: another starts with nothing."""
        if self._page_users.pop(page_id, None) != user_id:
            self.forget_replies(page_id)
        self._page_users[page_id] = user_id
        if len(self._page_users) > MAX_REPLY_PAGES:
            live = {c.page_id for c in self._connections.values()} | {page_id}
            oldest = next((p for p in self._page_users if p not in live), None)
            if oldest is not None:
                del self._page_users[oldest]

    def replace_page_calls(self, page_id: str) -> bool:
        """This page dials again: its earlier connection sends nothing more.

        A page runs one call, so a second socket means the first one died, which
        the server may not notice for a while. True when there was one, whose
        place frees up at once.
        """
        earlier = [
            connection
            for connection in self._connections.values()
            if page_id and connection.page_id == page_id
        ]
        for connection in earlier:
            if connection.stop is not None:
                connection.stop()
            connection.replaced.set()
        return bool(earlier)

    def move_page_call(self, from_page: str, to_page: str, user_id: str) -> None:
        """TASK-4805: a call goes on in another page, as a redial from there.

        The page it leaves sends nothing more, and what it knew of its replies
        and of the caller's messages is the new page's. Only the caller's own
        call moves: the page names it, so anyone else's is left untouched.
        """
        if not from_page or not to_page or from_page == to_page:
            return
        if not user_id or self._page_users.get(from_page) != user_id:
            logger.warning("Not moved: that page's call isn't this caller's")
            return
        self.replace_page_calls(from_page)
        replies = self._replies.pop(from_page, None)
        if replies is not None:
            self._replies[to_page] = replies
        # In place: the call already holds this page's list.
        self.asked_by(to_page).extend(self._asked.pop(from_page, ()))

    async def wait_replaced(self, connection_id: str) -> None:
        connection = self._connections.get(connection_id)
        await (connection.replaced if connection else asyncio.Event()).wait()

    def reply_begun(
        self,
        page_id: str,
        response_id: str,
        *,
        words_sent: bool,
        carry_on: CarryOn | None = None,
    ) -> None:
        """A reply starts; ``words_sent``: the caller's words go out with it."""
        if not page_id:
            return
        replies = self._replies.pop(page_id, {})
        replies[response_id] = (words_sent, carry_on)
        self._replies[page_id] = dict(list(replies.items())[-MAX_PAGE_REPLIES:])
        while len(self._replies) > MAX_REPLY_PAGES:
            del self._replies[next(iter(self._replies))]

    def newest_reply(self, page_id: str) -> str | None:
        return next(reversed(self._replies.get(page_id, {})), None)

    def forget_replies(self, page_id: str) -> None:
        """A new call: what its page missed of the last one says nothing here."""
        self._replies.pop(page_id, None)
        if page_id in self._asked:
            self._asked[page_id].clear()

    def asked_by(self, page_id: str) -> collections.deque[str]:
        """The messages this page's call sent, kept while it dials again."""
        asked = self._asked.pop(page_id, None) if page_id else None
        if asked is None:
            asked = collections.deque(maxlen=MAX_ASKED)
        if page_id:
            self._asked[page_id] = asked
            while len(self._asked) > MAX_REPLY_PAGES:
                del self._asked[next(iter(self._asked))]
        return asked

    def sent_unseen(self, page_id: str, last_response: str | None) -> bool:
        """Whether words went out after the newest reply this page heard of."""
        return any(sent for sent, _ in self._unseen(page_id, last_response))

    def _unseen(
        self, page_id: str, last_response: str | None
    ) -> list[tuple[bool, CarryOn | None]]:
        replies = self._replies.get(page_id, {})
        ids = list(replies)
        seen = ids.index(last_response) + 1 if last_response in replies else 0
        return [replies[i] for i in ids[seen:]]

    def cut_replies(
        self, page_id: str, last_response: str | None, heard_words: int
    ) -> list[tuple[CarryOn, int]]:
        """TASK-4301: the replies this page's dropped line may have cut, oldest
        first, with how many words of each the caller heard.

        None from before the caller's latest words: those moved the chat on.
        """
        last = self._replies.get(page_id, {}).get(last_response or "")
        replies = [(last, heard_words)] if last is not None else []
        for reply in self._unseen(page_id, last_response):
            if reply[0]:
                replies.clear()
            replies.append((reply, 0))
        return [(carry_on, heard) for (_, carry_on), heard in replies if carry_on]

    def on_call_end(
        self, user_id: str, listener: Callable[[], None]
    ) -> Callable[[], None]:
        """Call ``listener`` when one of this user's calls has ended, or has
        left a reply unspoken (``reply_released``).

        Chat voice then speaks what the call left unspoken (TASK-3792).
        Returns the unsubscribe function.
        """
        self._end_listeners.setdefault(user_id, set()).add(listener)

        def _unsubscribe() -> None:
            listeners = self._end_listeners.get(user_id)
            if listeners is not None:
                listeners.discard(listener)
                if not listeners:
                    self._end_listeners.pop(user_id, None)

        return _unsubscribe

    def disconnect(self, connection_id: str) -> None:
        connection = self._connections.pop(connection_id, None)
        if connection is not None and connection.user_id:
            self.reply_released(connection.user_id)

    def reply_released(self, user_id: str) -> None:
        """A call of this user's no longer speaks a reply it had taken: offer
        it again (TASK-4091)."""
        for listener in tuple(self._end_listeners.get(user_id, ())):
            try:
                listener()
            except Exception:  # pragma: no cover - never break a call
                logger.exception("call-end listener failed")

    def admit(
        self,
        connection_id: str,
        bot_id: str | None,
        user_id: str | None,
        *,
        open_bots_only: bool = False,
    ) -> None:
        if self._park is not None:
            raise AdmissionDenied("Voice admission is closed")
        connection = self._connections[connection_id]
        bot = bot_id if bot_id is not None else connection.bot_id
        user = user_id if user_id is not None else connection.user_id
        if not bot or not user or not bot.strip() or not user.strip():
            raise AdmissionDenied("Voice session requires bot_id and user_id")
        if bot != bot.strip() or user != user.strip():
            raise AdmissionDenied("Invalid voice session identity")
        newly_open = connection.bot_id is None
        connection.bot_id = bot
        connection.user_id = user
        connection.open_bots_only = open_bots_only
        if connection.page_id:
            self._own_page(connection.page_id, user)
        if connection.connected_at is None:
            connection.connected_at = datetime.now(UTC).isoformat()
            connection.opened = time.time()
        if newly_open:
            for listener in tuple(self._call_listeners.get(user, ())):
                try:
                    listener()
                except Exception:  # pragma: no cover - never break a call
                    logger.exception("call-open listener failed")

    def hold_calls(self, bot_id: str) -> None:
        """Keep new calls to this bot waiting while its ID changes (TASK-4564).

        Raises ValueError when one is open. Ends with ``release_calls``, or by
        itself after RENAME_HOLD_SEC, when llm-bawt has given up too.
        """
        bot = bot_id.strip().lower()
        if any((c.bot_id or "").lower() == bot for c in self._connections.values()):
            raise ValueError("The bot is on a call")
        self.release_calls(bot)
        loop = asyncio.get_running_loop()
        held = self._renaming[bot] = loop.create_future()
        loop.call_later(RENAME_HOLD_SEC, self._let_go, bot, held, bot)

    def release_calls(self, bot_id: str, renamed_to: str | None = None) -> None:
        """Calls to this bot go on, under the ID it has now."""
        bot = bot_id.strip().lower()
        if (held := self._renaming.get(bot)) is not None:
            self._let_go(bot, held, renamed_to or bot)

    def _let_go(self, bot: str, held: asyncio.Future[str], current: str) -> None:
        if not held.done():
            held.set_result(current)
        if self._renaming.get(bot) is held:
            del self._renaming[bot]

    async def settled_bot(self, bot_id: str) -> str:
        """``bot_id``, or the ID it gets when a change of it is under way, once that is done.

        The caller names the bot (``admit``, ``call_changed_bot``) before it
        awaits anything else, so no change can begin in between.
        """
        while (held := self._renaming.get(bot_id.strip().lower())) is not None:
            bot_id = await asyncio.shield(held)
        return bot_id

    async def wait_ended(self, connection_id: str) -> str:
        """Wait until the server ends this call; return the reason to show."""
        connection = self._connections.get(connection_id)
        if connection is None:  # not registered: nothing can end it
            await asyncio.Event().wait()
        assert connection is not None
        await connection.ended.wait()
        return connection.end_reason or "The call was ended."

    def end_calls_for_bot(self, bot_id: str, *, now_private: bool = False) -> int:
        """End every open call on ``bot_id`` (TASK-3317: the bot was deleted).

        A call on a deleted bot would keep a mic open and send what it hears
        to a bot that no longer exists. ``now_private`` ends only the calls of
        people for whom a private bot doesn't exist either. Returns how many
        calls were ended.
        """
        reason = BOT_GONE_REASON if now_private else BOT_DELETED_REASON
        ended = 0
        # Bot ids are case-insensitive in llm-bawt; a call may carry any case.
        target = bot_id.strip().lower()
        for connection in self._connections.values():
            if (
                (connection.bot_id or "").lower() == target
                and not connection.ended.is_set()
                and (connection.open_bots_only or not now_private)
            ):
                self._end(connection, reason)
                ended += 1
        return ended

    def _end(self, connection: _Connection, reason: str) -> None:
        """End this call; from here on it sends nothing, though its socket is still closing."""
        if connection.ended.is_set():
            return
        logger.info("Ended a call on bot=%s: %s", connection.bot_id, reason)
        connection.end_reason = reason
        connection.ended.set()
        if connection.stop is not None:
            connection.stop()

    async def may_move(self, switch: "CallSwitch") -> bool:
        """Ask once more about the bot a non-admin's call is moving to.

        Like a new call, it needs a clear yes; without one it ends here.
        """
        for connection in list(self._connections.values()):
            if connection.switch is switch and connection.open_bots_only:
                is_open = await _is_open(connection.bot_id or "")
                if not is_open:
                    self._end(
                        connection,
                        BOT_UNKNOWN_REASON if is_open is None else BOT_GONE_REASON,
                    )
                    return False
        return True

    async def watch_bot(self, connection_id: str) -> None:
        """End a non-admin's call within seconds of its bot turning private.

        llm-bawt says so at once (``end_calls_for_bot``); this covers a message
        that never arrived. The bot may change during the call; each one was
        open when the call reached it.
        """
        clock = asyncio.get_running_loop().time
        bot, confirmed = "", clock()
        while (connection := self._connections.get(connection_id)) is not None:
            if connection.open_bots_only and connection.bot_id:
                if connection.bot_id != bot:
                    bot, confirmed = connection.bot_id, clock()
                is_open = await _is_open(bot)
                if connection.bot_id != bot:
                    continue  # it moved on meanwhile
                if is_open:
                    confirmed = clock()
                elif is_open is False:
                    self._end(connection, BOT_GONE_REASON)
                elif clock() - confirmed >= BOT_UNKNOWN_SEC:
                    self._end(connection, BOT_UNKNOWN_REASON)
            await asyncio.sleep(BOT_CHECK_SEC)

    def bot_of(self, connection_id: str) -> str | None:
        connection = self._connections.get(connection_id)
        return connection.bot_id if connection is not None else None

    def is_admitted(self, connection_id: str) -> bool:
        connection = self._connections[connection_id]
        return connection.bot_id is not None and connection.user_id is not None

    def set_speaker(
        self,
        connection_id: str,
        speak: Callable[..., None],
        stop: Callable[[], None] | None = None,
        switch: "CallSwitch | None" = None,
    ) -> None:
        connection = self._connections.get(connection_id)
        if connection is not None:
            connection.speak = speak
            connection.stop = stop
            connection.switch = switch

    def calls_with(self, user_id: str, bot_id: str) -> list[_Connection]:
        """The user's live calls with ``bot_id``."""
        target = (bot_id or "").strip().lower()
        if not user_id or not target:
            return []
        return [
            connection
            for connection in self._connections.values()
            if (connection.user_id or "").lower() == user_id.lower()
            and (connection.bot_id or "").lower() == target
            and not connection.ended.is_set()
            and not connection.replaced.is_set()
        ]

    def call_changed_bot(self, switch: "CallSwitch", bot_id: str) -> None:
        """TASK-4241: from here on the call is with ``bot_id``."""
        for connection in self._connections.values():
            if connection.switch is switch:
                connection.bot_id = bot_id
                connection.opened = time.time()

    def speak_in_call(
        self,
        user_id: str,
        bot_id: str,
        text: str,
        started_at: float,
        turn_id: str,
        *,
        before: str = "",
        unasked: bool = False,
    ) -> bool:
        """Queue ``text`` on the user's live call with ``bot_id`` (TASK-3473).

        A reply the call didn't start (another bot's delivery) is spoken by
        the call itself, after what it is saying now, so it is neither cut
        off nor talked over. ``started_at`` is when its turn began, so the call
        can keep chat order (TASK-3792). ``before`` names the call's message
        whose reply this leads into, if any (TASK-4091). ``unasked``: nothing
        the user said led to it, so it waits until the call has gone quiet
        (TASK-4807). False when no such call can speak it.
        """
        if not text.strip():
            return False
        for connection in self.calls_with(user_id, bot_id):
            if connection.speak is not None:
                if before:
                    connection.speak(text, started_at, turn_id, before=before)
                elif unasked:
                    connection.speak(text, started_at, turn_id, unasked=True)
                else:
                    connection.speak(text, started_at, turn_id)
                return True
        return False

    def in_call_since(self, user_id: str, bot_id: str) -> float | None:
        """When the user's live call with ``bot_id`` opened (epoch seconds)."""
        target = (bot_id or "").strip().lower()
        opened = [
            connection.opened
            for connection in self._connections.values()
            if connection.user_id == user_id
            and (connection.bot_id or "").lower() == target
            and connection.opened is not None
        ]
        return min(opened, default=None)

    def page_in_call(self, page_id: str) -> bool:
        """True while this page has a realtime socket, admitted or not."""
        return bool(page_id) and any(
            connection.page_id == page_id for connection in self._connections.values()
        )

    def call_open(self, user_id: str) -> bool:
        """True while this user has a live call (an admitted realtime socket).

        Dictation sockets never admit, so they don't count (TASK-3241).
        """
        return bool(user_id) and any(
            connection.user_id == user_id and connection.bot_id is not None
            for connection in self._connections.values()
        )

    def call_open_at(self, user_id: str, place: Place) -> bool:
        """Whether one of this user's live calls runs on ``place``'s computer."""
        return any(
            connection.user_id == user_id
            and connection.bot_id is not None
            and connection.place.same_computer(place)
            for connection in self._connections.values()
        )

    def begin_gpu_work(self, *, probe: bool = False) -> str:
        """Register Moshi work before its first await, including chat/preview TTS.

        ``probe`` marks an availability check: it still counts for ``park()``
        but is not real use, so it never resets the TTS idle clock (TASK-1678).
        """
        if self._park is not None:
            raise AdmissionDenied("GPU voice admission is closed")
        work_id = uuid.uuid4().hex
        self._gpu_work.add(work_id)
        if not probe:
            self._real_work.add(work_id)
            self._note_use()
        return work_id

    def end_gpu_work(self, work_id: str) -> None:
        self._gpu_work.discard(work_id)
        if work_id in self._real_work:
            self._real_work.discard(work_id)
            # A long call ends now: its end, not its start, is the last use.
            self._note_use()

    def set_use_listener(self, listener: Callable[[], None] | None) -> None:
        """One callback on every real GPU use (the TTS idle timer)."""
        self._use_listener = listener

    def _note_use(self) -> None:
        if self._use_listener is not None:
            try:
                self._use_listener()
            except Exception:  # pragma: no cover - never break a voice call
                logger.exception("TTS idle listener failed")

    def busy(self) -> bool:
        """True while any real GPU work or a call is open, or voice is parked:
        TTS must not sleep then."""
        return bool(self._real_work or self._connections or self._park is not None)

    def park(self) -> str:
        """Refuse to close admission unless *every* websocket has disconnected.

        Synchronous operations on the single backend event loop prevent an
        admission from racing this check. Never disconnect an active call.
        """
        if self._park is not None:
            raise ValueError("Voice admission is already parked")
        if self._connections or self._gpu_work:
            raise ValueError(
                "Active voice connections or GPU speech must finish before handoff"
            )
        self._park = uuid.uuid4().hex
        return self._park

    def unpark(self, lease_id: str) -> None:
        if self._park is None or not hmac.compare_digest(self._park, lease_id):
            raise ValueError("Voice park lease does not match")
        self._park = None

    def status(self) -> dict:
        return {
            "active_count": len(self._connections),
            "active_gpu_work": len(self._gpu_work),
            "sessions": [
                {
                    "bot_id": connection.bot_id,
                    "user_id": connection.user_id,
                    "connected_at": connection.connected_at,
                }
                for connection in self._connections.values()
            ],
            "parked": self._park is not None,
            "park_id": self._park,
        }


voice_sessions = VoiceSessions()
router = APIRouter()


class UnparkRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    lease_id: str = Field(min_length=32, max_length=32, pattern=r"^[a-f0-9]{32}$")


class ReleaseCallsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    renamed_to: str | None = Field(default=None, min_length=1)


# Callers: llm-bawt directly on the internal network, or the BawtHub proxy,
# which admits /v1/internal/* only for admins and service callers (TASK-2264).
# Park leases protect transition ordering, not caller authentication.
@router.get("/v1/internal/voice/sessions")
async def get_voice_sessions():
    return voice_sessions.status()


@router.post("/v1/internal/voice/bots/{bot_id}/end-calls")
async def end_bot_calls(bot_id: str, now_private: bool = False):
    """End a bot's open calls: all when llm-bawt deletes it, non-admins' when it turns private."""
    return {"ended": voice_sessions.end_calls_for_bot(bot_id, now_private=now_private)}


@router.post("/v1/internal/voice/bots/{bot_id}/hold-calls")
async def hold_bot_calls(bot_id: str):
    """llm-bawt is about to change this bot's ID; refused while it is on a call."""
    try:
        voice_sessions.hold_calls(bot_id)
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return {"seconds": RENAME_HOLD_SEC}


@router.post("/v1/internal/voice/bots/{bot_id}/release-calls")
async def release_bot_calls(bot_id: str, body: ReleaseCallsRequest):
    voice_sessions.release_calls(bot_id, body.renamed_to)
    return {"released": True}


@router.post("/v1/internal/voice/park")
async def park_voice():
    # Keep the check-and-park operation on the websocket event loop. A sync
    # FastAPI handler runs in a threadpool and can race voice_sessions.connect().
    try:
        lease_id = voice_sessions.park()
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return {"lease_id": lease_id, "active_count": 0}


@router.post("/v1/internal/voice/unpark")
async def unpark_voice(body: UnparkRequest):
    try:
        voice_sessions.unpark(body.lease_id)
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return {"unparked": True}
