"""Answer a bot's open question form from what the caller said (TASK-3268).

In a call the question is read aloud (:mod:`bawthub.tts.question_speech`). The
caller's next utterance goes to llm-bawt's ``answer-spoken`` endpoint first,
which holds the one matcher chat also uses. If it names an option the form is
answered and the words are not sent as a message; otherwise the call carries
on as usual. Any failure counts as "not an answer", so a call never breaks
on it.
"""

from __future__ import annotations

from collections.abc import AsyncIterator, Callable
from logging import getLogger
from typing import TYPE_CHECKING, Any

from bawthub.llm_client import FAILURES, LLMEndpoint, request_json, sent_trace

if TYPE_CHECKING:
    from bawthub.llm.llm_utils import StatelessLLMStream

logger = getLogger(__name__)


async def answer_spoken(
    *,
    bot: str | None,
    user_id: str,
    text: str,
    question_id: str | None,
    on_sent: Callable[[], None] | None = None,
) -> dict[str, Any] | None:
    """llm-bawt's answer when ``text`` answered the question the call read
    aloud (``question_id``), else None. ``on_sent`` runs once a request has
    carried the words."""
    text = (text or "").strip()
    if not bot or not question_id or not text or len(text) > 200:
        return None
    try:
        data = await request_json(
            "POST",
            "/v1/chat/questions/answer-spoken",
            deadline=10,
            json={
                "bot_id": bot,
                "user_id": user_id,
                "text": text,
                "question_id": question_id,
            },
            headers=LLMEndpoint().headers,
            extensions=sent_trace(on_sent) if on_sent else None,
        )
    except FAILURES:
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


def answer_stream(
    spoken: dict[str, Any], llm: StatelessLLMStream, messages: list[dict[str, Any]]
) -> tuple[Callable[[], AsyncIterator[str]], bool]:
    """What the call says after ``spoken`` answered a question, and whether that
    is a new turn of the bot's."""
    result = spoken.get("result") or {}
    continuation = result.get("continuation_prompt") or ""
    if spoken.get("already_answered"):
        # A tap got there first; that answer stands.
        return lambda: say("That one was already answered."), False
    if not result.get("live") and continuation:
        # A deferred answer resumes the bot with a new turn, linked
        # to the question like chat's continuation.
        answered = [*messages[:-1], {"role": "user", "content": continuation}]
        llm.answered_question_id = spoken.get("question_id")
        llm.parent_turn_id = result.get("parent_turn_id")
        return lambda: llm.chat_completion(answered), True
    # The held turn takes the answer live and goes on in chat.
    return lambda: say(f"Got it: {spoken.get('label')}."), False


async def say(text: str) -> AsyncIterator[str]:
    """A one-shot stream standing in for the LLM's, so the call speaks ``text``."""
    yield text


__all__ = ["answer_spoken", "answer_stream", "last_user_text", "say"]
