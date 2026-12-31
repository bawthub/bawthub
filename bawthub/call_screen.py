"""What the caller asks to see, shown by the call without a turn of the bot's (TASK-4746).

llm-bawt says whether the words ask only for that (:func:`decide`, which changes
nothing) and then does it and keeps both lines in the chat (:func:`act`).
"""

from __future__ import annotations

import asyncio
import uuid
from logging import getLogger
from typing import Any
from weakref import WeakValueDictionary

from bawthub.connections import service_headers
from bawthub.llm_client import FAILURES, request_json

logger = getLogger(__name__)

# The model has 1.5 s of these; past them the bot gets the words.
DECIDE_SEC = 3.0
# The page may take this long to say what it did.
ACT_SEC = 18.0
# One user's requests are done in the order they were made, over a redial too, so
# a slow one can't replace what was asked for after it.
_in_order: WeakValueDictionary[str, asyncio.Lock] = WeakValueDictionary()


async def _ask(what: str, body: dict[str, Any], deadline: float) -> dict[str, Any]:
    try:
        data = await request_json(
            "POST",
            f"/v1/internal/live-voice/screen/{what}",
            deadline=deadline,
            json=body,
            headers=service_headers(),
        )
    except FAILURES as exc:
        logger.warning("Screen request (%s) failed: %s", what, type(exc).__name__)
        return {}
    return data if isinstance(data, dict) else {}


async def decide(scope: dict[str, Any], text: str) -> dict[str, Any] | None:
    """What ``text`` asks the screen to do, or None when it is for the bot."""
    return (await _ask("decide", {**scope, "text": text}, DECIDE_SEC)).get("choice")


async def act(
    scope: dict[str, Any], text: str, choice: dict[str, Any]
) -> tuple[str, str] | None:
    """Do it. What to say about it and the id of that line in the chat, or None
    when it never reached llm-bawt."""
    pair = uuid.uuid4().hex[:27]
    body = {**scope, "text": text, "choice": choice, "id": pair}
    turn = _in_order.setdefault(str(scope["user_id"]), asyncio.Lock())
    async with turn:
        say = (await _ask("act", body, ACT_SEC)).get("say")
    return (say, f"lv-app-{pair}1") if say else None
