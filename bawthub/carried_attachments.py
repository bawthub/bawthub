"""What one message takes from the caller's box, until it is known to be in (TASK-3867).

Used by a call in the bot's own voice and one Narrator speaks on (TASK-4749).
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

import bawthub.openai_realtime_api_events as ora
from bawthub.call_attachments import CallAttachments, Taken
from bawthub.llm.llm_utils import (
    StatelessLLMStream,
    http_status,
    refused_before_admission,
)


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

    async def take(self) -> None:
        """Put what is in the box on the request. Cancelled, it takes nothing."""
        if not self._box:
            return
        self._taken = self._llm.attachments = await self._box.take()
        if self._taken.items:
            self._tell_claimed()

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
