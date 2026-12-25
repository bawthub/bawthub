"""TASK-2785: what happens to a finished utterance before it is sent.

It is read once more, cleaned up, and shown for a moment so the caller can
cancel it, send it now or keep talking.
"""

from __future__ import annotations

import asyncio
from logging import getLogger
from typing import TYPE_CHECKING

import bawthub.openai_realtime_api_events as ora
from bawthub import stt_final_pass
from bawthub.constants import REVIEW_BEFORE_SEND_SEC, SPEECH_RESUMED_PREDICTION
from bawthub.llm.llm_utils import USER_SILENCE_MARKER
from bawthub.send_keyword import take_send_keyword, usable
from bawthub.stt.speech_to_text import SpeechToText
from bawthub.transcript_cleanup import clean_transcript

if TYPE_CHECKING:
    from bawthub.handler import BawtHubHandler

logger = getLogger(__name__)

# TASK-3074: that pause score trails the audio by about a second, so a caller
# who starts talking again in the countdown's last second was only seen after
# it sent half the sentence. If the caller's voice is in that last stretch when
# the countdown ends, it waits this long for the score to catch up first.
REVIEW_RESUME_GRACE_SEC = 1.0


class UtteranceReview:
    def __init__(self, call: BawtHubHandler) -> None:
        self._call = call
        # Seconds the finished utterance waits; 0 sends it at once.
        self.seconds = REVIEW_BEFORE_SEND_SEC
        # TASK-4094: the phrase that sends; "" sends after a pause instead.
        self.keyword = ""
        self._timer_task: asyncio.Task[None] | None = None
        # TASK-3031: the transcript cleanup in flight; it runs off the receive
        # loop so audio and controls keep flowing while the model answers.
        self.submit_task: asyncio.Task[None] | None = None
        self.pending_learn: tuple[float, float] | None = None
        self._learn_tasks: set[asyncio.Task[None]] = set()

    @property
    def submitting(self) -> bool:
        """The turn already ended and is being cleaned up."""
        return self.submit_task is not None and not self.submit_task.done()

    def start_submit(self) -> None:
        self.submit_task = asyncio.create_task(self.submit_or_review())

    def cancel_submit(self) -> None:
        task, self.submit_task = self.submit_task, None
        if task is not None:
            task.cancel()

    def close(self) -> None:
        """Hanging up while the last words are being read sends nothing, as
        hanging up during the countdown does."""
        self.stop_timer()
        self.cancel_submit()

    def learn_pending(self) -> None:
        """The utterance is being sent: its audio may teach the voice filter."""
        pending, self.pending_learn = self.pending_learn, None
        if pending is not None:
            self._spawn_learn(*pending)

    def _caller_voice_in_last(self, seconds: float) -> bool:
        """Audio at the caller's speaking level arrived in the last ``seconds``.

        False when the level gate has no reference yet (or is off), so a call
        without one keeps the plain countdown.
        """
        gate = self._call.speaker_gate
        now = self._call.audio_received_sec()
        threshold = gate.threshold_db(now)
        return threshold is not None and gate.peak_db(now - seconds, now) >= threshold

    async def set_keyword(self, keyword: str) -> None:
        """TASK-4094: turned on, off or changed, also in the middle of a call."""
        was_holding = self.holding
        self.keyword = keyword.strip() if usable(keyword) else ""
        logger.info("Send on keyword: %s", "on" if self.keyword else "off")
        if was_holding:
            # Judge the words on screen by the new setting.
            await self._call.set_phase("captured")
            self.start_submit()

    @property
    def holding(self) -> bool:
        """The words wait on screen for the keyword, with no countdown."""
        return (
            bool(self.keyword)
            and self._call.phase == "review"
            and self._timer_task is None
        )

    def keyword_said(self) -> bool:
        history = self._call.chatbot.chat_history
        return bool(self.keyword and history) and (
            take_send_keyword(history[-1]["content"], self.keyword) is not None
        )

    def stop_timer(self) -> None:
        task, self._timer_task = self._timer_task, None
        if task is not None and task is not asyncio.current_task():
            task.cancel()

    async def submit_or_review(self) -> None:
        """End of a flushed turn: send it, or hold it on screen for review.

        An explicit Send now (or a typed prompt) sends at once, as does a call
        with review off. Otherwise the caller sees the transcription with a
        countdown and can cancel, send now or keep talking.

        TASK-4094: with a keyword set, the words stay on screen without a
        countdown until they end in it, and then go at once.
        """
        last = (
            self._call.chatbot.chat_history[-1]
            if self._call.chatbot.chat_history
            else None
        )
        text = last["content"].strip() if last and last["role"] == "user" else ""
        if (
            last is not None
            and text
            and text != USER_SILENCE_MARKER
            and not self._call.paused
        ):
            unsaid = take_send_keyword(text, self.keyword) if self.keyword else None
            forced = self._call.force_response_pending
            if self.keyword and unsaid is None and not forced:
                await self._hold(text)
                return
            text = await self._final_speech_pass(last, text)
            if unsaid is not None and last["content"].strip() == text:
                # A re-read that heard the phrase as something else loses to
                # the live words, or the phrase would be sent.
                reread = take_send_keyword(text, self.keyword)
                text = last["content"] = unsaid if reread is None else reread
                if not text:
                    logger.info("Only the send keyword was said; nothing to send")
                    self._call.force_response_pending = False
                    await self._call.discard_user_turn()
                    return
            text = await self._clean_utterance(last, text, keep=unsaid is not None)
            if not text:
                return
        # TASK-2957: the turn's audio teaches the voice filter only once it is
        # actually sent; a cancelled review (maybe a bystander) teaches nothing.
        self.pending_learn = (
            (self._call.user_turn_started_sec, self._call.audio_received_sec())
            if text and text != USER_SILENCE_MARKER
            else None
        )
        if (
            self._call.force_response_pending
            or self._call.paused
            or self.keyword
            or self.seconds <= 0
            or not text
            # The long-silence nudge isn't the caller's words; nothing to review.
            or text == USER_SILENCE_MARKER
        ):
            await self._call.generate_response()
            return
        await self._call.set_phase("review")
        await self._call.output_queue.put(
            ora.BawtHubPendingSubmit(text=text, seconds=self.seconds)
        )
        self._timer_task = asyncio.create_task(self._countdown(self.seconds))

    async def _hold(self, text: str) -> None:
        await self._call.set_phase("review")
        await self._call.output_queue.put(
            ora.BawtHubPendingSubmit(text=text, seconds=0, keyword=self.keyword)
        )

    async def hold_on_speech(self, stt: SpeechToText) -> None:
        """TASK-3030: the caller started talking again during the countdown.

        The recognizer's first word lands about a second after speech starts,
        often after a short countdown already sent the utterance, and the late
        words then cut off the reply and start a second message. The voice
        activity signal moves first, so it stops the countdown here: the turn
        goes back to listening, the coming words join the same utterance and
        the next pause reviews it all again. Noise that brings no word just
        pauses again and returns to review with the same text.
        """
        if (
            self._call.phase != "review"
            or stt.pause_prediction.value >= SPEECH_RESUMED_PREDICTION
            or not self._call.speaker_gate.allows_barge_in(
                self._call.audio_received_sec()
            )
        ):
            return
        logger.info("Speech resumed during review (voice activity)")
        self.stop_timer()
        await self._call.set_phase("listening")

    async def _final_speech_pass(self, last: dict, text: str) -> str:
        """TASK-3252: re-read the finished utterance knowing the names in it.

        Returns the text to clean: the re-read when it is plausible, else the
        live words. If the caller kept talking meanwhile, the live text comes
        back unchanged and the cleanup below stands this turn down.
        """
        secs = list(self._call.turn_word_secs)
        if (
            not stt_final_pass.configured()
            or not secs
            or self._call.stt_link.provider == "whisper"
        ):
            return text
        end_sec = self._call.audio_received_sec()
        start_sec = secs[0] - stt_final_pass.LEAD_SEC
        # Word times are relative to the clip's real first sample.
        buffered = self._call.voice_filter.buffered_since()
        if buffered is None:
            return text
        start_sec = max(start_sec, buffered)
        audio = self._call.voice_filter.audio_between(start_sec, end_sec)
        reply = next(
            (
                m["content"]
                for m in reversed(self._call.chatbot.chat_history[:-1])
                if m["role"] == "assistant" and m["content"].strip()
            ),
            "",
        )
        reread = await stt_final_pass.reread(
            audio,
            text,
            source=f"call bot={self._call.bot_id}",
            last_reply=reply,
            clip_start_sec=start_sec,
            live_word_secs=secs,
        )
        history = self._call.chatbot.chat_history
        if not history or history[-1] is not last or last["content"].strip() != text:
            return text
        if not reread:
            return text
        last["content"] = reread
        return reread

    async def _clean_utterance(self, last: dict, text: str, *, keep: bool) -> str:
        """TASK-3031: fix the transcript, or drop noise; "" when dropped.

        Send now and the send keyword (``keep``) never drop: the caller asked
        for exactly this to go.
        """
        recent = [
            {"role": m["role"], "content": m["content"]}
            for m in self._call.chatbot.chat_history[:-1]
            if m["role"] in ("user", "assistant") and m["content"].strip()
        ][-2:]
        # Fetched before cleanup so nothing awaits after the history check.
        vocabulary: tuple[str, ...] = ()
        if stt_final_pass.configured():
            current = await stt_final_pass.settings()
            if current.enabled:
                vocabulary = current.words
        result = await clean_transcript(text, recent, self._call.bot_id or None)
        history = self._call.chatbot.chat_history
        if not history or history[-1] is not last or last["content"].strip() != text:
            # The caller kept talking while the model ran; that turn's own
            # flush submits the combined words, so this one stands down.
            return ""
        if result.drop and not keep and not self._call.force_response_pending:
            logger.info("Utterance dropped as noise")
            await self._call.output_queue.put(ora.BawtHubUtteranceDropped(text=text))
            await self._call.discard_user_turn()
            return ""
        cleaned = result.text
        if vocabulary and cleaned != text:
            # TASK-3324: the cleanup model "corrects" vocabulary spellings
            # back to the common one (Caid -> Cade); the vocabulary wins.
            cleaned = stt_final_pass.apply_aliases(cleaned, vocabulary)
        if cleaned != text:
            last["content"] = cleaned
        return cleaned

    def _spawn_learn(self, start_sec: float, end_sec: float) -> None:
        task = asyncio.create_task(
            self._call.voice_filter.learn_turn(start_sec, end_sec)
        )
        self._learn_tasks.add(task)
        task.add_done_callback(self._learn_tasks.discard)

    async def _countdown(self, seconds: float) -> None:
        await asyncio.sleep(seconds)
        if self._call.phase == "review" and self._caller_voice_in_last(
            REVIEW_RESUME_GRACE_SEC
        ):
            # The caller may have just resumed; hold_on_speech ends
            # the review if the pause score confirms it in this time.
            await asyncio.sleep(REVIEW_RESUME_GRACE_SEC)
        if self._call.phase != "review":
            return
        self._timer_task = None
        logger.info("Review ended; sending the utterance (bot=%s)", self._call.bot_id)
        await self._call.generate_response()

    async def cancel_pending(self) -> None:
        """Discard the utterance in review. Nothing is sent to the bot."""
        if self._call.phase != "review":
            logger.info("cancel_pending ignored (phase=%s)", self._call.phase)
            return
        self.stop_timer()
        logger.info("Utterance in review cancelled by the caller")
        await self._call.discard_user_turn()
