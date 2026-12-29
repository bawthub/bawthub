"""Lets only the caller's voice through to a live speech model (TASK-4246).

A live model answers whatever it hears, and there is no transcript to drop
other people's words from first. So the start of every sound is held back for a
moment, compared with the caller's voiceprint, and then sent on at once or
replaced with silence. As in an ordinary call, everything passes without a
usable voiceprint, or until this call has once clearly matched it (a voiceprint
from another microphone can miss the caller altogether).

While the bot talks, its echo is in the microphone too. The live model knows its
own voice and doesn't answer it, so the echo passes: turning it away also turned
away the caller talking over it, for seconds (TASK-4340). Only someone who is
neither the caller nor the bot is then shut out.
"""

from __future__ import annotations

import asyncio
import collections
import logging
from collections.abc import Awaitable, Callable
from typing import Literal

import numpy as np

from bawthub.constants import SAMPLE_RATE
from bawthub.voice_filter import BOT_VOICE_MARGIN, VoiceFilter

logger = logging.getLogger(__name__)

# Over 1,900 LibriSpeech openings, 0.6 s at 0.25 kept 97% of the caller's (88%
# in noise) and let in 6% of strangers'. More audio separates them better.
DECIDE_SEC = 0.6
OPEN_SCORE = 0.25
# A turned-away voice is scored again as it goes on, on this much of it.
REJUDGE_EVERY_SEC = 0.2
REJUDGE_WINDOW_SEC = 1.2
REJUDGE_MIN_SEC = 0.8
REOPEN_SCORE = 0.35
# "Yes" is over before the decision. Below MIN_JUDGE_SEC there is no telling.
MIN_JUDGE_SEC = 0.25
SHORT_SEC = 0.5
SHORT_SCORE = 0.18
# Over the bot's voice, the caller also has to be ahead of it by this much. Of 52
# callers over quiet and loud echo that found 51, in 0.6 s for most; echo alone
# passed for one about once in two minutes, and strangers in one case of ten.
CALLER_LEAD = 0.1
# Silencing the bot takes a clearer lead, or two such matches in a row.
CLEAR_LEAD = 0.2
CUT_SCORE = 0.3
OVER_DOUBTS = 3
# Someone else can take over while the caller is being heard.
RECHECK_EVERY_SEC = 0.5
SOUND_ENDS_SEC = 0.35
# The caller's first words are written down 1.4 to 1.8 s after they start talking.
NEW_SOUND_SEC = 2.0
# Sound is this far over the room's own level.
ROOM_FACTOR = 3.0
MIN_LEVEL = 0.003
ROOM_SEC = 5.0

State = Literal["quiet", "deciding", "open", "echo", "shut"]


async def _nothing() -> None:
    pass


class MicGate:
    """One call's gate. ``put`` never waits; ``run`` judges and sends in order."""

    def __init__(
        self,
        voice_filter: VoiceFilter,
        send: Callable[[np.ndarray], Awaitable[None]],
        bot_speaking: Callable[[], bool] = lambda: False,
        talked_over: Callable[[], Awaitable[None]] = _nothing,
    ) -> None:
        self._filter = voice_filter
        self._send = send
        self._bot_speaking = bot_speaking
        # Awaited each time the caller is recognized talking over the bot.
        self._talked_over = talked_over
        self._frames: asyncio.Queue[tuple[float, np.ndarray]] = asyncio.Queue()
        self.state: State = "quiet"
        self._held: list[np.ndarray] = []
        self._started = 0.0
        self._sound_end = 0.0
        self._sounds = False
        self._sound_start = float("-inf")
        self._now = 0.0
        self._judged = 0.0
        self._doubts = 0
        self._known = False  # at the last look
        self._levels: collections.deque[tuple[float, float]] = collections.deque()

    def put(self, end_sec: float, samples: np.ndarray) -> None:
        self._frames.put_nowait((end_sec, samples))

    async def run(self) -> None:
        while True:
            await self.step(*await self._frames.get())

    @property
    def sound(self) -> bool:
        """Something passes that isn't silence: a voice, noise or the bot's echo."""
        return self._sounds and self.state != "shut"

    @property
    def new_sound(self) -> bool:
        """It began so recently that it can be the caller, with no words yet."""
        return self.sound and self._now - self._sound_start < NEW_SOUND_SEC

    @property
    def caller_talking(self) -> bool:
        return self.state in ("deciding", "open")

    def _is_sound(self, end_sec: float, samples: np.ndarray) -> bool:
        level = float(np.sqrt(np.mean(np.square(samples)))) if samples.size else 0.0
        self._levels.append((end_sec, level))
        while self._levels[0][0] < end_sec - ROOM_SEC:
            self._levels.popleft()
        room = float(np.percentile([v for _, v in self._levels], 10))
        # Speech from the very first frame would otherwise count as the room.
        return level >= max(MIN_LEVEL, min(ROOM_FACTOR * room, 0.02))

    async def step(self, end_sec: float, samples: np.ndarray) -> None:
        sound = self._is_sound(end_sec, samples)
        if sound:
            self._sound_end = end_sec
        ended = end_sec - self._sound_end >= SOUND_ENDS_SEC
        if not ended and not self._sounds:
            self._sound_start = end_sec
        self._sounds, self._now = not ended, end_sec
        if not self._filter.active:
            await self._release()
            await self._send(samples)
            self.state = "quiet"
            return
        start_sec = end_sec - samples.size / SAMPLE_RATE
        if self.state == "quiet":
            if not sound:
                await self._send(samples)
                return
            self.state, self._started, self._judged = "deciding", start_sec, start_sec
        if self.state == "deciding":
            self._held.append(samples)
            await self._decide(end_sec, ended)
        elif self._bot_speaking():
            if self.state == "shut":
                await self._send(np.zeros_like(samples))
                self._hold_recent(samples)
            else:
                await self._send(samples)
            await self._judge_over(end_sec, ended)
        elif self.state == "shut":
            await self._send(np.zeros_like(samples))
            self._hold_recent(samples)
            await self._listen_again(end_sec, ended)
        else:
            await self._send(samples)
            if self.state == "echo":  # and it goes on without the bot
                self.state, self._judged, self._doubts = "open", end_sec, 0
            if ended:
                self.state = "quiet"
            else:
                await self._check_takeover(end_sec)

    async def _release(self) -> None:
        held, self._held = self._held, []
        if held:
            await self._send(np.concatenate(held))

    def _hold_recent(self, samples: np.ndarray) -> None:
        self._held.append(samples)
        total = sum(h.size for h in self._held)
        while total - self._held[0].size >= REJUDGE_WINDOW_SEC * SAMPLE_RATE:
            total -= self._held.pop(0).size

    async def _score(self, start_sec: float, end_sec: float) -> float | None:
        return await self._filter.score_over_playback(
            start_sec, end_sec, min_sec=MIN_JUDGE_SEC
        )

    async def _judge_over(self, end_sec: float, ended: bool) -> None:
        """Who is heard while the bot talks: the caller, the bot or someone else."""
        if ended:
            self._held, self._known = [], False
            self.state = "quiet"
            return
        start_sec = max(self._started, end_sec - REJUDGE_WINDOW_SEC)
        if end_sec - self._judged < REJUDGE_EVERY_SEC:
            return
        self._judged = end_sec
        scores = await self._filter.scores_over_playback(
            start_sec, end_sec, min_sec=MIN_JUDGE_SEC
        )
        caller, bot = scores or (0.0, 0.0)
        known = caller >= OPEN_SCORE and caller - bot >= CALLER_LEAD
        if known or bot - caller >= BOT_VOICE_MARGIN or scores is None:
            self._doubts = 0
        elif self._filter.confirmed:
            self._doubts += 1
        if self._doubts >= OVER_DOUBTS:
            if self.state != "shut":
                logger.info(
                    "Live voice: not the caller over the bot, score %.2f", caller
                )
                if self._held:
                    await self._send(np.zeros_like(np.concatenate(self._held)))
                self.state = "shut"
        elif self._doubts == 0 or self.state != "shut":
            await self._release()
            self.state = "open" if known else "echo"
        known = known and caller >= CUT_SCORE
        sure = known and (caller - bot >= CLEAR_LEAD or self._known)
        self._known = known
        if sure and self._sound_end == end_sec:  # not just a "mm-hmm"
            await self._talked_over()

    async def _decide(self, end_sec: float, ended: bool) -> None:
        if not ended and end_sec - self._started < DECIDE_SEC:
            return
        if not ended and self._bot_speaking():
            self._doubts = OVER_DOUBTS - 1  # a stranger is shut out right away
            await self._judge_over(end_sec, ended)
            return
        score = await self._score(self._started, self._sound_end)
        needed = (
            SHORT_SCORE if self._sound_end - self._started <= SHORT_SEC else OPEN_SCORE
        )
        # A short sound while the bot talks can be its echo, or a "stop".
        passes = not self._filter.confirmed or self._bot_speaking()
        if score is None or score >= needed or passes:
            await self._release()
            self.state = "quiet" if ended else "open"
            self._judged, self._doubts = end_sec, 0
            return
        logger.info("Live voice: not the caller, score %.2f", score)
        await self._send(np.zeros(sum(h.size for h in self._held), np.float32))
        self._judged = end_sec
        if ended:
            self._held = []
            self.state = "quiet"
        else:
            self.state = "shut"

    async def _listen_again(self, end_sec: float, ended: bool) -> None:
        if ended:
            self._held = []
            self.state = "quiet"
            return
        held_sec = sum(h.size for h in self._held) / SAMPLE_RATE
        if end_sec - self._judged < REJUDGE_EVERY_SEC or held_sec < REJUDGE_MIN_SEC:
            return
        self._judged = end_sec
        score = await self._score(end_sec - held_sec, end_sec)
        if score is not None and score < REOPEN_SCORE:
            return
        await self._release()
        self.state, self._doubts = "open", 0

    async def _check_takeover(self, end_sec: float) -> None:
        if end_sec - self._judged < RECHECK_EVERY_SEC:
            return
        self._judged = end_sec
        # This also learns how the caller sounds on this call.
        if await self._filter.accept_word(end_sec, sound_end=end_sec):
            self._doubts = 0
            return
        self._doubts += 1
        if self._doubts >= 2:
            logger.info("Live voice: someone else took over")
            self.state = "shut"
