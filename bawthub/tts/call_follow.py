"""A call hears about its bot's other replies by itself (TASK-4440).

A call speaks replies it didn't ask for (another bot's delivery) and the rest
of one a dropped connection cut. It is handed both from the bot's event stream
(``chat_tts_driver``), which used to be read only for pages that have the chat
open: with the caller on another page, the call stayed silent. The server now
reads that stream for every call. Pages that have the chat open report the same
turns; each is held, and spoken, once.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
from typing import Any, cast

from bawthub.tts.chat_tts_driver import Connection, follow_events
from bawthub.tts.held_turns import drop, held_turns
from bawthub.tts.speaker_choice import page_listening
from bawthub.voice_sessions import voice_sessions

logger = logging.getLogger(__name__)

# Goes on this long without a call: a dropped one dials again for 30 s
# (callReconnect.ts), and what is written meanwhile must not be missed.
LINGER_SEC = 45.0
CHECK_SEC = 5.0
RETRY_SEC = 1.0

_following: dict[tuple[str, str], asyncio.Task[None]] = {}


def follow_call(user_id: str, bot_id: str) -> None:
    """Read ``bot_id``'s events for as long as this user is on a call with it."""
    key = (user_id, bot_id)
    if not user_id or not bot_id or key in _following:
        return
    task = asyncio.create_task(_follow(user_id, bot_id), name=f"call_follow.{bot_id}")
    _following[key] = task
    task.add_done_callback(lambda _: _following.pop(key, None))


async def _follow(user_id: str, bot_id: str) -> None:
    clock = asyncio.get_running_loop().time
    reading = asyncio.create_task(_read(user_id, bot_id))
    try:
        last_call = clock()
        while clock() - last_call < LINGER_SEC:
            await asyncio.sleep(CHECK_SEC)
            if voice_sessions.calls_with(user_id, bot_id):
                last_call = clock()
    finally:
        reading.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await reading
    # Nobody took what the call left; a call made later must not say it. An open
    # page may still take a reply that is being written.
    page = page_listening(user_id, bot_id)
    for turn in held_turns(user_id, bot_id):
        if not page or (turn.complete is not None and not turn.takers):
            drop(user_id, bot_id, turn.turn_id)


async def _read(user_id: str, bot_id: str) -> None:
    while True:
        # No page: it only hands turns to the call and never speaks one.
        nothing = cast(Any, None)
        conn = Connection(nothing, nothing, "", nothing, bot_id, user_id, for_call=True)
        try:
            await follow_events(conn)
        except Exception as exc:  # noqa: BLE001 - the server may be restarting
            logger.info("Lost %s's events for a call: %s", bot_id, type(exc).__name__)
        await asyncio.sleep(RETRY_SEC)
