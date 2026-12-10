"""Turns a live voice call started itself (TASK-2964).

During a call the call pipeline speaks replies to the caller's own
utterances, while chat voice speaks every other turn of that bot (another
bot's delivery, for instance). Chat voice checks this registry so it never
speaks a turn the call is already speaking. Process-local: the call handler
and the chat voice route run in the same voice backend process.
"""

import time
from collections import OrderedDict

_TTL_SEC = 600.0
_MAX = 256
_call_messages: "OrderedDict[str, float]" = OrderedDict()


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


def is_call_turn(trigger_message_id: object) -> bool:
    if not isinstance(trigger_message_id, str) or not trigger_message_id:
        return False
    _prune(time.monotonic())
    return trigger_message_id in _call_messages
