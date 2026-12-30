"""Moves a call between Narrator and the bot's own voice while it runs (TASK-4742).

The one taking over is connected first, while the other still talks, so a call never
ends up with neither. It takes the call as soon as nothing is being said, and hears
the caller again from the end of the last line: what they began meanwhile is its own
to answer, and the other one lets go of those words.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable
from typing import TYPE_CHECKING

import bawthub.openai_realtime_api_events as ora
from bawthub.constants import SAMPLE_RATE, SAMPLES_PER_FRAME
from bawthub.live_voice.front import LiveFront
from bawthub.live_voice.provider import NotConnected

if TYPE_CHECKING:
    from bawthub.handler import BawtHubHandler

logger = logging.getLogger(__name__)

# The page waits a little longer than this for its answer.
CONNECT_SEC = 7.0
# The recognizer's words come up to this long after they are said.
WORDS_BEHIND_SEC = 0.6
CANT_START = "OpenAI Narrator can't start right now."
CANT_LISTEN = (
    "Speech recognition isn't available, so OpenAI Narrator stays on this call."
)
CANT_SPEAK = (
    "The bot's own voice isn't available, so OpenAI Narrator stays on this call."
)
MOVED_ON = "The call moved to another chat first."


class WhoSpeaks:
    def __init__(self, call: BawtHubHandler) -> None:
        self._call = call
        self._moving: asyncio.Task[None] | None = None
        self._to: bool | None = None  # where that goes
        self._connected = False  # and whether it is only waiting for its turn
        self._told = False  # what the page last heard

    @property
    def narrator(self) -> bool:
        """Who speaks from the next line on."""
        if self._connected:
            return bool(self._to)
        return self._call.front is not None

    async def ask(self, narrator: bool) -> None:
        """The caller chose. The page is told once it is certain, or why it isn't."""
        call = self._call
        if self._to == narrator:
            if self._connected:
                await self.tell()
            return  # else it is told when connected
        self.cancel()
        if self.narrator == narrator or not call.tts_mode:
            call.narrator = narrator
            await self._say(narrator)
            return
        self._to = narrator
        self._moving = asyncio.create_task(
            self._to_narrator() if narrator else self._to_own_voice()
        )
        self._moving.add_done_callback(self._done)

    def cancel(self) -> None:
        moving = self._moving
        self._forget()
        if moving is not None:
            moving.cancel()

    def _forget(self) -> None:
        self._moving = self._to = None
        self._connected = False

    async def chat_changed(self) -> None:
        """The call goes on in another chat, so a change under way was for the old one."""
        unanswered = self._to is not None and not self._connected
        self.cancel()
        if unanswered:
            await self._say(self.narrator, MOVED_ON)

    async def tell(self, *, changed: bool = False) -> None:
        """Tell the page who speaks from here on; ``changed``: only if that is news."""
        if not changed or self.narrator != self._told:
            await self._say(self.narrator)

    async def _say(self, narrator: bool, error: str = "") -> None:
        self._told = narrator
        await self._call.output_queue.put(ora.BawtHubNarrator(on=narrator, error=error))

    def _done(self, task: asyncio.Task[None]) -> None:
        if self._moving is task:
            self._forget()
        if not task.cancelled() and (exc := task.exception()) is not None:
            logger.error("Changing who speaks failed", exc_info=exc)

    async def _stay(self, error: str) -> None:
        self._to = None
        await self._say(self.narrator, error)

    async def _ready(self) -> None:
        self._connected = True
        await self.tell()

    async def _to_narrator(self) -> None:
        call = self._call
        front = LiveFront(call, asked=True)
        since_i = max(
            (i for i, m in enumerate(call.chatbot.chat_history) if m["role"] == "user"),
            default=0,
        )
        taken = False
        try:
            try:
                async with asyncio.timeout(CONNECT_SEC):
                    await front.open()
            except NotConnected as exc:
                logger.warning("Narrator can't start (bot=%s): %s", call.bot_id, exc)
                return await self._stay(str(exc))
            except Exception:
                logger.exception("Narrator can't start (bot=%s)", call.bot_id)
                return await self._stay(CANT_START)
            await self._ready()
            start_sec = await self._turn(self._own_voice_done)
            # Nothing may be awaited from here until the call has its new front.
            taken, call.narrator, call.front = True, True, front
            front.start()
            now = call.audio_received_sec()
            missed = call.voice_filter.audio_between(start_sec, now)
            for at in range(0, missed.size, SAMPLES_PER_FRAME):
                frame = missed[at : at + SAMPLES_PER_FRAME]
                front.hear(start_sec + (at + frame.size) / SAMPLE_RATE, frame)
        finally:
            if not taken:
                front.close_later()
        self._forget()  # it is done; asking again can't stop it here
        logger.info("Narrator takes over (bot=%s)", call.bot_id)
        said = call.chatbot.chat_history[since_i:]
        if call.chatbot.conversation_state() == "user_speaking":
            said = said[:-1]
            await call.discard_user_turn()
        await front.takes_over(said)

    async def _to_own_voice(self) -> None:
        call = self._call
        fresh = await call.stt_link.dial()
        if fresh is None:
            return await self._stay(CANT_LISTEN)
        try:
            if not await call.prepare_voice(warn=False):
                return await self._stay(CANT_SPEAK)
            await self._ready()
            start_sec = await self._turn(
                lambda: call.front.done_from() if call.front is not None else None
            )
            front, call.front = call.front, None
            assert front is not None
            call.narrator = False
            call.stt_link.take_over(fresh, start_sec)
            fresh = None
            call.waiting_for_user_start_time = start_sec
        finally:
            if fresh is not None:
                await fresh.shutdown()
        self._forget()
        logger.info("The bot's own voice takes over (bot=%s)", call.bot_id)
        if front.let_go_of_words():
            await call.output_queue.put(ora.BawtHubUtteranceDiscarded())
        front.close_later()
        await call.set_phase("listening")

    async def _turn(self, done_from: Callable[[], float | None]) -> float:
        """Wait until nothing is being said; gives where the next one listens from."""
        self._free_since: float | None = None
        while (start_sec := done_from()) is None:
            await asyncio.sleep(0.05)
        return max(0.0, start_sec)

    def _own_voice_done(self) -> float | None:
        call = self._call
        now = call.audio_received_sec()
        if (
            not call.nothing_left_to_say()
            or call.barge_in.reply_playing_at(now)
            or call.chatbot.conversation_state() == "bot_speaking"
        ):
            self._free_since = None
            return None
        if self._free_since is None:
            self._free_since = now
        if now - self._free_since < WORDS_BEHIND_SEC:
            return None
        if call.chatbot.conversation_state() == "waiting_for_user":
            return max(self._free_since, now - 2 * WORDS_BEHIND_SEC)
        if call.paused or call.turn_carried_text or not call.turn_word_secs:
            return None  # words that can't be heard again go out as they are
        return call.stt_link.speech_start(call.turn_word_secs[0])
