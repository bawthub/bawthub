"""Keeping what was said aloud on a call as a line in the chat."""

from __future__ import annotations

import asyncio
import time
import uuid
from dataclasses import dataclass, field
from logging import getLogger
from typing import Any

from bawthub.connections import service_headers
from bawthub.llm_client import FAILURES, request_json

logger = getLogger(__name__)

# A line that couldn't be saved is tried once more after this.
SAVE_AGAIN_SEC = 1.0
# A line of Narrator's takes about a second; past this the text is read as written.
RETELL_SEC = 6.0


def line_scope(
    bot_id: str | None, user_id: str | None, session_id: str | None
) -> dict[str, Any]:
    """Whose chat a line belongs to, as llm-bawt's live-voice routes take it."""
    return {
        "bot_id": bot_id,
        "user_id": user_id or "default",
        **({"session_id": session_id} if session_id else {}),
    }


@dataclass(eq=False)
class ToldReply:
    """The short version of one reply, said aloud in the bot's own voice (TASK-4751).

    All of it is one line in the chat, by ``tells``: the message the reply answers.
    """

    tells: str
    scope: dict[str, Any]
    # The prefix sets it apart from what OpenAI Narrator says; ids are 36 at most.
    id: str = field(default_factory=lambda: f"lv-own-{uuid.uuid4().hex[:28]}")
    began: float = field(default_factory=time.time)
    saved: bool = False


async def narrators_line(scope: dict[str, Any], text: str, pronoun: str) -> str | None:
    """Narrator's line for ``text``, which the bot wrote and the caller hasn't heard.

    Empty when they were told all of it already; None when it couldn't make one.
    """
    try:
        answer = await request_json(
            "POST",
            "/v1/internal/live-voice/retell",
            deadline=RETELL_SEC,
            json={**scope, "text": text, "pronoun": pronoun},
            headers=service_headers(),
        )
        return str(answer["say"])
    except (*FAILURES, KeyError, TypeError) as exc:
        logger.warning(
            "The bot's own voice reads what waited (bot=%s): Narrator gave no line: %s",
            scope["bot_id"],
            exc or type(exc).__name__,
        )
        return None


async def save_call_line(body: dict[str, Any]) -> bool:
    """Save one line; its ``id`` keeps it from being there twice."""
    for wait in (SAVE_AGAIN_SEC, None):
        try:
            await request_json(
                "POST",
                "/v1/internal/live-voice/lines",
                deadline=5,
                json=body,
                headers=service_headers(),
            )
            return True
        except FAILURES as exc:
            logger.warning("Call line not saved: %s", type(exc).__name__)
        if wait is not None:
            await asyncio.sleep(wait)
    return False
