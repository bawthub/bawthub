"""TASK-4823: dictation that sends by itself once the speaker stops.

A pause ends the message by the call's own rules (``turn_end``). The final text
then stays on screen for ``DICTATION_REVIEW_SEC`` with the mic still open, so
talking on takes it back and the next pause reads the whole thing again.
"""

import asyncio
from collections.abc import Awaitable, Callable, Sequence
from logging import getLogger

import numpy as np

from bawthub.constants import (
    DICTATION_REVIEW_SEC,
    MIN_SILENCE_BEFORE_PAUSE_SEC,
    PUNCTUATING_STT_PROVIDERS,
    SAMPLE_RATE,
    SPEECH_RESUMED_PREDICTION,
)
from bawthub.speaker_level_gate import SpeakerLevelGate
from bawthub.stt.speech_to_text import SpeechToText
from bawthub.turn_end import (
    has_punctuation,
    is_pause,
    may_still_write,
    silence_to_end,
)
from bawthub.utterance_review import REVIEW_RESUME_GRACE_SEC, WORD_LEVEL_PAD_SEC

logger = getLogger(__name__)

SendFrame = Callable[[dict[str, object]], Awaitable[None]]


class AutoSend:
    def __init__(
        self,
        stt: SpeechToText,
        read: Callable[[], Awaitable[str]],
        send_frame: SendFrame,
    ) -> None:
        self._stt = stt
        # The final wording of everything said so far; "" when none of it
        # should be sent.
        self._read = read
        self._send_frame = send_frame
        self.gate = SpeakerLevelGate()
        self._punctuates = stt.provider in PUNCTUATING_STT_PROVIDERS
        self._last_word = ""
        self._last_word_sec = 0.0
        self._word_count = 0
        self._started_sec = 0.0
        # What was said so far isn't a message; wait for another word.
        self._nothing_to_send = False
        self._review: asyncio.Task[None] | None = None
        self._on_screen = False
        self._closed = False
        # The message to send, once the review ran out.
        self.message: asyncio.Future[str] = asyncio.get_running_loop().create_future()

    def _now(self) -> float:
        """Seconds of audio received; the recognizer times words by it too."""
        return self._stt.sent_samples / SAMPLE_RATE

    async def hear_audio(self, pcm: np.ndarray) -> None:
        now = self._now()
        self.gate.add_frame(now, pcm)
        if self._closed or self.message.done():
            return
        if self._review is not None:
            # TASK-3030: voice activity moves about a second before the word.
            if (
                self._stt.pause_prediction.value < SPEECH_RESUMED_PREDICTION
                and self.gate.allows_barge_in(now)
            ):
                await self._keep_listening()
        elif self._paused(now):
            self._review = asyncio.create_task(self._review_then_send())
            self._review.add_done_callback(self._review_ended)

    async def hear_word(self, text: str, start_sec: float) -> bool:
        """Note a word; False when it came from someone else in the room."""
        if not self.gate.accept_word(start_sec):
            return False
        if self._closed or self.message.done():
            return True
        talked_on = self._review is not None
        if talked_on or self._word_count == 0:
            # The pause score may not have caught up with this word.
            self._stt.pause_prediction.value = 0.0
        if self._word_count == 0:
            self._started_sec = self._now()
        self._word_count += 1
        self._last_word = text
        self._last_word_sec = start_sec
        self._nothing_to_send = False
        self._punctuates = self._punctuates or has_punctuation(text)
        if talked_on:
            # Last: audio heard while this waits must already know the word.
            await self._keep_listening()
        return True

    async def in_callers_voice(
        self, spans: Sequence[tuple[float, float]], _within: bool
    ) -> bool:
        """Words only the re-read has must be as loud as the speaker's own."""
        for start, end in spans:
            threshold = self.gate.threshold_db(start)
            if threshold is not None and threshold > self.gate.peak_db(
                start - WORD_LEVEL_PAD_SEC, end + WORD_LEVEL_PAD_SEC
            ):
                return False
        return True

    def close(self) -> None:
        """The speaker took over, or left: nothing is sent by itself."""
        self._closed = True
        if self._review is not None:
            self._review.cancel()
        self.message.cancel()

    def _paused(self, now: float) -> bool:
        if self._nothing_to_send:
            return False
        needed = silence_to_end(
            self._last_word,
            word_count=self._word_count,
            speech_sec=now - self._started_sec,
            punctuates=self._punctuates,
        )
        quiet = now - self._last_word_sec
        if needed is None or not is_pause(
            self._stt.pause_prediction.value, quiet, needed
        ):
            return False
        return not (
            self.gate.voice_in_last(MIN_SILENCE_BEFORE_PAUSE_SEC, now)
            and may_still_write(quiet, needed)
        )

    async def _keep_listening(self) -> None:
        review, self._review = self._review, None
        if review is not None and review is not asyncio.current_task():
            review.cancel()
        if self._on_screen:
            self._on_screen = False
            await self._send_frame({"type": "listening"})

    async def _review_then_send(self) -> None:
        self._on_screen = True
        await self._send_frame({"type": "checking"})
        try:
            text = await self._read()
        except Exception:
            # The words are still on screen and the Send button still works.
            logger.exception("Dictation could not send by itself")
            text = ""
        if not text:
            self._nothing_to_send = True
            await self._keep_listening()
            return
        await self._send_frame(
            {"type": "review", "text": text, "seconds": DICTATION_REVIEW_SEC}
        )
        await asyncio.sleep(DICTATION_REVIEW_SEC)
        if self.gate.voice_in_last(REVIEW_RESUME_GRACE_SEC, self._now()):
            # TASK-3074: they may have just resumed; the pause score is about a
            # second behind and ends this review if they did.
            await asyncio.sleep(REVIEW_RESUME_GRACE_SEC)
        if not self.message.done():
            self.message.set_result(text)

    def _review_ended(self, review: asyncio.Task[None]) -> None:
        if self._review is review:
            self._review = None
        if not review.cancelled() and (error := review.exception()) is not None:
            logger.info("Dictation review could not be shown: %r", error)
            self._nothing_to_send = True
