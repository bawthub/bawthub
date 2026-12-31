"""Keeps other bots' messages waiting while a live call is being talked on (TASK-4807).

From the caller's first word until the call has been quiet for a while, llm-bawt
starts no other bot's message for the bot they are talking to. What the caller
says is never held.
"""

from __future__ import annotations

import asyncio
import time
import uuid
from logging import getLogger
from typing import TYPE_CHECKING

from bawthub.connections import service_headers
from bawthub.llm_client import FAILURES, request_json

if TYPE_CHECKING:
    from bawthub.handler import BawtHubHandler

logger = getLogger(__name__)

# The conversation is over once nobody has said anything for this long.
CONVERSATION_QUIET_S = 15.0
CHECK_S = 0.25
# A lost voice server can't keep a bot waiting longer than this.
HOLD_S = 60.0
RENEW_S = 20.0
RETRY_S = 5.0

_releases: set[asyncio.Task[bool]] = set()


class CallHold:
    """One call's hold on the bot it is talking to."""

    def __init__(self, call: BawtHubHandler) -> None:
        self._call = call
        self._id = uuid.uuid4().hex
        self._bot = ""  # the bot held now
        self._renew_at = 0.0
        self._task: asyncio.Task[None] | None = None

    def start(self) -> None:
        self._task = asyncio.create_task(self._watch(), name="call_hold")

    def close(self) -> None:
        """Let the bot go without holding up a hang-up."""
        if self._task is not None:
            self._task.cancel()
        if self._bot:
            release = asyncio.create_task(self._post(self._bot, 0))
            self._bot = ""
            _releases.add(release)
            release.add_done_callback(_releases.discard)

    async def _watch(self) -> None:
        while True:
            await self.sync()
            await asyncio.sleep(CHECK_S)

    async def sync(self) -> None:
        bot = (self._call.bot_id or "") if self._call.in_conversation() else ""
        if self._bot and bot != self._bot:
            left, self._bot = self._bot, ""
            await self._post(left, 0)
        now = time.monotonic()
        if bot and (bot != self._bot or now >= self._renew_at):
            self._bot, self._renew_at = bot, now + RENEW_S
            if not await self._post(bot, HOLD_S):
                self._renew_at = now + RETRY_S

    async def _post(self, bot_id: str, seconds: float) -> bool:
        body = {"bot_id": bot_id, "call_id": self._id, "seconds": seconds}
        try:
            await request_json(
                "POST",
                "/v1/internal/live-voice/hold",
                deadline=3,
                json=body,
                headers=service_headers(),
            )
        except FAILURES as exc:
            logger.warning(
                "Holding %s's other messages for the call failed: %r", bot_id, exc
            )
            return False
        return True
