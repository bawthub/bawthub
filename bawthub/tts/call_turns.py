"""Turns a live voice call started itself (TASK-2964).

During a call the call pipeline speaks replies to the caller's own
utterances, while chat voice speaks every other turn of that bot (another
bot's delivery, for instance). Chat voice checks this registry so it never
speaks a turn the call is already speaking. Process-local: the call handler
and the chat voice route run in the same voice backend process.
"""

import time
from collections import OrderedDict
from typing import NamedTuple

# TASK-4091: at most this many waiting replies are read out, the newest. The
# others stay in the chat, and a notice says so.
MAX_WAITING_REPLIES = 3

_TTL_SEC = 600.0
_MAX = 256
_call_messages: "OrderedDict[str, float]" = OrderedDict()

# TASK-3792: how far each chat has moved on, by (user, bot): the wall-clock
# start of the newest turn the user started or reply the call spoke. Chat voice
# no longer reads a reply whose turn began before that. A call goes by what the
# caller has heard instead (TASK-4100, handler._heard_up_to).
_moved_on: dict[tuple[str, str], float] = {}


class Release(NamedTuple):
    # Place in the chat (same clock as ``_moved_on``).
    position: float
    # What was written after this wall-clock time is unspoken; None: all of it.
    heard_until: float | None = None
    # TASK-4301: the words of it the caller did hear, where they are known.
    heard_text: str | None = None


# How much later in the chat each further bubble of one turn stands: a turn's
# bubbles stay in order and before any newer turn (TASK-4963).
BUBBLE_STEP = 1e-6


def bubble_ref(turn_id: str, number: int) -> str:
    """What a call calls the ``number``-th piece it is handed of one turn."""
    return f"{turn_id}#{number}" if number else turn_id


def turn_of(ref: str) -> str:
    """The turn a call's ``ref`` is a bubble of."""
    return ref.partition("#")[0]


# Replies a call left unspoken, by the call's message or the bubble handed to it.
_released: "OrderedDict[str, Release]" = OrderedDict()


def _prune(now: float) -> None:
    while _call_messages and (
        len(_call_messages) > _MAX
        or next(iter(_call_messages.values())) < now - _TTL_SEC
    ):
        _call_messages.popitem(last=False)


def mark_call_turn(user_message_id: str) -> None:
    """Record that a call sent this user message (its turn's trigger)."""
    now = time.monotonic()
    _call_messages[user_message_id] = now
    _call_messages.move_to_end(user_message_id)
    _prune(now)


def _chat_key(user_id: str | None, bot_id: str | None) -> tuple[str, str]:
    return user_id or "", (bot_id or "").strip().lower()


def note_chat_moved_on(user_id: str | None, bot_id: str | None, at: float) -> None:
    """Record a newer turn or spoken reply that began at ``at`` (epoch seconds)."""
    key = _chat_key(user_id, bot_id)
    _moved_on[key] = max(at, _moved_on.get(key, 0.0))


def is_out_of_order(user_id: str | None, bot_id: str | None, started_at: float) -> bool:
    """Whether a reply whose turn began at ``started_at`` is behind the chat."""
    return started_at < _moved_on.get(_chat_key(user_id, bot_id), 0.0)


def release_from_call(
    ref: str,
    position: float,
    heard_until: float | None = None,
    heard_text: str | None = None,
) -> None:
    """The call won't speak (the rest of) the reply to ``ref``: anyone may now."""
    if not ref:
        return
    _call_messages.pop(ref, None)
    _released[ref] = Release(position, heard_until, heard_text)
    while len(_released) > _MAX:
        _released.popitem(last=False)


def released_at(ref: object) -> float | None:
    release = _released.get(ref) if isinstance(ref, str) else None
    return None if release is None else release.position


def take_release(ref: str) -> Release | None:
    return _released.pop(ref, None)


def is_call_turn(trigger_message_id: object) -> bool:
    if not isinstance(trigger_message_id, str) or not trigger_message_id:
        return False
    _prune(time.monotonic())
    return trigger_message_id in _call_messages
