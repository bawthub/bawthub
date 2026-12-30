"""Which open page reads a reply aloud (TASK-3276).

Every page with a chat open receives the bot's turns; one of them speaks each.
This holds the open pages, the page picked for each turn, and the turns still
running, which a page that connects midway may pick up.
"""

from __future__ import annotations

import collections
import dataclasses
import logging
import time
from collections.abc import Callable
from typing import Any

from bawthub.call_windows import call_windows
from bawthub.page_place import Place
from bawthub.tts.held_turns import chat_key
from bawthub.voice_sessions import voice_sessions

logger = logging.getLogger(__name__)


@dataclasses.dataclass(eq=False)
class Listener:
    """One open page listening for a bot's replies (TASK-3276).

    The page reports the messages it sent and its latest user input, so a
    reply is read aloud on one device instead of every device with the chat
    open.
    """

    ws: Any
    label: str
    opened_at: float = dataclasses.field(default_factory=time.monotonic)
    active_at: float = 0.0
    # A headless test browser (a bot's Playwright). It speaks only replies to
    # messages it sent itself, never a turn a person's page could take.
    automated: bool = False
    # The computer this page runs on (TASK-3794).
    place: Place = Place()
    # The desktop avatar window (TASK-3300): while open it speaks and
    # lip-syncs its bot's replies, so the browser beside it stays quiet.
    stage: bool = False
    # TASK-3573: the site's avatar viewer is open on this page; like the
    # desktop window it always speaks its bot's replies.
    avatar: bool = False
    bot_id: str = ""
    # Set once llm-bawt's event stream is attached; until then the page would
    # not receive a turn it was chosen for.
    attached: bool = False
    # Wall-clock time (like an event's ``ts``) the stream attached; a fresh
    # stream starts at the tail, so it never sees a turn that began earlier.
    attached_at: float = 0.0
    sent: collections.deque[str] = dataclasses.field(
        default_factory=lambda: collections.deque(maxlen=64)
    )
    # Turns this page saw start and left to another page; it never takes
    # one of them over midway (TASK-3364).
    declined: collections.deque[str] = dataclasses.field(
        default_factory=lambda: collections.deque(maxlen=64)
    )

    @property
    def shows_avatar(self) -> bool:
        """An avatar view: it takes its bot's replies from the other pages on
        its computer (TASK-3573, TASK-3794)."""
        return self.stage or self.avatar

    def note_frame(self, msg: dict) -> bool:
        """Apply a client claim frame. False when it isn't one."""
        kind = msg.get("type")
        if kind == "avatar":
            self.avatar = msg.get("open") is True
            return True
        if kind == "sent":
            message_id = msg.get("message_id")
            if isinstance(message_id, str) and message_id:
                self.sent.append(message_id)
            return True
        if kind == "active":
            ago = msg.get("ago_ms")
            ago_s = ago / 1000 if isinstance(ago, (int, float)) and ago >= 0 else 0.0
            self.active_at = max(self.active_at, time.monotonic() - ago_s)
            return True
        if kind == "playback":
            # TASK-3402: one report per reply on what the page did with its audio.
            state = msg.get("state")
            logger.log(
                logging.INFO if state == "playing" else logging.WARNING,
                # TASK-3547: "queued" names the page's output queue state and
                # "written" counts frames that reached its speaker output.
                "tts_turns: listener %s playback %s for %s (frames received %s, "
                "queued %s, written %s, queue %s)",
                self.label,
                state,
                msg.get("turn_id"),
                msg.get("frames_received"),
                msg.get("frames_played"),
                msg.get("frames_written", "?"),
                msg.get("queue", "?"),
            )
            return True
        return False


# TASK-3276: open pages by (user, bot), to pick the one that speaks a reply.
LISTENERS: dict[tuple[str, str], list[Listener]] = {}


def page_listening(user_id: str, bot_id: str) -> bool:
    """Whether any page reads this chat's replies, however it spells the ids."""
    chat = chat_key(user_id, bot_id)
    return any(pages and chat_key(*key) == chat for key, pages in LISTENERS.items())


def page_has_turn(user_id: str, bot_id: str, turn_id: str, started_at: float) -> bool:
    """Whether a page took this turn or gets it from its start: one still
    connecting then never receives the turn (see ``speaker_for``)."""
    chat = chat_key(user_id, bot_id)
    if any(
        chosen[0] is not None and key[2] == turn_id and chat_key(*key[:2]) == chat
        for key, chosen in CHOSEN.items()
    ):
        return True
    return any(
        page.attached and page.attached_at <= started_at
        for key, pages in LISTENERS.items()
        if chat_key(*key) == chat
        for page in pages
    )


def asked_away_from_call(
    user_id: str, bot_id: str, message_id: Any, started_at: float | None = None
) -> bool:
    """Whether an open page sent this message from a computer none of the
    user's calls runs on (TASK-4731).

    With ``started_at``, when its reply's turn began, the page must also have
    been listening by then, or it could not speak it (see ``speaker_for``).
    """
    if not isinstance(message_id, str) or not message_id:
        return False
    chat = chat_key(user_id, bot_id)
    return any(
        message_id in page.sent
        and (started_at is None or (page.attached and page.attached_at <= started_at))
        and not voice_sessions.call_open_at(user_id, page.place)
        for key, pages in LISTENERS.items()
        if chat_key(*key) == chat
        for page in pages
    )


# TASK-3504: input on a page newer than this moves desktop windows to its bot.
_FOLLOW_INPUT_S = 15.0


def follow_page(user_id: str, page: Listener, msg: dict) -> None:
    """Move the user's desktop avatar windows to the bot ``page`` is using.

    For phones: a computer's page says so on its call windows connection.
    Only a person's fresh input counts (a message sent, or a touch reported
    within seconds), so a background tab reconnecting never steals the window.
    """
    if page.stage or page.automated or not page.bot_id:
        return
    kind = msg.get("type")
    if kind == "active":
        ago = msg.get("ago_ms")
        if not isinstance(ago, (int, float)) or ago < 0 or ago > _FOLLOW_INPUT_S * 1000:
            return
    elif kind != "sent":
        return
    call_windows.follow(user_id, page.bot_id)


def add_listener(user_id: str, bot_id: str, listener: Listener) -> Callable[[], None]:
    LISTENERS.setdefault((user_id, bot_id), []).append(listener)

    def _remove() -> None:
        listeners = LISTENERS.get((user_id, bot_id))
        if listeners and listener in listeners:
            listeners.remove(listener)
            if not listeners:
                del LISTENERS[(user_id, bot_id)]

    return _remove


# Each page decides for itself as it sees turn_start; the first decision for a
# turn is kept so input arriving in between can't make two pages (or none) speak.
CHOSEN: collections.OrderedDict[tuple[str, str, str], tuple[Listener | None, str]] = (
    collections.OrderedDict()
)
_CHOSEN_MAX = 256


def speaks_beside(me: Listener | None, speaker: Listener) -> bool:
    """Whether avatar view ``me`` also reads a turn ``speaker`` was picked for:
    every avatar view on the speaking avatar's computer does (TASK-3573), and
    a headless one always speaks for itself."""
    if me is None or not me.shows_avatar:
        return False
    return me.automated or (
        speaker.shows_avatar and me.place.same_computer(speaker.place)
    )


def speaker_for_turn(
    user_id: str,
    bot_id: str,
    turn_id: str,
    trigger_message_id: Any,
    started_at: float | None = None,
    handler: Any = None,
) -> tuple[Listener | None, str]:
    key = (user_id, bot_id, turn_id)
    if key not in CHOSEN:
        CHOSEN[key] = speaker_for(
            user_id, bot_id, trigger_message_id, started_at, handler
        )
        while len(CHOSEN) > _CHOSEN_MAX:
            CHOSEN.popitem(last=False)
        speaker, why = CHOSEN[key]
        if speaker is not None:
            logger.info(
                "tts_turns: %s speaks on listener %s (%s; %d open)",
                turn_id,
                speaker.label,
                why,
                len(LISTENERS.get((user_id, bot_id), [])),
            )
    return CHOSEN[key]


def speaker_for(
    user_id: str,
    bot_id: str,
    trigger_message_id: Any,
    started_at: float | None = None,
    handler: Any = None,
) -> tuple[Listener | None, str]:
    """The page that reads this turn aloud, and why (TASK-3276).

    The page that sent the message speaks its reply. A turn no open page
    asked for (a bot delivery, a scheduled turn) speaks on the page with the
    most recent input, else the most recently opened. An avatar view on that
    page's computer speaks instead of it; one on another computer stays quiet
    (TASK-3794). None when no page is registered (every listener then speaks,
    as before).

    Only pages whose event stream is attached count: one still connecting (or
    replaying its claims on reconnect) would never receive the turn it won.
    Nor does one attached after the turn started (``started_at``, the event's
    ``ts``): its fresh stream begins past that turn_start. The page deciding
    (``handler``, its websocket) received the event, so it always counts.
    """
    listeners = [
        item
        for item in LISTENERS.get((user_id, bot_id)) or []
        if item.ws is handler
        or (item.attached and (started_at is None or item.attached_at <= started_at))
    ]
    if not listeners:
        return None, "no listeners"
    # A headless browser's avatar view still speaks for itself, but never
    # takes the reply from a person's pages.
    avatars = [item for item in listeners if item.shows_avatar and not item.automated]
    chosen: Listener | None = None
    why = ""
    if isinstance(trigger_message_id, str) and trigger_message_id:
        for listener in listeners:
            if trigger_message_id in listener.sent:
                chosen, why = listener, "sent the message"
                break
    if chosen is None:
        people = [item for item in listeners if not item.automated]
        chosen = max(
            people or listeners, key=lambda item: (item.active_at, item.opened_at)
        )
        why = "most recent input" if chosen.active_at else "most recently opened"
    if chosen.automated:
        return chosen, why
    # Nobody has touched any page: an open avatar is the likeliest to be heard.
    if why != "most recently opened":
        avatars = [i for i in avatars if i.place.same_computer(chosen.place)]
    if avatars:
        return max(avatars, key=lambda item: item.opened_at), f"avatar view; {why}"
    return chosen, why


# TASK-3364: turn_start of each turn still running, by (user, bot, turn), so
# a connection opened midway (voice switched, page reloaded, network blip)
# can pick the turn up at its next text instead of staying silent.
RUNNING: collections.OrderedDict[tuple[str, str, str], dict] = collections.OrderedDict()
_RUNNING_MAX = 256


def note_running(user_id: str, bot_id: str, event: dict) -> None:
    key = (user_id, bot_id, event["turn_id"])
    RUNNING[key] = event
    RUNNING.move_to_end(key)
    while len(RUNNING) > _RUNNING_MAX:
        RUNNING.popitem(last=False)


def may_join(user_id: str, bot_id: str, turn_id: str, websocket: Any) -> bool:
    """Whether this connection should speak a turn already under way.

    Yes when nobody was picked to speak it, this page was, or the page that
    was is gone (it was this same page before a voice switch or reload). The
    joining page then becomes the speaker, so only one page takes over.
    """
    key = (user_id, bot_id, turn_id)
    chosen = CHOSEN.get(key)
    speaker = chosen[0] if chosen else None
    if speaker is None or speaker.ws is websocket:
        return True
    listeners = LISTENERS.get((user_id, bot_id)) or []
    me = next((item for item in listeners if item.ws is websocket), None)
    if speaks_beside(me, speaker):
        return True
    if speaker in listeners or (me is not None and turn_id in me.declined):
        return False
    CHOSEN[key] = (me, "took over a running turn")
    logger.info(
        "tts_turns: %s continues on listener %s (previous page gone)",
        turn_id,
        me.label if me else "?",
    )
    return True
