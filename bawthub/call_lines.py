"""Keeping what was said aloud on a call as a line in the chat."""

from __future__ import annotations

import asyncio
import re
import time
import uuid
from bisect import bisect_right
from dataclasses import dataclass, field
from logging import getLogger
from typing import Any

from bawthub.connections import service_headers
from bawthub.heard_cut import HeardTracker
from bawthub.llm_client import FAILURES, request_json

logger = getLogger(__name__)

# A line that couldn't be saved is tried once more after this.
SAVE_AGAIN_SEC = 1.0
# A line of Narrator's takes about a second; past this the text is read as written.
RETELL_SEC = 6.0
_SENTENCE_END = re.compile(r"[.!?…。！？؟।][\"'”’」』)\]]*$")


def line_scope(
    bot_id: str | None, user_id: str | None, session_id: str | None
) -> dict[str, Any]:
    """Whose chat a line belongs to, as llm-bawt's live-voice routes take it."""
    return {
        "bot_id": bot_id,
        "user_id": user_id or "default",
        **({"session_id": session_id} if session_id else {}),
    }


class WrittenSoFar:
    """How much of a reply there was at any moment, in the chat's own (UTF-16) count."""

    def __init__(self) -> None:
        self._times: list[float] = []
        self._lengths: list[int] = []

    def add(self, text: str) -> None:
        before = self._lengths[-1] if self._lengths else 0
        self._times.append(time.time())
        self._lengths.append(before + len(text.encode("utf-16-le")) // 2)

    def by(self, moment: float) -> int:
        n = bisect_right(self._times, moment)
        return self._lengths[n - 1] if n else 0


@dataclass(eq=False)
class ToldLine:
    """One sentence of a short version: a line of its own in the chat."""

    began: float  # when it is heard
    start: int  # its place in what the call says
    end: int
    # The prefix sets it apart from what OpenAI Narrator says; ids are 36 at most.
    id: str = field(default_factory=lambda: f"lv-own-{uuid.uuid4().hex[:28]}")
    whole: bool = False
    saved: bool = False


@dataclass(eq=False)
class ToldReply:
    """The short version of one reply, said aloud in the bot's own voice (TASK-4751).

    Each sentence is a line in the chat, so the chat can show it where in the bot's
    work it was said (TASK-4865). ``tells`` is the message the reply answers.
    """

    tells: str
    scope: dict[str, Any]
    written: WrittenSoFar | None = None
    lines: list[ToldLine] = field(default_factory=list)
    over: bool = False

    def add_word(self, word: str, heard: HeardTracker, began: float) -> ToldLine:
        """The line this word, the last one timed, is part of."""
        line = self.lines[-1] if self.lines else None
        if line is None or line.whole:
            start = line.end if line else heard.told_from or 0
            line = ToldLine(began, start, start)
            self.lines.append(line)
        line.end = heard.timed_offset()
        line.whole = _SENTENCE_END.search(word.rstrip()) is not None
        return line

    def unsaved(
        self, heard: HeardTracker, offset: int, *, last: bool
    ) -> list[dict[str, Any]]:
        """The lines heard by ``offset`` that the chat doesn't have yet, each given once.

        ``last``: nothing more of it will be heard, so a line cut short counts too.
        """
        if self.over:
            return []
        self.over = last
        if last and heard.told_from is not None:
            # What the voice never timed is still part of what was said.
            rest = self.lines[-1] if self.lines else None
            if rest is None or rest.saved:
                start = rest.end if rest else heard.told_from
                rest = ToldLine(time.time(), start, start)
                self.lines.append(rest)
            rest.end = max(rest.end, offset)
        found = []
        for line in self.lines:
            if line.saved or not (last or (line.whole and line.end <= offset)):
                continue
            line.saved = True
            content = heard.told_text(line.start, min(line.end, offset))
            if not re.search(r"\w", content):
                continue
            found.append(
                {
                    **self.scope,
                    "id": line.id,
                    "role": "assistant",
                    "content": content,
                    "timestamp": line.began,
                    **told_place(self.tells, self.written, line.began),
                }
            )
        return found


def told_place(
    tells: str, written: WrittenSoFar | None, began: float
) -> dict[str, Any]:
    """Which reply a line tells and how much of it there was, for the chat to place it."""
    if not tells:
        return {}
    return {"tells": tells, **({"written": written.by(began)} if written else {})}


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
