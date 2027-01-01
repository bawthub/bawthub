"""What one message takes from the caller's box, until it is known to be in (TASK-3867).

Used by a call in the bot's own voice and one Narrator speaks on (TASK-4749).
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

import bawthub.openai_realtime_api_events as ora
from bawthub.call_attachments import CallAttachments, Taken
from bawthub.llm.llm_utils import (
    StatelessLLMStream,
    http_status,
    refused_before_admission,
)


@dataclass(eq=False)
class Typed:
    """Text the caller typed into the call, until it is known what became of it."""

    text: str
    # True: what is in the box. A list: these stored assets and nothing else.
    attachments: bool | list[str] = True
    prompt_id: str = ""


def settle_typed(
    typed: list[Typed], tell: Callable[[Any], None], outcome: ora.PromptOutcome
) -> None:
    """Tell the page, once, what became of these."""
    done, typed[:] = typed[:], []
    for one in done:
        if one.prompt_id:
            tell(
                ora.BawtHubPromptSettled(
                    prompt_id=one.prompt_id, outcome=outcome, text=one.text
                )
            )


def without_typed(text: str, typed: list[Typed]) -> str:
    """``text`` less what the page gets back by itself."""
    for one in typed:
        if one.prompt_id:
            text = " ".join(part.strip() for part in text.split(one.text, 1)).strip()
    return text


class CarriedAttachments:
    def __init__(
        self,
        box: CallAttachments,
        llm: StatelessLLMStream,
        text: str,
        tell: Callable[[Any], None],
    ) -> None:
        self._box = box
        self._llm = llm
        self._text = text
        self._tell = tell
        self._taken: Taken | None = None

    def __bool__(self) -> bool:
        """Whether the message has any with it that aren't settled yet."""
        return self._taken is not None and bool(self._taken.items)

    async def take(self, typed: list[Typed] | None = None) -> None:
        """Put on the request what goes with it. Cancelled, it takes nothing.

        Spoken words take what is in the box. ``typed`` ones say what is theirs,
        and what they name never enters the box, so no other message gets it.
        """
        named = [
            asset
            for one in typed or []
            if isinstance(one.attachments, list)
            for asset in one.attachments
        ]
        uses_box = not typed or any(one.attachments is True for one in typed)
        if not named and not (uses_box and self._box):
            return
        taken = await self._box.take() if uses_box and self._box else Taken()
        taken.items += [
            ora.BawtHubAttachment(
                type="bawthub.attachment",
                key=f"named:{asset}",
                status="ready",
                attachment_id=asset,
            )
            for asset in dict.fromkeys(named)
        ]
        self._taken = self._llm.attachments = taken
        if self._box.going_out:
            self._tell_claimed()

    def outcome(self, exc: BaseException) -> ora.PromptOutcome:
        """What ``exc`` says of a message that wasn't accepted before it."""
        if (
            not self._llm.request_sent
            or refused_before_admission(exc)
            or 400 <= (http_status(exc) or 0) < 500
        ):
            return "refused"
        return "unsure"

    def settle(self, exc: BaseException | None = None) -> None:
        """The message is in, or ``exc`` ended it.

        The box empties only when the message is in, so whatever ends the call
        before then, a hang-up too, leaves them there.
        """
        if self._taken is None:
            return
        done, self._taken = self._taken, None
        if exc is not None and (
            not self._llm.request_sent or refused_before_admission(exc)
        ):
            self._box.give_back(done)
            if done.items:
                self._tell_claimed()
            return
        self._box.gone(done)
        if not done.items and not done.unsent:
            return
        # Any other 4xx turned the message itself down. The box keeps its
        # attachments, but they don't go again by themselves: one that can't be
        # accepted would fail every message after it.
        rejected = exc is not None and 400 <= (http_status(exc) or 0) < 500
        keys = [item.key for item in done.items]
        self._tell(
            ora.BawtHubAttachmentsSent(
                keys=[] if rejected else keys,
                unsent=done.unsent,
                rejected=keys if rejected else [],
                user_message_id=self._llm.user_message_id,
                text=self._text,
            )
        )
        if self._box.going_out:
            self._tell_claimed()  # the page let go of every claim just now

    def _tell_claimed(self) -> None:
        self._tell(ora.BawtHubAttachmentsClaimed(keys=self._box.going_out))
