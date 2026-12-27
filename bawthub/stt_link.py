"""A call's connection to speech recognition, and how it survives a restart."""

from __future__ import annotations

import asyncio
import math
import time
from logging import getLogger
from typing import TYPE_CHECKING, cast

import numpy as np
import websockets

from bawthub.constants import (
    FINAL_ONLY_STT_PROVIDERS,
    FRAME_TIME_SEC,
    PUNCTUATING_STT_PROVIDERS,
    SAMPLE_RATE,
    SAMPLES_PER_FRAME,
    STT_DELAY_SEC,
    STT_LAST_WORD_SEC,
    STT_PROVIDER,
)
from bawthub.exceptions import MissingServiceUnavailable, make_ora_error
from bawthub.quest_manager import Quest
from bawthub.stt.speech_to_text import SpeechToText, connect_stt
from bawthub.timer import Stopwatch

if TYPE_CHECKING:
    from bawthub.handler import BawtHubHandler

logger = getLogger(__name__)

# TASK-3474: an input frame at or above this RMS is audible (speech is
# ~0.02–0.2; a noise-suppressed idle mic reads ~0).
STT_DEAF_LEVEL = 0.02
# Seconds of audible input with no STT word before the STT counts as deaf;
# doubles after each reconnect that hears nothing (steady music, a fan).
STT_DEAF_AUDIBLE_SEC = 6.0
STT_DEAF_MAX_SEC = 60.0
STT_RECONNECT_TIMEOUT_SEC = 5.0
# When the STT drops the call (it restarted), dial again this often, for this
# long; loading its model takes tens of seconds. After that the call ends.
STT_LOST_RETRY_SEC = 1.0
STT_LOST_GIVE_UP_SEC = 90.0


class SttLink:
    """One call's recognizer: connecting, flushing, and mapping its clock.

    The call reads the words itself (``stt_loop``).
    """

    def __init__(self, call: BawtHubHandler) -> None:
        self._call = call
        self.last_message_time: float = 0
        self.end_of_flush_time: float | None = None
        self.flush_timer = Stopwatch()
        self.flush_sec = STT_DELAY_SEC  # audio the current flush waits for
        # TASK-2826: silence we pad into the STT at each flush, as
        # (STT-clock start, seconds). The STT's word times count it, the
        # input clock doesn't, so without this every turn pushed the gate's
        # lookup ~0.6 s further ahead until real words read as silence.
        self.padding: list[tuple[float, float]] = []
        # TASK-3474: input-clock time the current STT connection started at
        # (0 for the first one; later after a mid-call reconnect).
        self.input_offset_sec = 0.0
        self._clock_owner: SpeechToText | None = None
        # TASK-3474: audible mic audio the STT got since its last word. A
        # live, loud mic with no words for this long means the STT went deaf
        # mid-call; it is logged and the STT reconnected.
        self._deaf_watch: tuple[int, int] = (0, 0)  # (id(stt), received_words)
        self._audible_without_words_sec = 0.0
        self._deaf_limit_sec = STT_DEAF_AUDIBLE_SEC
        self.reconnect_task: asyncio.Task[None] | None = None
        # True while the old STT closes and the new one starts.
        self.swapping = False
        # True while a reconnect is only dialling, so hanging up may cancel it.
        self._dialling = False
        # Where stt_loop is, so a deaf report can tell a stuck loop apart.
        self.loop_stage = "idle"
        # The marker that ends the discarded live guess; None when none is due.
        self.start_over_marker: int | None = None
        self._start_over_count = 0
        self.provider = STT_PROVIDER
        # Known per provider, or seen in this call: Vosk never punctuates.
        self.punctuates = self.provider in PUNCTUATING_STT_PROVIDERS

    @property
    def started(self) -> bool:
        """Whether this call has a recognizer, or is connecting one."""
        return self.swapping or "stt" in self._call.quest_manager.quests

    @property
    def stt(self) -> SpeechToText | None:
        if self.swapping:
            return None  # TASK-3474: nothing may use the closing connection
        try:
            quest = self._call.quest_manager.quests["stt"]
        except KeyError:
            return None
        return cast(Quest[SpeechToText], quest).get_nowait()

    async def prompt(self, reply: str) -> None:
        """Hand the bot's reply to the recognizer as context for the answer.

        Only Whisper uses it (as its initial prompt). Best effort: a lost
        prompt only costs accuracy, so it must never break the turn.
        """
        if not reply.strip():
            return
        try:
            stt = self.stt  # A failed STT quest re-raises here.
            if stt is not None:
                await stt.send_prompt(reply)
        except Exception:
            logger.warning("Could not send the reply prompt to STT", exc_info=True)

    async def join_reconnect(self) -> None:
        """TASK-3474: let a mid-call STT swap finish before teardown.

        Cancelling it could interrupt the old socket's close and drop the
        cleanup that releases its GPU claim; every step it awaits is bounded.
        One that is still dialling has nothing to finish and is cancelled.
        """
        task = self.reconnect_task
        if task is not None and not task.done():
            if self._dialling:
                task.cancel()
            await asyncio.wait({task})

    async def start_up(self, connected: SpeechToText | None = None):
        async def _init() -> SpeechToText:
            stt = connected if connected is not None else await connect_stt()
            self.provider = stt.provider
            self.punctuates = self.provider in PUNCTUATING_STT_PROVIDERS
            return stt

        async def _run(stt: SpeechToText):
            await self._call.stt_loop(stt)

        async def _close(stt: SpeechToText):
            await stt.shutdown()

        quest = await self._call.quest_manager.add(Quest("stt", _init, _run, _close))
        # We want to be sure to have the STT before starting anything.
        await quest.get()

    def watch_deafness(
        self, stt: SpeechToText, amplitude: float, n_samples: int
    ) -> None:
        """TASK-3474: reconnect an STT that hears a loud mic but gives no words."""
        if amplitude < STT_DEAF_LEVEL:
            return  # only audible frames count; quiet ones change nothing
        seen = (id(stt), stt.received_words)
        if seen != self._deaf_watch:
            if seen[0] == self._deaf_watch[0]:
                # A real word on this connection: it hears fine.
                self._deaf_limit_sec = STT_DEAF_AUDIBLE_SEC
            self._deaf_watch = seen
            self._audible_without_words_sec = 0.0
            return
        self._audible_without_words_sec += n_samples / self._call.input_sample_rate
        if self._audible_without_words_sec < self._deaf_limit_sec:
            return
        if self.reconnect_task is not None and not self.reconnect_task.done():
            return
        step_age = (
            f"{time.monotonic() - stt.last_step_at:.1f}s"
            if stt.last_step_at is not None
            else "never"
        )
        logger.warning(
            "STT deaf (bot=%s): %.1fs of audible mic audio, no word "
            "(peak level %.3f, words this connection %d, last STT step %s ago, "
            "STT behind input %.1fs, reader at %s); reconnecting STT",
            self._call.bot_id,
            self._audible_without_words_sec,
            self._call.input_peak_rms,
            stt.received_words,
            step_age,
            stt.sent_samples / self._call.input_sample_rate - stt.current_time,
            self.loop_stage,
        )
        self._audible_without_words_sec = 0.0
        self._deaf_limit_sec = min(self._deaf_limit_sec * 2, STT_DEAF_MAX_SEC)
        self.reconnect_task = asyncio.create_task(self._reconnect())

    def lost(self, stt: SpeechToText) -> None:
        """The STT closed its connection mid-call (it restarted): get a new one."""
        if self._call.ended or self.swapping or self.stt is not stt:
            return  # we closed it ourselves
        logger.warning("STT connection lost mid-call (bot=%s)", self._call.bot_id)
        # Nothing may use the dead connection while a new one is on its way.
        self.swapping = True
        if self.end_of_flush_time is not None:
            # The words of the turn being flushed are all we will get; send them.
            self.end_of_flush_time = None
            self._call.review.start_submit()
        running = self.reconnect_task
        if running is not None:
            # A deaf-watch reconnect may still be dialling.
            running.cancel()
        self.reconnect_task = asyncio.create_task(self._replace_lost())

    async def _replace_lost(self) -> None:
        """Dial until the STT is back; end the call with a reason if it isn't."""
        give_up_at = time.monotonic() + STT_LOST_GIVE_UP_SEC
        told = False
        while True:
            if self._call.ended:
                return
            fresh = await self._dial()
            if fresh is not None:
                break
            if time.monotonic() >= give_up_at:
                self._call.quest_manager.fail(MissingServiceUnavailable("stt"))
                return
            if not told:
                told = True
                await self._call.output_queue.put(
                    make_ora_error(
                        type="warning",
                        message="Speech recognition is restarting. "
                        "I can't hear you for a moment.",
                    )
                )
            self._dialling = True
            try:
                await asyncio.sleep(STT_LOST_RETRY_SEC)
            finally:
                self._dialling = False
        await self._swap(fresh)

    async def _dial(self) -> SpeechToText | None:
        self._dialling = True
        try:
            return await asyncio.wait_for(connect_stt(), STT_RECONNECT_TIMEOUT_SEC)
        except Exception as exc:
            logger.warning("STT reconnect failed: %r", exc)
            return None
        finally:
            self._dialling = False

    async def _reconnect(self) -> None:
        """Swap in a fresh STT connection mid-call (TASK-3474)."""
        fresh = await self._dial()
        if fresh is None:
            return
        if self.end_of_flush_time is not None:
            # A turn is being flushed on the old connection; retry later.
            logger.info("STT reconnect skipped: a turn is being flushed")
            await fresh.shutdown()
            return
        await self._swap(fresh)

    async def _swap(self, fresh: SpeechToText) -> None:
        # Frames stop going to the old STT before its socket starts closing.
        self.swapping = True
        try:
            old = self._call.quest_manager.quests.get("stt")
            if old is not None and old.task is not None:
                # A reader stuck in a word must not run on into the new clock.
                old.task.cancel()
            self.padding = []
            self.last_message_time = 0.0
            self.loop_stage = "idle"
            try:
                await self.start_up(connected=fresh)
            except BaseException:
                # The call ended mid-swap: don't leak the fresh connection.
                quest = self._call.quest_manager.quests.get("stt")
                if quest is None or quest.get_nowait() is not fresh:
                    await asyncio.shield(fresh.shutdown())
                raise
        finally:
            self.swapping = False
        logger.info("STT reconnected mid-call (bot=%s)", self._call.bot_id)

    async def flush(self, stt: SpeechToText, *, mid_speech: bool = False) -> None:
        """Get the turn's last words out of the recognizer.

        ``mid_speech``: no pause came first (Send now), so a word may only just
        have been said and needs longer to come out (TASK-4035).
        """
        self.flush_sec = stt.delay_sec
        if mid_speech and self.provider not in FINAL_ONLY_STT_PROVIDERS:
            self.flush_sec += STT_LAST_WORD_SEC
        self.end_of_flush_time = stt.current_time + self.flush_sec
        self.flush_timer = Stopwatch()
        try:
            if self.provider in FINAL_ONLY_STT_PROVIDERS:
                # Vosk publishes only final words; Moshi's 0.5 s silence padding
                # is shorter than Vosk's endpoint. Finalize before the padding.
                # Account for queued input too: a stale receive clock must never
                # allow generation before the marker's final words are consumed.
                self.end_of_flush_time = (
                    stt.sent_samples / SAMPLE_RATE - STT_DELAY_SEC + stt.delay_sec
                )
                await stt.send_marker(0)
            num_frames = int(math.ceil(self.flush_sec / FRAME_TIME_SEC)) + 1
            zero = np.zeros(SAMPLES_PER_FRAME, dtype=np.float32)
            self.padding.append(
                (stt.sent_samples / SAMPLE_RATE, num_frames * FRAME_TIME_SEC)
            )
            for _ in range(num_frames):
                await stt.send_audio(zero)
        except websockets.ConnectionClosed:
            self.lost(stt)

    def to_input_sec(self, stt_sec: float) -> float:
        """Map an STT word time onto the input-audio clock (TASK-2826)."""
        padded = sum(
            min(duration, stt_sec - start)
            for start, duration in self.padding
            if stt_sec > start
        )
        return self.input_offset_sec + stt_sec - padded

    def forget_start_over_marker(self) -> None:
        """A new STT connection never echoes a marker sent to an old one."""
        self.start_over_marker = None

    async def end_live_guess(self) -> None:
        """Make a final-only STT finish the discarded speech now.

        Its live guess has no word times and would keep showing the old words.
        """
        if self.provider not in FINAL_ONLY_STT_PROVIDERS or self.swapping:
            return
        self._start_over_count += 1
        try:
            stt = self.stt  # A failed STT quest re-raises here.
            if stt is not None:
                self.start_over_marker = self._start_over_count
                await stt.send_marker(self.start_over_marker)
        except Exception:
            self.start_over_marker = None
            logger.warning("Could not end the live guess", exc_info=True)

    async def send_frame(self, stt: SpeechToText, array: np.ndarray) -> bool:
        """Send one mic frame, already counted on the input clock.

        False when the connection turned out to be gone.
        """
        if stt is not self._clock_owner:
            # TASK-3474: a (re)connected STT counts from zero at this frame.
            self._clock_owner = stt
            self.input_offset_sec = (
                self._call.n_samples_received - array.shape[0]
            ) / self._call.input_sample_rate
        try:
            await stt.send_audio(array)
        except websockets.ConnectionClosed:
            self.lost(stt)
            return False
        return True
