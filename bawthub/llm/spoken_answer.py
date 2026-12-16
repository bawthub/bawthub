"""Answer a bot's open question form from what the caller said (TASK-3268).

In a call the question is read aloud (:mod:`bawthub.tts.question_speech`). The
caller's next utterance goes to llm-bawt's ``answer-spoken`` endpoint first,
which holds the one matcher chat also uses. If it names an option the form is
answered and the words are not sent as a message; otherwise the call carries
on as usual. Any failure counts as "not an answer", so a call never breaks
on it.
"""

from __future__ import annotations

from logging import getLogger
from typing import Any

import httpx

logger = getLogger(__name__)


async def answer_spoken(
    base_url: str,
    api_key: str | None,
    *,
    bot: str | None,
    user_id: str,
    text: str,
    question_id: str | None,
) -> dict[str, Any] | None:
    """llm-bawt's answer when ``text`` answered the question the call read
    aloud (``question_id``), else None."""
    text = (text or "").strip()
    if not bot or not question_id or not text or len(text) > 200:
        return None
    try:
        async with httpx.AsyncClient(timeout=10) as http:
            response = await http.post(
                f"{base_url.rstrip('/')}/chat/questions/answer-spoken",
                json={
                    "bot_id": bot,
                    "user_id": user_id,
                    "text": text,
                    "question_id": question_id,
                },
                headers={"Authorization": f"Bearer {api_key or 'EMPTY'}"},
            )
        data = response.json() if response.status_code == 200 else None
    except (httpx.HTTPError, ValueError):
        logger.warning("Spoken answer check failed; sending the words as a message")
        return None
    if not isinstance(data, dict) or not data.get("answered"):
        return None
    logger.info(
        "Call answered question %s by voice: %r",
        data.get("question_id"),
        data.get("label"),
    )
    return data


def last_user_text(messages: list[dict[str, Any]]) -> str:
    for message in reversed(messages):
        if message.get("role") == "user":
            content = message.get("content")
            return content if isinstance(content, str) else ""
    return ""


async def say(text: str):
    """A one-shot stream standing in for the LLM's, so the call speaks ``text``."""
    yield text


__all__ = ["answer_spoken", "last_user_text", "say"]
