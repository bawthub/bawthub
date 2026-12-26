"""Cutting a reply off: which sounds and words on the mic are the caller's."""

from __future__ import annotations

import asyncio
import time
from logging import getLogger
from typing import TYPE_CHECKING

from bawthub.constants import SPEECH_RESUMED_PREDICTION
from bawthub.echo_match import LAG_AFTER_REPLY_SEC, OVER_ECHO_DB, EchoMatcher
from bawthub.reply import Reply
from bawthub.speaker_level_gate import WORD_WINDOW_AFTER_SEC, WORD_WINDOW_BEFORE_SEC
from bawthub.stt.speech_to_text import SpeechToText
from bawthub.stt_link import STT_DEAF_LEVEL
from bawthub.talk_over import Missed, TalkOverWatch
from bawthub.voice_filter import LEARN_THRESHOLD, WORD_AFTER_SEC, WORD_BEFORE_SEC

if TYPE_CHECKING:
    from bawthub.handler import BawtHubHandler

logger = getLogger(__name__)

# For this much time, the VAD does not interrupt the bot. This is needed because at
# least on Mac, the echo cancellation takes a while to kick in, at the start, so the ASR
# sometimes hears a bit of the TTS audio and interrupts the bot. Only happens on the
# first message.
# A word from the ASR can still interrupt the bot.
UNINTERRUPTIBLE_BY_VAD_TIME_SEC = 3
# A stuck voice-filter scoring must never stall the STT loop: the word passes.
VOICE_FILTER_TIMEOUT_SEC = 1.5
# TASK-3782: checks before a sound alone may cut off a reply.
# Audio scored against the caller's voice; the pause score that triggers the
# check trails the sound by about a second.
VAD_VOICE_WINDOW_SEC = 1.5
# With no voice to check against, this long for the recognizer to say what the
# sound was (its words land about 0.3 s after the pause score moves).
VAD_WORD_WAIT_SEC = 0.6
VAD_RECHECK_SEC = 0.25
# TASK-3811: a waiting reply starts only after this much quiet from the caller,
# but steady noise can't hold it longer than the maximum.
DELIVERY_QUIET_SEC = 0.8
DELIVERY_HOLD_MAX_SEC = 4.0
# A word the bot isn't saying needs less voice evidence over the bot's own
# speech, which drags every score down.
OVER_PLAYBACK_THRESHOLD = 0.2
# A sound well above the echo's own level needs even less: it isn't echo, only
# possibly a bang or a cough, which score near zero.
OVER_ECHO_THRESHOLD = 0.15
# TASK-3836: echo alone has cut replies here at scores of 0.16 and probably 0.27,
# so a sound only a little over the echo needs more. In recorded trials, short
# cut-ins scoring under 0.30 ("Wait", "No") were 20 dB or more over it.
FAR_OVER_ECHO_DB = 12.0
NEAR_ECHO_THRESHOLD = 0.3
# With no voice to compare, words that don't match but are no louder than the
# echo are usually the echo misheard. More than this many in a row are a person.
MISHEARD_MAX = 2


class BargeIn:
    """One call's judge of what may interrupt the bot.

    It decides from the mic, the recognizer and what the reply is saying now;
    the call itself does the cutting (``interrupt_bot``).
    """

    def __init__(self, call: BawtHubHandler) -> None:
        self._call = call
        # TASK-3782: the reply words playing now, to spot their echo.
        self.echo = EchoMatcher()
        self._misheard = 0
        self._cut_task: asyncio.Task[None] | None = None
        self._cutting = False
        self._next_check = float("-inf")
        # TASK-3811: what the last sound check decided, and talking it missed.
        self._verdict = "still checking the sound"
        self._talk_over = TalkOverWatch()
        self._missed_tasks: set[asyncio.Task[None]] = set()
        self._last_loud_sec = float("-inf")
        self._held_since: float | None = None

    def watch(self, stt: SpeechToText, amplitude: float, n_samples: int) -> None:
        """Judge one mic frame."""
        blocker = self._sound_blocker(stt)
        if blocker is None:
            self._start_check(stt)
        self._watch_talk_over(stt, amplitude, n_samples, blocker or self._verdict)

    def reply_cut(self) -> None:
        self.echo.cut(self._call.playback_clock())
        self._talk_over.reset()

    async def finish_cut(self) -> None:
        """Wait for a cut that a word's own sound has already started."""
        if self._cutting and self._cut_task is not None:
            await asyncio.wait({self._cut_task})

    def close(self) -> None:
        if self._cut_task is not None:
            self._cut_task.cancel()
        for task in self._missed_tasks:
            task.cancel()

    def _reply_audible(self) -> bool:
        # TASK-2612 — VAD alone may only cut off audible speech. While the
        # reply is still pending (agent turns take many seconds), noise would
        # cancel it unheard; a real word still interrupts. Also silent gaps
        # mid-reply (tool calls) are not interruptible.
        reply = self._call.reply
        return (
            self._call.chatbot.conversation_state() == "bot_speaking"
            and reply.audio_start is not None
            and reply.audio_end is not None
            and self._call.playback_clock() <= reply.audio_end
        )

    def _in_echo_grace(self) -> bool:
        """TASK-298 — the start of each reply, before echo cancellation settles."""
        reply = self._call.reply
        return (
            reply.audio_start is not None
            and self._call.playback_clock() - reply.audio_start
            <= UNINTERRUPTIBLE_BY_VAD_TIME_SEC
        )

    def _sound_blocker(self, stt: SpeechToText) -> str | None:
        """Why a sound on the mic can't cut the reply now; None when it may."""
        if not self._reply_audible():
            return "no reply playing"
        if stt.pause_prediction.value >= SPEECH_RESUMED_PREDICTION:
            return "the recognizer heard no speech"
        can_score = self._call.voice_filter.active and self._call.voice_filter.confirmed
        # TASK-3811: with a voice to compare, the caller can cut in from the
        # start; without one, only a word can.
        if self._in_echo_grace() and not can_score:
            return "the reply had just started"
        # The pause score trails the sound by about a second, so a short "hey"
        # is already quiet when it moves. The voice check covers that stretch.
        window = VAD_VOICE_WINDOW_SEC if can_score else 0.3
        if not self._call.speaker_gate.allows_barge_in(
            self._call.audio_received_sec(), window
        ):
            return "quieter than the caller's usual level"
        return None

    def _sound_over_reply(self, stt: SpeechToText) -> bool:
        """Voice activity on the mic while the reply is audible."""
        return self._sound_blocker(stt) is None

    def _watch_talk_over(
        self, stt: SpeechToText, amplitude: float, n_samples: int, blocker: str
    ) -> None:
        """TASK-3811: log why talking over a reply didn't cut it."""
        now_sec = self._call.audio_received_sec()
        loud = amplitude >= STT_DEAF_LEVEL
        if loud:
            self._last_loud_sec = now_sec
        if self._reply_audible():
            missed = self._talk_over.frame(
                now_sec,
                n_samples / self._call.input_sample_rate,
                amplitude,
                loud,
                blocker,
            )
        else:
            missed = self._talk_over.reply_ended(now_sec)
        if missed is not None:
            task = asyncio.create_task(
                self._log_missed(missed, stt.pause_prediction.value)
            )
            self._missed_tasks.add(task)
            task.add_done_callback(self._missed_tasks.discard)

    async def _log_missed(self, missed: Missed, pause: float) -> None:
        score = await self._playback_score(missed.start_sec, missed.end_sec)
        logger.info(
            "Talking over the reply was not acted on (bot=%s): %s; "
            "mic level %.3f, voice score %s, pause score %.2f",
            self._call.bot_id,
            missed.blocker,
            missed.peak,
            "none" if score is None else f"{score:.2f}",
            pause,
        )

    def hold_for_caller(self) -> bool:
        """TASK-3811: whether to keep a waiting reply back, as someone is talking.

        Their first words can take a second to be recognized; a reply starting
        in that gap talks over them. Noise can only hold it so long.
        """
        now_sec = self._call.audio_received_sec()
        talking = (
            now_sec - self._last_loud_sec < DELIVERY_QUIET_SEC
            and self._call.speaker_gate.allows_barge_in(now_sec, DELIVERY_QUIET_SEC)
        )
        if not talking:
            self._held_since = None
            return False
        clock = self._call.playback_clock()
        if self._held_since is None:
            self._held_since = clock
            logger.info("Holding a delivered reply: someone is talking")
        if clock - self._held_since < DELIVERY_HOLD_MAX_SEC:
            return True
        self._held_since = None
        return False

    def _start_check(self, stt: SpeechToText) -> None:
        """TASK-3782: check a sound off the receive loop, one check at a time."""
        if self._cut_task is not None and not self._cut_task.done():
            return
        if self._call.playback_clock() < self._next_check:
            return
        self._cut_task = asyncio.create_task(self._check_sound(stt))

    def _gone(self, reply: Reply) -> bool:
        """Whether the reply was cut, or another took its place."""
        return reply.cancelled or self._call.reply is not reply

    async def _check_sound(self, stt: SpeechToText) -> None:
        """Cut the reply for a sound, unless it is the bot's own voice.

        With a voice to compare, only a sound like the caller's cuts here; a
        short word that scores too low still interrupts when it is recognized
        (``heard_is_caller``). Without one, the recognizer gets a moment to
        show the sound is echo, then the sound cuts as before.
        """
        reply = self._call.reply
        # Whisper says nothing until the utterance ends, so there is no word to
        # wait for.
        wait = 0.0 if self._call.stt_link.provider == "whisper" else VAD_WORD_WAIT_SEC
        started = time.monotonic()
        verdict = ""
        self._verdict = "still checking the sound"
        while not verdict:
            now_sec = self._call.audio_received_sec()
            early = self._in_echo_grace()
            start_sec = now_sec - VAD_VOICE_WINDOW_SEC
            if early:
                # What the caller said before this reply isn't talking over it.
                start_sec = max(start_sec, reply.audio_input_sec)
            score = await self._playback_score(start_sec, now_sec)
            # Interrupted, ended or gone quiet meanwhile.
            if self._gone(reply) or not self._sound_over_reply(stt):
                return
            # Echo is at its worst early on, and the bot's own voice can score
            # just over the usual limit. Until its voice is known to compare
            # with (TASK-3836), only a clear match cuts there.
            needed = self._call.voice_filter.threshold
            if early and self._call.voice_filter.bot_print is None:
                needed = max(needed, LEARN_THRESHOLD)
            if score is not None and score >= needed:
                verdict = f"caller's voice, score {score:.2f}"
            elif early:
                self._verdict = "the reply had just started, no clear voice match"
                self._next_check = self._call.playback_clock() + VAD_RECHECK_SEC
                return
            elif (
                over_db := self._db_over_echo(now_sec - VAD_VOICE_WINDOW_SEC, now_sec)
            ) is not None and (
                self._sound_beats_echo(over_db, score)
                or await self._loud_part_beats_echo(over_db, start_sec, now_sec)
            ):
                if self._gone(reply) or not self._sound_over_reply(stt):
                    return
                shown = "none" if score is None else f"{score:.2f}"
                verdict = f"{over_db:.0f} dB above the echo's level, score {shown}"
            elif score is not None and self._call.voice_filter.confirmed:
                self._verdict = f"not the caller's voice (needs {self._call.voice_filter.threshold:.2f})"
                self._next_check = self._call.playback_clock() + VAD_RECHECK_SEC
                return
            elif self.echo.echo_recently(self._call.playback_clock()):
                self._verdict = "the reply's own words, heard back"
                self._next_check = self._call.playback_clock() + VAD_RECHECK_SEC
                return
            elif time.monotonic() - started >= wait:
                verdict = "no voice to compare, no echo words"
            else:
                await asyncio.sleep(0.05)
        logger.info(
            "Interruption by STT-VAD (%s, checked in %.0f ms)",
            verdict,
            (time.monotonic() - started) * 1000,
        )
        await self._cut_from_sound()

    async def _cut_from_sound(self) -> None:
        if self._call.turn_transition_lock.locked():
            return  # something else is already ending this reply
        self._cutting = True
        try:
            await self._call.interrupt_bot()
        finally:
            self._cutting = False

    async def _playback_score(self, start_sec: float, end_sec: float) -> float | None:
        try:
            return await asyncio.wait_for(
                self._call.voice_filter.score_over_playback(start_sec, end_sec),
                VOICE_FILTER_TIMEOUT_SEC,
            )
        except TimeoutError:
            logger.warning("Voice check over the reply timed out")
            return None

    def _db_over_echo(self, start_sec: float, end_sec: float) -> float | None:
        """How far the mic was above the echo as it was before ``start_sec``."""
        return self.echo.db_over_echo(
            self._call.speaker_gate.peak_db(start_sec, end_sec),
            self._heard_at(start_sec),
        )

    async def _loud_part_beats_echo(
        self, over_db: float, start_sec: float, end_sec: float
    ) -> bool:
        """TASK-3914: a short word far over the echo, judged on its own.

        In a 1.5 s window a single word is mostly outlasted by the bot's echo,
        so the window as a whole sounds like the bot.
        """
        if over_db < FAR_OVER_ECHO_DB:
            return False
        try:
            score = await asyncio.wait_for(
                self._call.voice_filter.score_loud_part(start_sec, end_sec),
                VOICE_FILTER_TIMEOUT_SEC,
            )
        except TimeoutError:
            return False
        if score is None or score < OVER_ECHO_THRESHOLD:
            return False
        logger.info("Loud part over the echo: score %.2f", score)
        return True

    @staticmethod
    def _sound_beats_echo(over_db: float, score: float | None) -> bool:
        """Whether a sound this far over the echo, with this score, may cut."""
        if over_db < OVER_ECHO_DB:
            return False
        far = over_db >= FAR_OVER_ECHO_DB
        needed = OVER_ECHO_THRESHOLD if far else NEAR_ECHO_THRESHOLD
        return score is None or score >= needed

    def _over_echo(self, start_sec: float, end_sec: float) -> bool | None:
        """Whether the mic was well above the echo's level; None if unknown."""
        return self.echo.louder_than_echo(
            self._call.speaker_gate.peak_db(start_sec, end_sec),
            self._heard_at(start_sec),
        )

    def reply_playing_at(self, input_sec: float) -> bool:
        """Whether the mic could have heard the bot at this input time.

        A caller who answers at once is not echo (TASK-4115).
        """
        return self.echo.playing(self._heard_at(input_sec), LAG_AFTER_REPLY_SEC)

    def _heard_at(self, input_sec: float) -> float:
        """An input-audio time on the playback clock."""
        return self._call.playback_clock() - max(
            0.0, self._call.audio_received_sec() - input_sec
        )

    async def heard_is_caller(self, text: str, word_sec: float) -> bool:
        """TASK-3782: whether a word heard around the reply is the caller's."""
        heard_at = self._heard_at(word_sec)
        if not self.echo.playing(heard_at):
            return await self._voice_filter_accepts(word_sec)
        echo = self.echo.match(text, heard_at)
        command = self.echo.command(text, heard_at)
        self._call.stt_link.loop_stage = "voice filter"
        score = await self._playback_score(
            word_sec - WORD_BEFORE_SEC, word_sec + WORD_AFTER_SEC
        )
        self._call.stt_link.loop_stage = "words"
        shown = "none" if score is None else f"{score:.2f}"
        if echo:
            if score is not None and score >= self._call.voice_filter.threshold:
                logger.info(
                    "Reply words in the caller's voice kept: %s, score %s",
                    echo,
                    shown,
                )
                return True
            self._misheard = 0
            self.echo.heard_echo(
                self._call.playback_clock(),
                self._call.speaker_gate.word_level_db(word_sec),
                measured_until=heard_at + WORD_WINDOW_AFTER_SEC,
            )
            logger.info("Ignoring the bot's own words: %s, score %s", echo, shown)
            return False
        if score is None or not self._call.voice_filter.confirmed:
            if (
                command is None
                and (
                    self.echo.level_db is not None
                    or self.echo.echo_recently(self._call.playback_clock())
                )
                and self._misheard < MISHEARD_MAX
                and not self._over_echo(
                    word_sec - WORD_WINDOW_BEFORE_SEC, word_sec + WORD_WINDOW_AFTER_SEC
                )
            ):
                self._misheard += 1
                logger.info("Ignoring a word no louder than the echo around it")
                return False
            return True
        if score >= OVER_PLAYBACK_THRESHOLD:
            return True
        if command is not None:
            logger.info("Cut-in word kept over the reply: %s, score %s", command, shown)
            return True
        logger.info(
            "Ignoring another voice over the reply: score %s < %.2f",
            shown,
            OVER_PLAYBACK_THRESHOLD,
        )
        return False

    async def partial_over_reply(self, text: str) -> None:
        """TASK-3782: unfinished text, from recognizers whose words come late."""
        if self._call.chatbot.conversation_state() != "bot_speaking":
            return
        now = self._call.playback_clock()
        latest = " ".join(text.split()[-3:])
        if not latest or not self.echo.playing(now):
            return
        if self.echo.match(latest, now, partial=True):
            self.echo.heard_echo(now)
            return
        command = self.echo.command(latest, now)
        if command is not None and self._call.speaker_gate.allows_barge_in(
            self._call.audio_received_sec()
        ):
            logger.info("Interruption by a cut-in word: %s", command)
            await self._cut_from_sound()

    async def _voice_filter_accepts(self, word_input_sec: float) -> bool:
        """TASK-3474: a scoring that hangs fails open instead of deafening the call."""
        self._call.stt_link.loop_stage = "voice filter"
        # TASK-2865: score a sentence's last word on its sound, not on the
        # silence after it.
        sound = self._call.speaker_gate.ended_sound(word_input_sec)
        try:
            return await asyncio.wait_for(
                self._call.voice_filter.accept_word(
                    word_input_sec, sound_end=None if sound is None else sound[1]
                ),
                VOICE_FILTER_TIMEOUT_SEC,
            )
        except TimeoutError:
            logger.warning(
                "Voice filter scoring took over %.1fs; letting the word through",
                VOICE_FILTER_TIMEOUT_SEC,
            )
            return True
        finally:
            self._call.stt_link.loop_stage = "words"
