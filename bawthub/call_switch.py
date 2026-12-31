"""TASK-4241: a live call moves to another bot without a hang-up.

The bot on the call asks for it with a tool, because the caller asked to talk to
the other one, or the caller picks it by hand. The page is asked first: it knows
the new bot's voice and which of its conversations is open. Then the old bot's
reply ends early, its turn left to finish on its own, and in one step the call is
the new bot's.

The call itself says who is on now (TASK-4754). The bot isn't asked for that: it may be
in the middle of long work, which goes on. The line is the call's, so it is never kept
as the bot's message; the bot is told of it with the caller's first words.

Until that step the words said still belong to the old bot; nothing is sent to
either one meanwhile, so each word goes out exactly once.
"""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass, field
from logging import getLogger
from typing import TYPE_CHECKING, Any, Literal

from fastapi import APIRouter
from pydantic import BaseModel, ConfigDict, Field

import bawthub.openai_realtime_api_events as ora
from bawthub.bot_profile import (
    call_bot_profile,
    is_private,
    pickup_line,
    usual_speaker,
)
from bawthub.call_windows import call_windows
from bawthub.llm.llm_utils import stop_read
from bawthub.reply import Reply
from bawthub.tts import call_follow
from bawthub.voice_sessions import voice_sessions

if TYPE_CHECKING:
    from bawthub.handler import BawtHubHandler

logger = getLogger(__name__)
router = APIRouter()

# A page that can't answer (closed, or a call screen that knows nothing of
# this) leaves the call where it is.
PAGE_ANSWER_SEC = 4.0
# What the old bot already said may play out this long, then it is cut.
LAST_WORDS_SEC = 8.0
REPLY_CHECK_SEC = 0.02

Refused = Literal[
    "not_on_call", "not_asked", "busy", "bot_unavailable", "page_unavailable"
]


@dataclass(eq=False)
class _Pending:
    bot_id: str
    agent_bot: bool
    speaker: ora.Speaker
    # Carries the old bot's note. None when picked by hand.
    ticket: str | None
    bare_ticket: str | None
    switch_id: str = field(default_factory=lambda: uuid.uuid4().hex)
    page: asyncio.Future[ora.BawtHubCallSwitchReady] = field(
        default_factory=lambda: asyncio.get_running_loop().create_future()
    )
    settled: asyncio.Event = field(default_factory=asyncio.Event)
    # What the caller typed or pressed meanwhile, for whoever has the call then.
    waiting: list[Callable[[], Awaitable[Any]]] = field(default_factory=list)


class CallSwitch:
    """One call's moves between bots."""

    def __init__(self, call: BawtHubHandler) -> None:
        self._call = call
        self._pending: _Pending | None = None
        self._asked = voice_sessions.asked_by(call.page_id)
        self._tasks: set[asyncio.Task[None]] = set()
        # Goes out with the first message to the bot this call was moved to.
        self.ticket: str | None = None
        # What the call said when that bot came on, once it has said it.
        self.pickup_said: str | None = None
        self._moved_by = ""  # the move that put this bot on the call
        self._last_pick = ""

    def can_go_to(self, profile: dict[str, Any] | None) -> bool:
        return profile is not None and not (
            self._call.open_bots_only and is_private(profile)
        )

    @property
    def pending(self) -> bool:
        return self._pending is not None

    async def settled(self) -> None:
        if self._pending is not None:
            await self._pending.settled.wait()

    def defer(self, run: Callable[[], Awaitable[Any]]) -> bool:
        """Keep a caller's action for after the move. False when there is none."""
        if self._pending is None:
            return False
        self._pending.waiting.append(run)
        return True

    def words_sent(self, message_id: str) -> None:
        """The caller's own words went out as this message."""
        if message_id:
            self._asked.append(message_id)

    def asked_in(self, message_ids: list[str]) -> bool:
        return any(message_id in self._asked for message_id in message_ids)

    def brought_by(self, switch_id: str) -> bool:
        """Whether the call is still where this move put it."""
        return self._pending is None and self._moved_by == switch_id

    def ticket_used(self, ticket: str) -> None:
        if self.ticket == ticket:
            self.ticket = None

    async def request(
        self,
        bot_id: str,
        *,
        agent_bot: bool,
        speaker: ora.Speaker,
        ticket: str | None,
        bare_ticket: str | None,
    ) -> Refused | None:
        """Start moving the call; None once the page has agreed."""
        if self._pending is not None:
            return "busy"
        pending = self._pending = _Pending(
            bot_id, agent_bot, speaker, ticket, bare_ticket
        )
        await self._call.output_queue.put(
            ora.BawtHubCallSwitchPrepare(switch_id=pending.switch_id, bot_id=bot_id)
        )
        try:
            page = await asyncio.wait_for(pending.page, PAGE_ANSWER_SEC)
        except TimeoutError:
            logger.info("Call not moved: the page did not answer")
            self._settle(pending)
            return "page_unavailable"
        except asyncio.CancelledError:
            self._settle(pending)
            raise
        if self._pending is not pending or self._call.ended:
            self._settle(pending)
            return "not_on_call"
        # Now, not when the move gets its turn: the old bot goes on writing as
        # soon as it has this answer.
        self._call.reply.handed_off.set()
        self._spawn(self._move(pending, page))
        return None

    def pick(self, bot_id: str) -> None:
        """TASK-4740: the caller picked this bot by hand; the last pick counts.

        Runs beside the page's messages, because the page's answer is one.
        """
        self._last_pick = pick = uuid.uuid4().hex
        self._spawn(self._go_to_picked(bot_id, pick))

    async def _go_to_picked(self, bot_id: str, pick: str) -> None:
        call = self._call
        profile = await call_bot_profile(bot_id)
        if self._last_pick != pick or call.ended:
            return
        reason: Refused | None = "bot_unavailable"
        if profile is not None and self.can_go_to(profile):
            self.cancel()
            if bot_id == call.bot_id:
                return
            reason = await self.request(
                bot_id,
                agent_bot=bool(profile.get("agent_backend")),
                speaker=usual_speaker(profile),
                ticket=None,
                bare_ticket=None,
            )
        if reason is None or self._last_pick != pick or call.ended:
            return
        logger.info("Call with bot=%s not moved to %s: %s", call.bot_id, bot_id, reason)
        await call.output_queue.put(
            ora.BawtHubCallSwitchRefused(bot_id=bot_id, reason=reason)
        )

    def page_ready(self, answer: ora.BawtHubCallSwitchReady) -> None:
        pending = self._pending
        if (
            pending is not None
            and pending.switch_id == answer.switch_id
            and not pending.page.done()
        ):
            pending.page.set_result(answer)

    def cancel(self) -> None:
        """The caller chose a bot by hand meanwhile."""
        self.ticket = self.pickup_said = None
        self._moved_by = ""
        self._asked.clear()
        if self._pending is not None:
            self._settle(self._pending)

    def close(self) -> None:
        for task in self._tasks:
            task.cancel()

    async def _move(self, pending: _Pending, page: ora.BawtHubCallSwitchReady) -> None:
        call = self._call
        by_hand = pending.ticket is None
        try:
            while True:
                await self._let_finish(call.reply, 0 if by_hand else LAST_WORDS_SEC)
                async with call.turn_transition_lock:
                    if self._pending is not pending or call.ended:
                        return
                    if call.turn_in_flight:
                        continue  # One was just starting; it ends the same way.
                    # TASK-4564: its ID may have changed since the caller asked.
                    profile = await call_bot_profile(pending.bot_id) or {}
                    pending.bot_id = await voice_sessions.settled_bot(
                        profile.get("slug") or pending.bot_id
                    )
                    # Named first, so its turning private from here on ends the call.
                    voice_sessions.call_changed_bot(self, pending.bot_id)
                    if not await voice_sessions.may_move(self):
                        return
                    if self._pending is not pending or call.ended:
                        return
                    private = call.session_id is not None or page.session_id is not None
                    await call.change_bot(
                        pending.bot_id,
                        agent_bot=pending.agent_bot,
                        speaker=pending.speaker,
                        voice=page.voice,
                        speech_rate=page.bot_speed,
                        session_id=page.session_id,
                    )
                    call_windows.call_changed_bot(call.page_id, pending.bot_id)
                    call_follow.follow_call(call.user_id or "", pending.bot_id)
                    self._asked.clear()
                    self._moved_by, self.pickup_said = pending.switch_id, None
                    self.ticket = pending.bare_ticket if private else pending.ticket
                    await call.output_queue.put(
                        ora.BawtHubCallSwitched(
                            switch_id=pending.switch_id, bot_id=pending.bot_id
                        )
                    )
                    break
        finally:
            acting = bool(pending.waiting)
            self._settle(pending)
        logger.info("Call moved to bot=%s", pending.bot_id)
        if not call.tts_mode:
            return
        await call.prepare_voice()
        if not acting and (line := await pickup_line(pending.bot_id)):
            await call.generate_response(line, pickup_for=pending.switch_id)

    async def _let_finish(self, reply: Reply, last_words_sec: float) -> None:
        """End the reply after the words it has said so far."""
        reply.handed_off.set()
        clock = asyncio.get_running_loop().time
        deadline = clock() + last_words_sec
        while not reply.over:
            if clock() >= deadline:
                await self._call.interrupt_bot(keep_unheard=False)
                reply.over = True
            await asyncio.sleep(REPLY_CHECK_SEC)

    def _settle(self, pending: _Pending) -> None:
        if self._pending is pending:
            self._pending = None
        pending.settled.set()
        waiting, pending.waiting = pending.waiting, []
        if waiting and not self._call.ended:
            self._spawn(self._act(waiting))

    async def _act(self, waiting: list[Callable[[], Awaitable[Any]]]) -> None:
        for run in waiting:
            await run()

    # -- the old bot's turn --------------------------------------------------

    async def until_handed_off(
        self, reply: Reply, stream: AsyncIterator[str]
    ) -> AsyncIterator[str]:
        """The reply's text, ending early when the call moves on.

        Dropping the stream would cancel the old bot's turn halfway, so the
        rest of it is read in the background and spoken by nobody.
        """
        source = aiter(stream)
        handed = asyncio.ensure_future(reply.handed_off.wait())
        read: asyncio.Future[str] | None = None
        try:
            while not reply.handed_off.is_set():
                read = asyncio.ensure_future(anext(source))
                await asyncio.wait({read, handed}, return_when=asyncio.FIRST_COMPLETED)
                if reply.handed_off.is_set():
                    return
                try:
                    text = read.result()
                except StopAsyncIteration:
                    read = None
                    return
                read = None
                yield text
            read = asyncio.ensure_future(anext(source))
        finally:
            handed.cancel()
            if read is not None:
                if reply.handed_off.is_set():
                    self._spawn(self._read_rest(source, read))
                else:
                    await stop_read(read)

    async def _read_rest(
        self, source: AsyncIterator[str], read: asyncio.Future[str]
    ) -> None:
        try:
            await read
            async for _text in source:
                pass
        except StopAsyncIteration:
            pass
        except asyncio.CancelledError:
            await stop_read(read)
            raise
        except Exception as exc:  # noqa: BLE001 - nobody is waiting for it
            logger.info("The old bot's turn ended early: %s", type(exc).__name__)

    def _spawn(self, work: Any) -> None:
        task = asyncio.create_task(work)
        self._tasks.add(task)
        task.add_done_callback(self._done)

    def _done(self, task: asyncio.Task[None]) -> None:
        self._tasks.discard(task)
        if not task.cancelled() and (exc := task.exception()) is not None:
            logger.error("Moving the call failed", exc_info=exc)


class SwitchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    user: str = Field(min_length=1)
    from_bot: str = Field(min_length=1)
    to_bot: str = Field(min_length=1)
    # The asking turn's messages; one must be something said in this call.
    message_ids: list[str]
    ticket: str
    bare_ticket: str


# Internal, like the other /v1/internal/voice routes (voice_sessions.py).
@router.post("/v1/internal/voice/calls/switch")
async def switch_call(body: SwitchRequest) -> dict[str, Any]:
    def refused(reason: Refused) -> dict[str, Any]:
        logger.info(
            "Call with bot=%s not moved to %s: %s", body.from_bot, body.to_bot, reason
        )
        return {"moved": False, "reason": reason}

    calls = voice_sessions.calls_with(body.user, body.from_bot)
    if not calls:
        return refused("not_on_call")
    asked = next(
        (c for c in calls if c.switch and c.switch.asked_in(body.message_ids)), None
    )
    if asked is None or asked.switch is None:
        return refused("not_asked")
    profile = await call_bot_profile(body.to_bot)
    if profile is None or not asked.switch.can_go_to(profile):
        return refused("bot_unavailable")
    reason = await asked.switch.request(
        body.to_bot,
        agent_bot=bool(profile.get("agent_backend")),
        speaker=usual_speaker(profile),
        ticket=body.ticket,
        bare_ticket=body.bare_ticket,
    )
    return refused(reason) if reason else {"moved": True}
