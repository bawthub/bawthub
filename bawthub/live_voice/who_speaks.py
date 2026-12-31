"""Changes who speaks on a call while it runs (TASK-4742).

The bot's own voice says either its whole reply or a short version of it, and may
go from one to the other with any reply (TASK-4751). OpenAI Narrator is another
voice that also listens, so moving to or from it is a handover: the one taking over
is connected first, while the other still talks, so a call never ends up with
neither. It takes the call as soon as nothing is being said, and hears the caller
again from the end of the last line: what they began meanwhile is its own to answer,
and the other one lets go of those words. OpenAI Narrator doesn't stay for work the
bot is still at: the bot's own voice says what comes of it (TASK-4918).
"""

from __future__ import annotations

import asyncio
import logging
import time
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
CANT_NARRATE = "Narrator isn't available, so replies are read out in full."
MOVED_ON = "The call moved to another chat first."


class WhoSpeaks:
    def __init__(self, call: BawtHubHandler) -> None:
        self._call = call
        self._moving: asyncio.Task[None] | None = None
        self._to: ora.Speaker | None = None  # where that goes
        self._connected = False  # and whether OpenAI Narrator only waits for its turn
        # When OpenAI Narrator was asked to go and the bot's own voice was ready; 0: not.
        self.leaving_since = 0.0
        self._told: ora.Speaker = "bot"  # what the page last heard

    @property
    def speaker(self) -> ora.Speaker:
        """Who speaks from the next line on."""
        if self._connected and self._to is not None:
            return self._to
        if self._call.front is not None:
            return "openai"
        return "narrator" if self._call.chosen_speaker == "narrator" else "bot"

    async def ask(self, speaker: ora.Speaker) -> None:
        """The caller chose. The page is told once it is certain, or why it isn't.

        The bot asks for OpenAI Narrator inside the reply that has to end first, so
        that is certain once connected; the bot's own voice only once it has the call.
        """
        call = self._call
        if self._to == speaker:
            if self._connected:
                await self.tell()
            return  # else it is told in time
        self.cancel()
        own_voice = call.front is None and speaker != "openai"
        if own_voice or self.speaker == speaker or not call.tts_mode:
            call.speaker = speaker
            await self._say(speaker)
            return
        self._to = speaker
        self._moving = asyncio.create_task(
            self._to_openai() if speaker == "openai" else self._to_own_voice(speaker)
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
        self.leaving_since = 0.0

    async def chat_changed(self) -> None:
        """The call goes on in another chat, so a change under way was for the old one."""
        unanswered = self._to is not None and not self._connected
        self.cancel()
        if unanswered:
            await self._say(self.speaker, MOVED_ON)

    async def tell(self, *, changed: bool = False) -> None:
        """Tell the page who speaks from here on; ``changed``: only if that is news."""
        if not changed or self.speaker != self._told:
            await self._say(self.speaker)

    async def cant_narrate(self) -> None:
        """The bot's short version can't be had, so it reads out its replies."""
        self._call.speaker = "bot"
        if self._to is None:
            await self._say("bot", CANT_NARRATE)

    async def _say(self, speaker: ora.Speaker, error: str = "") -> None:
        self._told = speaker
        await self._call.output_queue.put(
            ora.BawtHubSpeaker(speaker=speaker, error=error)
        )

    def _done(self, task: asyncio.Task[None]) -> None:
        if self._moving is task:
            self._forget()
        if not task.cancelled() and (exc := task.exception()) is not None:
            logger.error("Changing who speaks failed", exc_info=exc)

    async def _stay(self, error: str) -> None:
        self._to = None
        await self._say(self.speaker, error)

    async def _to_openai(self) -> None:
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
                logger.warning("Live voice can't start (bot=%s): %s", call.bot_id, exc)
                return await self._stay(str(exc))
            except Exception:
                logger.exception("Live voice can't start (bot=%s)", call.bot_id)
                return await self._stay(CANT_START)
            self._connected = True
            await self.tell()
            start_sec = await self._turn(self._own_voice_done)
            # Nothing may be awaited from here until the call has its new front.
            taken, call.speaker, call.front = True, "openai", front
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
        logger.info("OpenAI Narrator takes over (bot=%s)", call.bot_id)
        said = call.chatbot.chat_history[since_i:]
        if call.chatbot.conversation_state() == "user_speaking":
            said = said[:-1]
            await call.discard_user_turn()
        await front.takes_over(said)

    async def _to_own_voice(self, speaker: ora.Speaker) -> None:
        call = self._call
        fresh = await call.stt_link.dial()
        if fresh is None:
            return await self._stay(CANT_LISTEN)
        try:
            if not await call.prepare_voice(warn=False):
                return await self._stay(CANT_SPEAK)
            self.leaving_since = time.time()
            start_sec = await self._turn(
                lambda: call.front.done_from() if call.front is not None else None
            )
            front, call.front = call.front, None
            assert front is not None
            call.speaker = speaker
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
        await self.tell()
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
