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
    MIN_SILENCE_BEFORE_PAUSE_SEC,
    PUNCTUATING_STT_PROVIDERS,
    SAMPLE_RATE,
    SAMPLES_PER_FRAME,
    STT_DELAY_SEC,
    STT_LAST_WORD_SEC,
    STT_PROVIDER,
)
from bawthub.echo_match import tokens
from bawthub.exceptions import (
    MissingServiceAtCapacity,
    MissingServiceUnavailable,
    make_ora_error,
)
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
# A turn doesn't end on this much of it before a fresh connection was tried. The
# rest of a last word, and what is said while it is being read, stay under it.
STT_UNHEARD_SEC = 1.5
# This much of it in the middle of a turn gets one while the caller still talks.
# A long word ("deteriorations") gives nothing until it is over: in 14 minutes of
# clear reading, 30 waits passed 1 s and none 2 s (TASK-4990). A try in vain
# takes a second slot, which another call may need.
STT_STALL_SEC = 2.0
# TASK-4875: with no turn started, this much is enough once the caller stops: any
# word would have come by then. "Did anything fail so far?" is 1.4 s of sound.
UNHEARD_SHORT_SEC = 0.4
# With no turn started, sounds further apart than this are not one utterance.
UNHEARD_GAP_SEC = 2.0
UNHEARD_VOICE_SEC = 0.5  # the least audio a voice can be judged on
UNHEARD_CHECK_SEC = 1.5  # a stuck voice check must not hold the call up
# A connection fed silence can go deaf after about a minute, so the one from the
# last try is worth replacing after this long, even with no word heard on it.
UNHEARD_RETRY_SEC = 60.0
STT_RECONNECT_TIMEOUT_SEC = 5.0
# When the STT drops the call (it restarted), dial again this often, for this
# long; loading its model takes tens of seconds. After that the call ends.
STT_LOST_RETRY_SEC = 1.0
STT_LOST_GIVE_UP_SEC = 90.0
# A slot this call gave up is free within moments: dial this often, for this
# long, before telling the caller anything.
STT_SLOT_RETRY_SEC = 0.2
STT_SLOT_WAIT_SEC = 2.0
# TASK-4544: a new connection is first played what the old one gave no words
# for, at most this much of it. It is read several times faster than real time.
REPLAY_MAX_SEC = 30.0
# Leading quiet isn't replayed: frames under this level, up to this long before
# the first one over it.
REPLAY_QUIET_LEVEL = 0.005
REPLAY_LEAD_SEC = 0.5
# The replay starts that long before the last word heard, so the first missed
# word isn't cut into (the recognizer drops one that is). Two readings time a
# word this close together, and one split in two ends this long after its start.
REREAD_SAME_SEC = 0.1
REREAD_WORD_SEC = 0.6
# TASK-4583: after this long without a word the recognizer may no longer hear
# properly, so the turn's words are checked against the re-read.
LONG_QUIET_SEC = 30.0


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
        # TASK-4544: seconds of the current connection's audio that were a
        # replay, and when to stop waiting for it to read them.
        self._replayed_sec = 0.0
        self._replay_deadline = 0.0
        # The last word heard before the replay: its input-clock time, and what
        # of it the new connection hasn't given again yet.
        self._reread: tuple[float, list[str]] | None = None
        self._reread_count = 0  # words of this connection that were only that
        # Input-clock time before which nothing is replayed: that audio's turn
        # is over, or something else answered it.
        self.replay_floor_sec = 0.0
        # When the last word of the call was said (input clock), and how long this
        # connection had gone without one when the turn began.
        self.last_word_sec = 0.0
        self.quiet_before_turn_sec = 0.0
        # A misheard turn is replayed from here, not from the last word.
        self._hear_again_from: float | None = None
        self._retried_after = -1  # the call's word count at the last retry
        self._retried_sec = 0.0  # when that was, on the input clock
        # Speech at the caller's level, before any word started their turn: when
        # it began and last sounded (input clock), how much, at which word, and
        # when it became enough to act on without waiting for a pause.
        self._unheard: tuple[float, float, float] | None = None
        self._unheard_enough_sec = math.inf
        self._unheard_watch: tuple[int, int] = (0, 0)
        # When a silent stretch of a turn grew long enough, and when one was last
        # judged (input clock).
        self._stall_enough_sec: float | None = None
        self._stall_judged_sec = -math.inf
        # True while the old STT closes and the new one starts.
        self.swapping = False
        # True while a reconnect is only dialling, so hanging up may cancel it.
        self._dialling = False
        self._at_capacity = False  # whether the last failed dial found it full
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

    @property
    def catching_up(self) -> bool:
        """Whether words the caller already said may still be on their way."""
        if self.reconnect_task is not None and not self.reconnect_task.done():
            return True
        if time.monotonic() >= self._replay_deadline:
            return False
        stt = self.stt
        return stt is not None and stt.current_time < self._replayed_sec

    def retry_silence(self) -> bool:
        """The caller talked but no words came: try a fresh connection.

        False when that was already tried since the last word.
        """
        if (
            self.provider in FINAL_ONLY_STT_PROVIDERS  # words only after a pause
            or self._call.words_heard == self._retried_after
        ):
            return False
        self._retried_after = self._call.words_heard
        self._retried_sec = self._call.audio_received_sec()
        self._log_silent()
        self.reconnect_task = asyncio.create_task(self._reconnect())
        return True

    def _log_silent(self) -> None:
        logger.warning(
            "STT silent while the caller talks (bot=%s); reconnecting STT",
            self._call.bot_id,
        )

    def watch_unheard(
        self, stt: SpeechToText, amplitude: float, n_samples: int
    ) -> None:
        """TASK-4544: notice speech that gave no words before any turn began.

        Only a word starts the caller's turn, so ``determine_pause`` never sees
        the first thing they say when the recognizer misses all of it. That
        includes what they say to a bot still working on its reply (TASK-4875).
        """
        call = self._call
        now = call.audio_received_sec()
        seen = self._words_seen(stt)
        if (
            seen != self._unheard_watch
            or (
                call.chatbot.conversation_state() == "user_speaking"
                and not call.turn_in_flight
            )
            or call.paused
            or self.catching_up
            or self.provider in FINAL_ONLY_STT_PROVIDERS
        ):
            self._unheard_watch = seen
            self._unheard = None
            return
        gate = call.speaker_gate
        threshold = gate.threshold_db(now)
        if call.barge_in.reply_playing_at(now):
            loud = False  # may be the bot's echo; barge-in judges it
        elif threshold is None:
            loud = amplitude >= STT_DEAF_LEVEL
        else:
            loud = gate.peak_db(now, now) >= threshold
        start, last, spoken = self._unheard or (now, now, 0.0)
        if self._unheard is None or now - last > UNHEARD_GAP_SEC:
            start, last, spoken = now, now, 0.0
            self._unheard_enough_sec = math.inf
        if loud:
            spoken += n_samples / call.input_sample_rate
            last = now
            self._unheard = (start, last, spoken)
            if spoken >= STT_UNHEARD_SEC:
                self._unheard_enough_sec = min(self._unheard_enough_sec, now)
        answered = self.answered_sec(stt)
        # TASK-4758: someone who talks on, as after cutting a reply off, doesn't
        # wait for their first pause. One try until a word is heard.
        due = (
            answered >= self._unheard_enough_sec
            and call.words_heard != self._retried_after
        ) or (
            spoken >= UNHEARD_SHORT_SEC
            and now - last >= MIN_SILENCE_BEFORE_PAUSE_SEC
            and answered >= last
        )
        if due:
            self._unheard = None
            self.reconnect_task = asyncio.create_task(
                self._recover_unheard(seen, min(start, last - UNHEARD_VOICE_SEC), last)
            )

    def watch_stall(self, stt: SpeechToText) -> None:
        """TASK-4758: the recognizer went silent in the middle of a turn.

        It keeps stepping, so only the mic tells. Waiting for the turn's pause
        or for ``watch_deafness`` froze the caller's words for six seconds.
        """
        call = self._call
        now = call.audio_received_sec()
        if self.unheard_sec(stt) < STT_STALL_SEC:
            self._stall_enough_sec = None
            return
        if self._stall_enough_sec is None:
            self._stall_enough_sec = now
        if (
            self.answered_sec(stt) < self._stall_enough_sec
            or now - self._stall_judged_sec < STT_STALL_SEC
            or call.words_heard == self._retried_after  # already tried
            or call.chatbot.conversation_state() != "user_speaking"
            or call.turn_in_flight
            or call.paused
            or call.phase == "review"
            or call.review.submitting
            or self.catching_up
            or self.provider in FINAL_ONLY_STT_PROVIDERS
        ):
            return
        self._stall_judged_sec = now
        self.reconnect_task = asyncio.create_task(
            self._recover_unheard(self._words_seen(stt), now - STT_STALL_SEC, now)
        )

    async def _recover_unheard(
        self, seen: tuple[int, int], start_sec: float, end_sec: float
    ) -> None:
        """Try a fresh connection if that sound was the caller's voice."""
        voice = self._call.voice_filter
        try:
            score = await asyncio.wait_for(
                voice.score_over_playback(start_sec, end_sec), UNHEARD_CHECK_SEC
            )
        except TimeoutError:
            score = None
        stt = self.stt
        if stt is None or self._words_seen(stt) != seen:
            return  # its words came meanwhile
        known = score is not None and score >= voice.threshold
        if not known:
            if score is not None and voice.confirmed:
                logger.info("Sound without words isn't the caller: score %.2f", score)
                return
            # It may still be them: no voice to compare with, or another mic.
            # One try a minute until a word is heard: noise can't keep
            # reconnecting, nor use up the only try.
            now = self._call.audio_received_sec()
            if (
                self._call.words_heard == self._retried_after
                and now - self._retried_sec < UNHEARD_RETRY_SEC
            ):
                return
        self._retried_after = self._call.words_heard
        self._retried_sec = self._call.audio_received_sec()
        self._log_silent()
        await self._reconnect()

    def note_word(self, word_sec: float, *, first: bool) -> None:
        """A word of the caller's; ``first`` when it starts their turn."""
        if first:
            self.quiet_before_turn_sec = word_sec - max(
                self.last_word_sec, self.input_offset_sec
            )
        self.last_word_sec = word_sec

    def speech_start(self, word_sec: float) -> float:
        """Where the unbroken speech around a word began, on the input clock."""
        call = self._call
        threshold = call.speaker_gate.threshold_db(call.audio_received_sec())
        if threshold is None:
            threshold = 20 * math.log10(STT_DEAF_LEVEL)
        earliest = max(0.0, word_sec - min(REPLAY_MAX_SEC, self.quiet_before_turn_sec))
        start = at = word_sec
        while at > earliest and start - at < UNHEARD_GAP_SEC:
            if call.barge_in.reply_playing_at(at):
                break
            before = at - 0.25
            if call.voice_filter.peak_db(before, at) >= threshold:
                start = before
            at = before
        return max(earliest, start - REPLAY_LEAD_SEC)

    async def hear_again(self, start_sec: float) -> bool:
        """TASK-4583: drop the turn's words and read it again from ``start_sec``.

        False, with nothing changed, when no fresh connection can be had.
        """
        if self.reconnect_task is not None and not self.reconnect_task.done():
            return False
        fresh = await self.dial()
        if fresh is None and not self._at_capacity:
            return False
        logger.warning(
            "STT misheard the caller (bot=%s); reading %.1fs again",
            self._call.bot_id,
            self._call.audio_received_sec() - start_sec,
        )
        self.swapping = True  # no more words from the old connection
        self._hear_again_from = self.replay_floor_sec = start_sec
        self.reconnect_task = asyncio.create_task(self._start_again(fresh))
        await self._call.discard_user_turn()
        return True

    async def _start_again(self, fresh: SpeechToText | None) -> None:
        if fresh is not None:
            await self._swap(fresh)
            return
        await self._give_up_slot()
        await self._replace_lost(slot_wait_sec=STT_SLOT_WAIT_SEC)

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

        # A new recognizer counts from zero, so nothing timed on the last one's
        # clock may outlive it. Its padding, kept after a live voice gave the
        # call back, made the voice filter judge each word seconds too early and
        # drop the caller's first ones (TASK-4506).
        self.padding = []
        self.last_message_time = 0.0
        self.end_of_flush_time = None
        self._replayed_sec = 0.0
        self._reread_count = 0
        self.loop_stage = "idle"
        quest = await self._call.quest_manager.add(Quest("stt", _init, _run, _close))
        # We want to be sure to have the STT before starting anything.
        await quest.get()

    def _words_seen(self, stt: SpeechToText) -> tuple[int, int]:
        return id(stt), stt.received_words - self._reread_count

    def answered_sec(self, stt: SpeechToText) -> float:
        """Up to when (input clock) the recognizer has given what words it heard.

        TASK-4990: it is always a little behind the mic, and far behind when
        saved sound arrives at once, as from a speaker woken by name. Sound it
        hasn't got to yet is no sign that it went silent.
        """
        call = self._call
        behind = stt.sent_samples / call.input_sample_rate - stt.current_time
        return call.audio_received_sec() - behind

    def unheard_sec(self, stt: SpeechToText) -> float:
        """Seconds of audible mic audio since the recognizer's last word."""
        if self._words_seen(stt) != self._deaf_watch:
            return 0.0  # a word came since the last audible frame
        return self._audible_without_words_sec

    def watch_deafness(
        self, stt: SpeechToText, amplitude: float, n_samples: int
    ) -> None:
        """TASK-3474: reconnect an STT that hears a loud mic but gives no words."""
        if amplitude < STT_DEAF_LEVEL:
            return  # only audible frames count; quiet ones change nothing
        seen = self._words_seen(stt)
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
            self._call.audio_received_sec() - self.answered_sec(stt),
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
            self.replay_floor_sec = self._call.audio_received_sec()
            self._call.review.start_submit()
        running = self.reconnect_task
        if running is not None:
            # A deaf-watch reconnect may still be dialling.
            running.cancel()
        self.reconnect_task = asyncio.create_task(self._replace_lost())

    async def _replace_lost(self, *, slot_wait_sec: float = 0.0) -> None:
        """Dial until the STT is back; end the call with a reason if it isn't.

        For ``slot_wait_sec`` it dials faster and says nothing: a slot this call
        gave up takes a moment to come free.
        """
        started = time.monotonic()
        give_up_at = started + STT_LOST_GIVE_UP_SEC
        told = False
        while True:
            if self._call.ended:
                return
            fresh = await self.dial()
            if fresh is not None:
                break
            if time.monotonic() >= give_up_at:
                self._call.quest_manager.fail(MissingServiceUnavailable("stt"))
                return
            freeing_slot = time.monotonic() - started < slot_wait_sec
            if not told and not freeing_slot:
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
                await asyncio.sleep(
                    STT_SLOT_RETRY_SEC if freeing_slot else STT_LOST_RETRY_SEC
                )
            finally:
                self._dialling = False
        await self._swap(fresh)

    def take_over(self, fresh: SpeechToText, start_sec: float) -> None:
        """TASK-4742: the call is the recognizer's again, from ``start_sec`` on."""
        self.swapping = True
        self.replay_floor_sec = start_sec
        self.reconnect_task = asyncio.create_task(self._swap(fresh))

    async def dial(self) -> SpeechToText | None:
        self._dialling = True
        try:
            return await asyncio.wait_for(connect_stt(), STT_RECONNECT_TIMEOUT_SEC)
        except Exception as exc:
            logger.warning("STT reconnect failed: %r", exc)
            # Its subclass means the service is down, not full.
            self._at_capacity = type(exc) is MissingServiceAtCapacity
            return None
        finally:
            self._dialling = False

    async def _reconnect(self) -> None:
        """Swap in a fresh STT connection mid-call (TASK-3474)."""
        fresh = await self.dial()
        if self.end_of_flush_time is not None:
            # A turn is being flushed on the old connection; retry later.
            logger.info("STT reconnect skipped: a turn is being flushed")
            if fresh is not None:
                await fresh.shutdown()
        elif fresh is not None:
            await self._swap(fresh)
            return
        elif self._at_capacity:
            await self._start_again(None)
            return
        self._retried_sec = -math.inf  # nothing was tried, so don't wait a minute

    async def _give_up_slot(self) -> None:
        """TASK-4544: close the old connection, as it may hold the last slot."""
        logger.info("STT is full; closing this call's connection to dial again")
        self.swapping = True
        old = self._call.quest_manager.quests.get("stt")
        if old is not None and old.task is not None:
            old.task.cancel()  # as in _swap
            await old.remove()

    async def _swap(self, fresh: SpeechToText) -> None:
        # Frames stop going to the old STT before its socket starts closing.
        self.swapping = True
        try:
            old = self._call.quest_manager.quests.get("stt")
            if old is not None and old.task is not None:
                # A reader stuck in a word must not run on into the new clock.
                old.task.cancel()
            start_sample = self._replay_start()
            try:
                await self.start_up(connected=fresh)
            except BaseException:
                # The call ended mid-swap: don't leak the fresh connection.
                quest = self._call.quest_manager.quests.get("stt")
                if quest is None or quest.get_nowait() is not fresh:
                    await asyncio.shield(fresh.shutdown())
                raise
            if start_sample is not None:
                await self._replay(fresh, start_sample)
        finally:
            self.swapping = False
        logger.info("STT reconnected mid-call (bot=%s)", self._call.bot_id)

    def _replay_start(self) -> int | None:
        """The input sample to replay from, or None when nothing was missed."""
        call, rate = self._call, self._call.input_sample_rate
        now = call.audio_received_sec()
        old = self._clock_owner
        heard_sec = 0.0
        again, self._hear_again_from = self._hear_again_from, None
        if again is not None:
            self._reread = None
        elif old is not None:
            heard_sec = self.to_input_sec(0.0)
            if old.last_word is not None:
                word_sec = self.to_input_sec(old.last_word.start_time)
                due = self._reread
                if due is not None and word_sec < due[0] - REREAD_SAME_SEC:
                    # Lost before its replay got back to the last word heard.
                    word_sec = due[0]
                else:
                    self._reread = (word_sec, tokens(old.last_word.text))
                heard_sec = word_sec - REPLAY_LEAD_SEC
        start_sec = max(heard_sec, now - REPLAY_MAX_SEC, self.replay_floor_sec)
        # Whole frames back from the newest audio, so live frames follow on.
        n_frames = min(
            math.ceil(round((now - start_sec) * rate) / SAMPLES_PER_FRAME),
            call.n_samples_received // SAMPLES_PER_FRAME,
        )
        if n_frames <= 0:
            return None
        start = call.n_samples_received - n_frames * SAMPLES_PER_FRAME
        frames = call.voice_filter.audio_between(start / rate, now)
        n_frames = len(frames) // SAMPLES_PER_FRAME
        frames = frames[: n_frames * SAMPLES_PER_FRAME].reshape(n_frames, -1)
        audible = np.flatnonzero(
            np.sqrt((frames**2).mean(axis=1)) >= REPLAY_QUIET_LEVEL
        )
        if not audible.size:
            return None
        lead = int(REPLAY_LEAD_SEC / FRAME_TIME_SEC)
        return start + max(0, int(audible[0]) - lead) * SAMPLES_PER_FRAME

    def without_reread(self, text: str, word_sec: float) -> str:
        """``text`` without the words the call already had before the replay."""
        if self._reread is None:
            return text
        last_sec, left = self._reread
        if word_sec >= last_sec + REREAD_WORD_SEC:
            self._reread = None
            return text
        if word_sec < last_sec - REREAD_SAME_SEC:
            self._reread_count += 1
            return ""
        words, repeated = text.split(), False
        while words and left and tokens(words[0]) == left[:1]:
            words.pop(0)
            left.pop(0)
            repeated = True
        # At the same time but read differently, it is still the same word.
        if not repeated and word_sec < last_sec + REREAD_SAME_SEC:
            words = []
        if not words:
            self._reread_count += 1
        return " ".join(words)

    async def _replay(self, stt: SpeechToText, start: int) -> None:
        """Play the missed audio to a new connection until it is level with live.

        Its words then pass the same voice, echo and level checks as any other.
        """
        call, rate = self._call, self._call.input_sample_rate
        self._clock_owner = stt
        self.input_offset_sec = start / rate
        sent = start
        try:
            # Live audio keeps arriving meanwhile and is only buffered.
            while sent < call.n_samples_received:
                end = min(sent + SAMPLES_PER_FRAME, call.n_samples_received)
                await stt.send_audio(
                    call.voice_filter.audio_between(sent / rate, end / rate)
                )
                sent = end
                await asyncio.sleep(0)
        except websockets.ConnectionClosed:
            return  # the next live frame finds it gone and gets another
        self._replayed_sec = (sent - start) / rate
        self._replay_deadline = time.monotonic() + 1.0 + self._replayed_sec
        logger.info(
            "Replayed %.1fs of audio to the new STT (bot=%s)",
            self._replayed_sec,
            call.bot_id,
        )

    async def flush(self, stt: SpeechToText, *, mid_speech: bool = False) -> None:
        """Get the turn's last words out of the recognizer.

        ``mid_speech``: no pause came first (Send now), so a word may only just
        have been said and needs longer to come out (TASK-4035).
        """
        self.flush_sec = stt.delay_sec
        if mid_speech and self.provider not in FINAL_ONLY_STT_PROVIDERS:
            self.flush_sec += STT_LAST_WORD_SEC
        # A replay still being read comes out first.
        self.end_of_flush_time = (
            max(stt.current_time, self._replayed_sec) + self.flush_sec
        )
        self.replay_floor_sec = self._call.audio_received_sec()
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

    def finish_start_over(self, marker: int) -> None:
        if marker == self.start_over_marker:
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
                await asyncio.wait_for(stt.send_marker(self.start_over_marker), 1.0)
        except Exception:
            # Keep suppressing untimed guesses until a fresh timed word.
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
