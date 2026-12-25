"""TASK-3800: the chat a dictation is written into, as context for its wording.

A call's final re-read knows the bot's last reply and its cleanup sees the last
two messages. Dictation names its bot in the socket URL, and this reads the
same from llm-bawt while the caller is still talking. Without a bot, or when
the history can't be read in time, dictation works without context.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field

from bawthub.connections import service_headers
from bawthub.llm_client import FAILURES, request_json

logger = logging.getLogger(__name__)

HISTORY_ROUTE = "/v1/history"
TIMEOUT_SEC = 2.0
# Enough to reach the last reply past a few queued user messages.
HISTORY_LIMIT = 6


@dataclass(frozen=True)
class ChatContext:
    bot_id: str | None = None
    last_reply: str = ""
    recent: list[dict[str, str]] = field(default_factory=list)


def from_messages(bot_id: str, messages: object) -> ChatContext:
    """The last reply and last two messages, as a call hands them on."""
    spoken = [
        {"role": m["role"], "content": m["content"]}
        for m in (messages if isinstance(messages, list) else [])
        if isinstance(m, dict)
        and m.get("role") in ("user", "assistant")
        and isinstance(m.get("content"), str)
        and m["content"].strip()
    ]
    reply = next(
        (m["content"] for m in reversed(spoken) if m["role"] == "assistant"), ""
    )
    return ChatContext(bot_id, reply, spoken[-2:])


async def load(
    bot_id: str | None, user_id: str | None = None, session_id: str | None = None
) -> ChatContext:
    if not bot_id:
        return ChatContext()
    params: dict[str, str | int] = {"bot_id": bot_id, "limit": HISTORY_LIMIT}
    if user_id:
        params["user_id"] = user_id
    if session_id:
        params["session_id"] = session_id
    try:
        data = await request_json(
            "GET",
            HISTORY_ROUTE,
            deadline=TIMEOUT_SEC,
            params=params,
            headers=service_headers(),
        )
        return from_messages(bot_id, data.get("messages"))
    except (*FAILURES, AttributeError) as exc:
        logger.info("dictation context unavailable: %s", type(exc).__name__)
        return ChatContext(bot_id)
