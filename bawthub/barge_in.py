"""Cutting a reply off: which sounds and words on the mic are the caller's."""

from __future__ import annotations

import asyncio
import time
from logging import getLogger
from typing import TYPE_CHECKING

from bawthub.constants import SPEECH_RESUMED_PREDICTION
from bawthub.echo_match import (
    LAG_AFTER_REPLY_SEC,
    OVER_ECHO_DB,
    RUN_GAP_SEC,
    EchoMatcher,
    tokens,
)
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
# With no voice to compare, or only a weak likeness, words that don't match but
# are no louder than the echo are usually the echo misheard. More than this many
# in a row, or in one result, are a person (in 519 results of echo alone, one had
# two words unlike the reply's and none had more).
MISHEARD_MAX = 2
# TASK-4566: a caller's first word over the reply is judged when little of their
# voice is in yet, and scores like the bot. Once their next word lands, it is
# scored again on the sound around it and right at it. Mixing 26 speakers, this
# kept 87% of such words, with 0-3% of the bot's words before the caller and 11%
# of those under them.
LATE_WORD_SEC = 1.5
LATE_WORD_THRESHOLD = 0.3
LATE_CLOSE_THRESHOLD = 0.1
LATE_CLOSE_BEFORE_SEC = 0.3
LATE_CLOSE_AFTER_SEC = 0.4
# The longest wait for the rest of that sound.
LATE_WAIT_SEC = 0.6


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
        # Short words that may be the caller's or the bot's, and when they came;
        # the next word tells (TASK-4566).
        self._unsure_words = ("", 0.0)
        # Words turned away on voice alone or along with the bot's, and when
        # they were said.
        self._turned_away: list[tuple[str, float]] = []
        self._voice_only = False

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

    async def callers_words(
        self, text: str, word_sec: float
    ) -> tuple[str, float, float]:
        """The part of a recognizer result that is the caller's, or "".

        With words of theirs that were held or turned away just before it. Then
        when the first of all these was said, and when this result's own were,
        which is later than ``word_sec`` if it began with the bot's.
        """
        # TASK-4566: a word's voice window reaches into what follows it, so the
        # bot's last words before a caller cuts in can score as the caller's.
        heard_at = self._heard_at(word_sec)
        rest, unsure = self.echo.after_own_words(text, heard_at)
        ran_on = unsure or rest != text
        tail, tail_after = self.echo.after_echo(text, heard_at)
        is_caller = await self.heard_is_caller(text, word_sec)
        held, held_at = self._unsure_words
        if ran_on and (rest != text or not is_caller):
            held = ""  # the bot went on, so those were its words too
        elif heard_at - held_at > RUN_GAP_SEC:
            held = ""
        self._unsure_words = held, held_at
        if not is_caller:
            # TASK-4569: the caller may have cut in partway through a result that
            # began with the bot's words. Until their voice is known, loudness or
            # too many words that aren't the reply's tell; then their next word does.
            said = tail or ("" if self._voice_only else text)
            said_sec = word_sec + tail_after
            if not self._call.voice_filter.confirmed and (
                self.echo.unlike_reply(said) > MISHEARD_MAX
                or tail
                and self._over_echo(
                    said_sec - WORD_WINDOW_BEFORE_SEC, said_sec + WORD_WINDOW_AFTER_SEC
                )
            ):
                logger.info("Not the reply misheard, so kept: %s", said)
                self._misheard = 0
                self._unsure_words = "", heard_at
                return await self._after_late_words(said, word_sec, said_sec)
            if tail:
                self._turned_away.append((tail, said_sec))
            elif self._voice_only and rest:
                self._turned_away.append((rest, word_sec))
            return "", word_sec, word_sec
        if rest != text:
            logger.info("Dropped the bot's own words from: %s; left: %s", text, rest)
        self.echo.judged(echo_words=len(tokens(text)) if unsure or not rest else 0)
        rest = f"{held} {rest}".strip()
        self._unsure_words = (rest, heard_at) if unsure else ("", heard_at)
        if unsure or not rest:
            return "", word_sec, word_sec
        after_bots = ran_on and tail and rest.endswith(tail)
        return await self._after_late_words(
            rest, word_sec, word_sec + tail_after if after_bots else word_sec
        )

    async def _after_late_words(
        self, text: str, word_sec: float, said_sec: float
    ) -> tuple[str, float, float]:
        late, late_sec = await self._late_words(word_sec)
        return f"{late} {text}".strip(), late_sec if late else said_sec, said_sec

    async def _late_words(self, word_sec: float) -> tuple[str, float]:
        """Words turned away just before this one that were the caller's too."""
        turned_away, self._turned_away = self._turned_away, []
        kept: list[tuple[str, float]] = []
        for text, said_sec in turned_away:
            sec = min(said_sec, word_sec)
            if not max(word_sec - LATE_WORD_SEC, self._call.start_over_sec) <= sec:
                continue
            deadline = time.monotonic() + LATE_WAIT_SEC
            while (
                self._call.chatbot.conversation_state() != "bot_speaking"
                and self._call.audio_received_sec() < sec + WORD_AFTER_SEC
                and time.monotonic() < deadline
            ):
                await asyncio.sleep(0.05)
            around = await self._playback_score(
                sec - WORD_BEFORE_SEC, sec + WORD_AFTER_SEC
            )
            close = await self._playback_score(
                sec - LATE_CLOSE_BEFORE_SEC, sec + LATE_CLOSE_AFTER_SEC
            )
            if around is None or close is None:
                continue
            keep = around >= LATE_WORD_THRESHOLD and close >= LATE_CLOSE_THRESHOLD
            logger.info(
                "Turned-away word %s after all, score %.2f, right at it %.2f",
                "is the caller's" if keep else "is not the caller's",
                around,
                close,
            )
            if keep:
                kept.append((text, sec))
        if not kept:
            return "", word_sec
        return " ".join(text for text, _ in kept), kept[0][1]

    async def heard_is_caller(self, text: str, word_sec: float) -> bool:
        """TASK-3782: whether a word heard around the reply is the caller's.

        A word that isn't may be a bystander's, so its text is never logged.
        """
        self._voice_only = False
        heard_at = self._heard_at(word_sec)
        if not self.echo.playing(heard_at):
            accepted = await self._voice_filter_accepts(word_sec)
            if not accepted:
                gate = self._call.speaker_gate
                logger.info(
                    "Word dropped as another voice: level %.0f dB, caller's %s dB",
                    gate.word_level_db(word_sec),
                    "none" if gate.reference_db is None else f"{gate.reference_db:.0f}",
                )
            return accepted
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
            self.echo.judged(echo_words=len(echo))
            self.echo.heard_echo(
                self._call.playback_clock(),
                self._call.speaker_gate.word_level_db(word_sec),
                measured_until=heard_at + WORD_WINDOW_AFTER_SEC,
            )
            logger.info("Ignoring the bot's own words: %s, score %s", echo, shown)
            return False
        no_voice = score is None or not self._call.voice_filter.confirmed
        if score is None or no_voice or score >= OVER_PLAYBACK_THRESHOLD:
            # TASK-4565: 3-7% of the bot's own words, heard back, score between
            # this and the caller's threshold. Right after other echo, such a
            # word needs more to go on.
            unsure = (
                score is None or no_voice or score < self._call.voice_filter.threshold
            )
            echo_around = self.echo.echo_recently(self._call.playback_clock()) or (
                no_voice and self.echo.level_db is not None
            )
            if (
                command is None
                and unsure
                and echo_around
                and self._misheard < MISHEARD_MAX
                # TASK-4569: echo of a reply that was cut or ended is soon gone.
                and self.reply_playing_at(word_sec)
                # And once a word of theirs is kept, a quiet one after it is too.
                and self._call.chatbot.conversation_state() != "user_speaking"
                and not self._over_echo(
                    word_sec - WORD_WINDOW_BEFORE_SEC, word_sec + WORD_WINDOW_AFTER_SEC
                )
            ):
                self._misheard += 1
                logger.info(
                    "Ignoring a word no louder than the echo around it, score %s", shown
                )
                return False
            logger.info(
                "Word over the reply is the caller's: %s, score %s", text, shown
            )
            return True
        if command is not None:
            logger.info("Cut-in word kept over the reply: %s, score %s", command, shown)
            return True
        logger.info(
            "Ignoring another voice over the reply: score %s < %.2f",
            shown,
            OVER_PLAYBACK_THRESHOLD,
        )
        self._voice_only = True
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
