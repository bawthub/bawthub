"""A call answered by a live speech model, with the bot doing the work (TASK-4246).

The live voice hears the caller and talks. What it can't answer it hands over,
and the caller's words then go to the bot as an ordinary turn, which saves them
and the bot's reply in the chat. What the voice handled itself is saved line by
line. Its retelling of a bot's reply isn't: the reply is already there.
"""

from __future__ import annotations

import asyncio
import functools
import re
import time
import uuid
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass, field
from logging import getLogger
from typing import TYPE_CHECKING, Any, Literal

import httpx
import numpy as np

import bawthub.openai_realtime_api_events as ora
from bawthub.connections import service_headers
from bawthub.constants import SAMPLE_RATE
from bawthub.live_voice.mic_gate import MicGate
from bawthub.live_voice.openai_live import OpenAILive
from bawthub.live_voice.provider import (
    HeardText,
    LiveEvent,
    LiveVoice,
    SpokenAudio,
    SpokenText,
    Usage,
)
from bawthub.llm.llm_utils import (
    LOST_REPLY_NOTICE,
    NOT_SENT_NOTICE,
    StatelessLLMStream,
    ends_sentence,
    idle_marked,
    refused_before_admission,
    stream_with_retry,
)
from bawthub.llm.spoken_answer import answer_spoken, answer_stream
from bawthub.llm_client import FAILURES, request_json
from bawthub.reply import Reply
from bawthub.tts.call_turns import note_chat_moved_on, release_from_call
from bawthub.voice_sessions import voice_sessions

if TYPE_CHECKING:
    from bawthub.handler import BawtHubHandler

logger = getLogger(__name__)

API = "/v1/internal/live-voice"
SPEAKING_LEVEL = 0.005
# Pauses inside the voice's own sentences are passed on up to this long.
GAP_SEC = 0.6
# Talked over, it is silenced at once; the model stops a second or two later and
# may answer before the caller is done. Its next line is what follows a gap this
# long, or any gap this long after the cut; without one it is heard again anyway.
CUT_GAP_SEC = 0.3
OLD_LINE_SEC = 1.5
CUT_SEC = 2.5
# The model writes down the caller's words this long after they are said, a second
# apart at most while they talk, and never its own echo (TASK-4361).
WORDS_BEHIND_SEC = 1.0
# News waits this long at most for the caller to stop talking.
CALLER_TALKS_SEC = 20.0
# Its line is over after this much quiet.
LINE_ENDS_SEC = 1.2
# Words of the caller's still arrive this long after the voice starts answering.
LATE_WORDS_SEC = 0.7
# Words that go on with their sentence this soon after it starts were said in a
# pause it took for the end: the line isn't saved before then (TASK-4340).
JOIN_SEC = 2.0
# The caller's last words can also trail a request for work.
SETTLE_SEC = 0.3
SETTLE_MAX_SEC = 1.0
UNANSWERED_SEC = 8.0
# The voice starts answering a question within this.
ANSWER_STARTS_SEC = 2.0
# News waits this long for a sentence it hasn't answered: the caller may only be
# thinking, and what it is told in a pause it says over them or forgets (TASK-4615).
NEWS_WAITS_SEC = 6.0
# A bot that stops writing this long is working; say what it has so far.
REPLY_IDLE_SEC = 0.7
MAX_TOLD_CHARS = 6000
# A line that couldn't be saved is tried once more after this.
SAVE_AGAIN_SEC = 1.0
# A session that ends sooner than this isn't opened again.
MIN_SESSION_SEC = 60.0

LOST = "The quick voice dropped out. This call goes on with the usual one."
REPLACED_NOTE = (
    "A newer request replaced this one before it was finished, and nobody is working "
    "on it now. Don't say it's done. If the newer result doesn't cover it, say so and "
    "offer to ask again."
)
_WORD = re.compile(r"\w")
# "Mm-hmm", "uh-huh": listening along, not cutting in. Pieces of it come alone.
_HUM = re.compile(r"(?:\W*(?:[hm]+|u[hm]+|huh)\b)+\W*", re.IGNORECASE)
# The live voice's hums mostly sound for 0.3 to 0.5 s.
HUM_MAX_SEC = 0.6
# The live model puts a space before some marks: "check : what", "there —what".
_STRAY_SPACE = re.compile(r" (?=[,.?!:;](?:\s|$)|—\w)")
_SENTENCE_END = re.compile(r"[a-z0-9][.?!]$")  # not the first half of "U.S."
# How a line that stopped short is written, either side's.
_TRAILS_OFF = re.compile(
    r"(?:\.\.|…|[—–,-]|\b(?:u[hm]+|e[hr]+m?)\W*)[\"'”’)\s]*$", re.IGNORECASE
)
closing: set[asyncio.Task[None]] = set()


@dataclass
class Line:
    role: Literal["user", "assistant"]
    start: float
    text: str = ""
    last: float = 0.0
    # The voice is retelling what the bot wrote.
    retelling: bool = False
    # The chat message this line follows.
    after: str = ""
    # Its message in the chat, and the live line's words it accounts for.
    id: str = field(default_factory=lambda: f"lv-{uuid.uuid4().hex}")
    items: list[str] = field(default_factory=list)

    def __post_init__(self) -> None:
        self.items = self.items or [self.id]


# About how long the word its transcript just named takes to say; the voice
# doesn't time its words.
WORD_SEC = 0.3


def tidy(text: str) -> str:
    return _STRAY_SPACE.sub("", " ".join(text.split()))


@dataclass(eq=False)
class Cut:
    """What the voice was saying, for the page's next connection (TASK-4301)."""

    line: Line
    # What it was given to say; "" when the words were its own.
    told: str
    # Where each word the page was sent ends in the line; the page counts the same way.
    word_ends: list[int] = field(default_factory=list)
    # The caller has moved on, so it stays unsaid.
    over: bool = False
    finished: bool = False


async def _carry_on(cut: Cut, call: BawtHubHandler, heard_words: int) -> None:
    ends = cut.word_ends[:heard_words]
    if cut.over or (cut.finished and len(ends) == len(cut.word_ends)):
        return
    if call.front is not None:
        call.front.carry_on(cut, tidy(cut.line.text[: ends[-1]] if ends else ""))


@dataclass(eq=False)
class Work:
    """One request of the caller's on its way through the bot."""

    began: float
    # The caller's words, until a request has carried them: first as heard,
    # then as the request being made of them.
    lines: list[Line] = field(default_factory=list)
    unsent: str = ""
    items: list[str] = field(default_factory=list)
    ref: str = ""
    # Its reply's place in the chat, and what the voice was already told of it.
    position: float = 0.0
    told: str = ""
    task: asyncio.Task[None] | None = field(default=None, repr=False)


def _loud(pcm: np.ndarray) -> bool:
    return float(np.sqrt(np.mean(np.square(pcm)))) >= SPEAKING_LEVEL


def start_voice(info: dict[str, Any]) -> LiveVoice:
    """The live voice llm-bawt's ``start`` answer describes."""
    return OpenAILive(
        model=info["model"], instructions=info["instructions"], history=info["history"]
    )


class LiveFront:
    def __init__(self, call: BawtHubHandler) -> None:
        self._call = call
        self.key = (call.bot_id, call.user_id, call.session_id)
        self._gate = MicGate(
            call.voice_filter,
            self._send_audio,
            lambda: self._speaking(GAP_SEC),
            self._talked_over,
        )
        self._voice: LiveVoice | None = None
        self._reply = Reply(call.output_queue, over=True)
        self._model = ""
        self._id = uuid.uuid4().hex
        self._opened_at = 0.0
        # The session's length so far, and how much of it is recorded.
        self._seconds = 0.0
        self._charged = 0.0
        self._charging: asyncio.Task[None] | None = None
        self._run_task: asyncio.Task[None] | None = None
        self._closing = False
        self._saves: asyncio.Queue[Line | None] = asyncio.Queue()
        # The caller's words not yet saved or handed over, oldest first.
        self._heard: list[Line] = []
        self._space = ""  # came alone, before the words it parts
        self._spoken: Line | None = None
        self._answered_at = 0.0  # when the voice's latest line began
        self._last_heard = 0.0
        self._last_words = 0.0  # not counting hums
        # They talked through the longest wait: nothing waits again until a gap.
        self._waited_out = False
        self._last_loud = 0.0
        self._lead_in: np.ndarray | None = None
        self._stopped = False
        self._plays_until = 0.0
        # When the caller silenced it, and what it said since its next line began.
        self._silenced_at = 0.0
        self._cut_short = False  # inside a sentence, so its end may still come
        self._next: list[SpokenAudio | SpokenText] | None = None
        self._next_loud = False
        self._between: list[SpokenAudio | SpokenText] = []  # words since it fell quiet
        self._words_at = 0.0  # when the last of them came
        self._unsounded = ""  # words dropped for want of a sound, which may be late
        self._caller_talked = 0.0
        self._in_order = asyncio.Lock()  # what was kept plays before what follows
        self._told = False
        self._telling = ""
        self._cut: Cut | None = None
        self._resuming: Cut | None = None
        self._opened = asyncio.Event()
        self._work: set[Work] = set()
        # When the latest request began, and its message in the chat.
        self._asked = (0.0, "")
        self._question_id: str | None = None

    # -- the call's side ---------------------------------------------------

    def start(self) -> None:
        # What a call moving to another bot waits for and ends (TASK-4241).
        self._call.reply = self._reply
        self._run_task = asyncio.create_task(self._run(), name="live_front")

    def hear(self, end_sec: float, samples: np.ndarray) -> None:
        self._gate.put(
            end_sec, np.zeros_like(samples) if self._call.paused else samples
        )

    async def typed(self, text: str) -> None:
        """The caller typed to the bot; the voice says the answer."""
        await self._note(f"The user typed to you: {text}\nIt is being worked on.")
        self._begin_work([], text, None)

    def opening(self) -> None:
        """The call was just moved to this bot, which speaks first."""
        self._begin_work([], "", None, opening=True)

    def news(self, text: str, started_at: float, turn_id: str) -> None:
        """Another turn of the bot ended during the call (TASK-3473)."""
        work = Work(began=started_at, ref=turn_id)
        self._start(work, self._tell_news(work, text))

    def carry_on(self, cut: Cut, heard: str) -> None:
        """Say the rest of a line the last connection dropped in."""
        self._start(Work(began=time.time()), self._tell_rest(cut, heard))

    async def stop(self) -> None:
        """The caller pressed Stop talking."""
        self._stopped = True
        self._silenced_at, self._next = 0.0, None
        self._cleared()
        self._moved_on()
        await self._out(ora.BawtHubInterruptedByVAD())
        await self._note("The user pressed Stop. Stop talking and wait for them.")

    async def close(self) -> None:
        """End the session and settle its last lines and cost."""
        self._closing = True
        self._settle_up()
        if self._run_task is None:
            return
        if self._voice is not None:
            await self._voice.close()
        try:
            await asyncio.wait_for(asyncio.shield(self._run_task), 10)
        except TimeoutError:
            self._run_task.cancel()

    def _settle_up(self) -> None:
        """Nothing more is said or handed over here; keep what there is."""
        for work in list(self._work):
            if work.task is not None:
                work.task.cancel()
            if work.unsent:
                work.lines = [Line("user", work.began, work.unsent, items=work.items)]
            for line in work.lines:
                self._save(line)
            work.lines, work.unsent = [], ""
            if work.ref:
                # Chat voice reads what this call never got to say.
                release_from_call(
                    work.ref,
                    work.position or work.began,
                    heard_text=work.told or None,
                )
                voice_sessions.reply_released(self.key[1] or "")
        self._save_heard(before=float("inf"))
        self._finish_spoken()
        self._reply.over = True
        self._saves.put_nowait(None)

    def close_later(self) -> None:
        """:meth:`close` without holding up a hang-up."""
        self._closing = True
        task = asyncio.create_task(self.close())
        closing.add(task)
        task.add_done_callback(closing.discard)

    # -- the session -------------------------------------------------------

    def _scope(self) -> dict[str, Any]:
        bot_id, user_id, session_id = self.key
        return {
            "bot_id": bot_id,
            "user_id": user_id or "default",
            **({"session_id": session_id} if session_id else {}),
        }

    async def _post(self, route: str, body: dict[str, Any]) -> Any:
        return await request_json(
            "POST", f"{API}/{route}", deadline=5, json=body, headers=service_headers()
        )

    async def _run(self) -> None:
        saver = asyncio.create_task(self._save_all())
        try:
            await self._converse()
        except Exception:
            logger.exception("Live voice failed (bot=%s)", self.key[0])
        if not self._closing:
            await self._give_back()
        if self._charging is not None:
            await self._charging
            await self._charge()  # once more, if the last report failed
        await saver

    async def _converse(self) -> None:
        info = await self._post("start", self._scope())
        self._model = info["model"]
        voice = start_voice(info)
        await voice.open()
        self._voice, self._opened_at = voice, time.time()
        if self._closing:
            await voice.close()
            return
        self._opened.set()
        logger.info("Live voice %s answers (bot=%s)", self._model, self.key[0])
        # It hears the caller itself, so the recognizer's place goes free.
        await self._call.quest_manager.remove("stt")
        reading = asyncio.create_task(self._read(voice))
        others = [
            asyncio.create_task(self._gate.run()),
            asyncio.create_task(self._tick()),
        ]
        try:
            done, _ = await asyncio.wait(
                {reading, *others}, return_when=asyncio.FIRST_COMPLETED
            )
            for task in done:
                task.result()
        finally:
            for task in (reading, *others):
                task.cancel()
            await asyncio.gather(reading, *others, return_exceptions=True)
            if not self._closing:
                await voice.close()

    async def _give_back(self) -> None:
        """The session ended by itself: open another, or go on without one."""
        call = self._call
        again = self._voice is not None and (
            time.time() - self._opened_at >= MIN_SESSION_SEC
        )
        self._settle_up()
        if call.front is not self or call.ended:
            return
        if again:
            call.front = LiveFront(call)
            call.front.start()
            return
        if not call.stt_link.started:
            await call.stt_link.start_up()
        call.live_voice = False
        call.front = None
        call.waiting_for_user_start_time = call.audio_received_sec()
        await call.set_phase("listening")
        await self._out(ora.BawtHubVoiceNotice(text=LOST))

    async def _read(self, voice: LiveVoice) -> None:
        async for event in voice.events():
            async with self._in_order:
                await self._on_event(event)

    async def _on_event(self, event: LiveEvent) -> None:
        if self._closing and not isinstance(event, Usage):
            return  # the call may be another bot's by now
        if isinstance(event, SpokenText):
            event = self._with_unsounded(event)
        if isinstance(event, SpokenAudio | SpokenText) and await self._must_wait(event):
            await self._after_cut(event)
        elif isinstance(event, SpokenAudio | SpokenText):
            await self._say(event)
        elif isinstance(event, HeardText):
            if item_id := self._on_heard(event.text):
                await self._out(
                    ora.ConversationItemInputAudioTranscriptionDelta(
                        delta=event.text,
                        start_time=self._call.audio_received_sec(),
                        item_id=item_id,
                        spaced=True,
                    )
                )
            if _WORD.search(event.text) and not _HUM.fullmatch(event.text):
                self._last_words = time.time()
                await self._heard_over()
        elif isinstance(event, Usage):
            self._seconds = max(self._seconds, event.seconds)
            if self._charging is None or self._charging.done():
                self._charging = asyncio.create_task(self._charge())
        else:
            self._hand_over(event.work_id)

    async def _say(self, event: SpokenAudio | SpokenText) -> None:
        if isinstance(event, SpokenAudio):
            await self._on_audio(event.pcm)
        else:
            await self._on_spoken(event.text)

    async def _out(self, item: Any) -> None:
        await self._call.output_queue.put(item)

    async def _send_audio(self, samples: np.ndarray) -> None:
        if self._voice is not None:
            await self._voice.send_audio(samples)

    async def _note(self, text: str, work_id: str | None = None) -> None:
        if self._voice is not None:
            await self._voice.note(text, work_id)

    async def _tell(self, text: str, work_id: str | None = None) -> None:
        if self._voice is not None:
            # Another line starts here, and it retells this.
            if self._spoken is not None:
                self._save_heard(before=self._spoken.start)
            self._finish_spoken()
            self._told, self._telling = True, text
            await self._voice.tell(text, work_id)

    async def _charge(self) -> None:
        while (seconds := self._seconds) > self._charged:
            try:
                await self._post(
                    "usage",
                    {
                        "call_id": self._id,
                        "bot_id": self.key[0],
                        "model": self._model,
                        "seconds": seconds,
                        "started_at": self._opened_at,
                    },
                )
            except FAILURES as exc:
                # The next report carries this time too.
                logger.warning("Live voice time not charged: %s", type(exc).__name__)
                return
            self._charged = seconds

    # -- what is said ------------------------------------------------------

    def _caller_talks_on(self) -> bool:
        """Told by their words, so it works without a voiceprint, and noise isn't it."""
        return self._gate.sound and time.time() - self._last_words < WORDS_BEHIND_SEC

    async def _heard_over(self) -> None:
        """Words of the caller's came while the voice talks: silence it if they go on.

        The first ones after a line starts were said before it.
        """
        spoken = self._spoken
        if (
            spoken is not None
            and time.time() - spoken.start > WORDS_BEHIND_SEC
            and self._gate.sound  # not just a word
            and not self._waited_out
        ):
            await self._talked_over()

    async def _must_wait(self, event: SpokenAudio | SpokenText) -> bool:
        """Whether this is dropped or kept until the caller is done."""
        if self._silenced_at:
            return True
        starts = (
            _WORD.search(event.text)
            if isinstance(event, SpokenText)
            else _loud(event.pcm)
        )
        if self._stopped or not starts or self._speaking(GAP_SEC):
            return False
        # What it was told can wait for a sound that may be them; an answer can't.
        resumes = self._told and self._gate.new_sound
        if self._waited_out or not (self._caller_talks_on() or resumes):
            return False
        # It broke off by itself and starts again while they are still talking, or
        # they went on between its being told something and its saying it.
        await self._silence()
        return True

    async def _silence(self) -> None:
        self._silenced_at = self._caller_talked = time.time()
        said = self._spoken.text if self._spoken is not None else ""
        self._cut_short = bool(said) and not ends_sentence(said)
        self._next = None
        self._between.clear()
        self._unsounded = ""
        self._cleared()
        self._moved_on()
        self._finish_spoken()
        await self._call.set_phase("waiting_llm" if self._work else "listening")

    async def _talked_over(self) -> None:
        """The caller was recognized talking over the voice: silence it now."""
        now = time.time()
        spoken = self._spoken
        if (
            self._stopped
            or self._silenced_at
            or spoken is None
            or now - spoken.start <= LATE_WORDS_SEC
            or not self._speaking(GAP_SEC)
        ):
            return  # it may be answering the words they are just finishing
        logger.info("Live voice: talked over, silenced")
        await self._out(ora.BawtHubInterruptedByVAD())
        await self._silence()

    def _cleared(self) -> None:
        """The page dropped what it had left to play."""
        self._plays_until = 0.0
        self._last_loud = min(self._last_loud, time.time())

    async def _after_cut(self, event: SpokenAudio | SpokenText) -> None:
        """Drop the rest of the line talked over; keep the next for when they stop."""
        now = time.time()
        gap = now - self._last_loud
        if isinstance(event, SpokenText):
            self._between.append(event)
            self._words_at = now
        elif _loud(event.pcm):
            if gap >= GAP_SEC and (
                self._next is None or self._talked_on() or self._old_end()
            ):
                self._next = [*self._between]  # in place of any line before it
            self._last_loud, self._next_loud = now, True
            self._between.clear()
        elif self._next is None:
            if gap >= CUT_GAP_SEC or now - self._silenced_at >= OLD_LINE_SEC:
                # A line's first words come a moment before its sound.
                self._next, self._next_loud = [*self._between], False
        elif not self._next_loud:
            self._next = [e for e in self._next if isinstance(e, SpokenText)]
        elif gap >= GAP_SEC:
            return await self._play_next()  # only the quiet after its line
        if self._next is not None:
            self._next.append(event)
        await self._play_next(event)

    async def _play_next(self, event: SpokenAudio | SpokenText | None = None) -> None:
        """Play what was kept, once the caller has been quiet long enough."""
        now = time.time()
        since = now - self._silenced_at
        if (
            self._gate.caller_talking
            or self._caller_talks_on()
            or (self._gate.new_sound and since < UNANSWERED_SEC)
        ):
            self._caller_talked = now
        if self._next is None and now - self._last_loud >= GAP_SEC:
            self._next, self._next_loud = [*self._between], False
        if now - self._words_at >= GAP_SEC:  # words whose sound never came
            if self._between:
                self._unsounded = "".join(
                    e.text for e in self._between if isinstance(e, SpokenText)
                )
            self._between.clear()
            if self._next and not self._next_loud:
                self._next = []
        unsure = self._old_end()
        if self._next and self._next_loud:
            words = self._next_words()
            whole = ends_sentence(words) and not _TRAILS_OFF.search(words)
            done = whole or self._speaking(GAP_SEC)
            breath = not _WORD.search(words)  # so far
            if not done and (breath or self._talked_on()):  # it broke off for them
                self._next, self._next_loud = [*self._between], False
            else:
                unsure = unsure or breath or not done
        # Not in the gaps between their words. A line they talked on after, or one
        # that may be no answer, waits longer: the voice may have a better one coming.
        talked_on = self._talked_on() and self._next and self._next_loud
        wait = ANSWER_STARTS_SEC if talked_on or unsure else GAP_SEC
        waiting = now - self._caller_talked < wait or self._words_coming()
        if waiting and since < CALLER_TALKS_SEC:
            return
        if self._next is not None or since >= CUT_SEC:
            if self._only_hums():
                self._next = event = None  # late, it only breaks into their thought
            held, self._next = self._next or ([event] if event else []), None
            self._silenced_at = 0.0
            self._waited_out = since >= CALLER_TALKS_SEC
            for kept in held:
                await self._say(kept)

    def _only_hums(self) -> bool:
        """What was kept is a hum and nothing more: sound can come before its words."""
        kept = [e.pcm for e in self._next or [] if isinstance(e, SpokenAudio)]
        loud = sum(pcm.size for pcm in kept if _loud(pcm)) / SAMPLE_RATE
        return (
            _HUM.fullmatch(self._next_words()) is not None
            and loud <= HUM_MAX_SEC
            and not self._speaking(GAP_SEC)
        )

    def _with_unsounded(self, event: SpokenText) -> SpokenText:
        """Give a line back its first words when their sound was only late.

        The voice can write "In a high" 0.8 s before it says it (TASK-4653). Its next
        words then go on in lowercase; after words it never says, a new line starts.
        """
        first, before = _WORD.search(event.text), self._unsounded
        if first is None or not before:
            return event
        self._unsounded = ""
        if (
            time.time() - self._words_at >= CUT_SEC
            or not first[0].islower()
            or ends_sentence(before)
            or _TRAILS_OFF.search(before)
        ):
            return event
        return SpokenText(before + event.text)

    def _next_words(self) -> str:
        return "".join(e.text for e in self._next or [] if isinstance(e, SpokenText))

    def _old_end(self) -> bool:
        """What was kept reads like the end of the line talked over.

        The voice nearly always starts a line with a capital.
        """
        words = self._next_words()
        first = _WORD.search(words)
        return (
            self._cut_short
            and first is not None
            and first[0].islower()
            and ends_sentence(words)
        )

    def _words_coming(self) -> bool:
        """The caller stopped inside a sentence: they may only be thinking.

        Their words come late, and only about half of what they finish gets a mark.
        """
        said = self._heard[-1].text.rstrip() if self._heard else ""
        trails_off = bool(_TRAILS_OFF.search(said))
        if not said or (ends_sentence(said) and not trails_off):
            return False
        wait = ANSWER_STARTS_SEC if trails_off or self._gate.sound else WORDS_BEHIND_SEC
        return time.time() - self._last_words < wait

    def _talked_on(self) -> bool:
        """The caller went on after the voice's line; a shorter gap is inside it."""
        return self._caller_talked - self._last_loud >= GAP_SEC

    def _speaking(self, within: float) -> bool:
        return time.time() - self._last_loud < within

    async def _on_audio(self, pcm: np.ndarray) -> None:
        loud = _loud(pcm)
        if self._stopped:
            if loud:
                self._last_loud = time.time()
            elif not self._speaking(GAP_SEC):
                self._stopped = False
            return
        if not loud and not self._speaking(GAP_SEC):
            self._lead_in = pcm  # a word's soft start can sit at its end
            return
        lead_in, self._lead_in = self._lead_in, None
        if loud:
            # A line kept for the caller to finish plays behind its arrival.
            self._last_loud = max(time.time(), self._plays_until)
            await self._open_spoken()
        for part in (lead_in, pcm):
            if part is not None:
                self._plays_until = (
                    max(time.time(), self._plays_until) + part.size / SAMPLE_RATE
                )
                await self._out((SAMPLE_RATE, part))
        self._call.voice_filter.add_reply_audio(f"live:{self._model}", pcm)

    async def _open_spoken(self) -> Line:
        now = time.time()
        if self._spoken is None:
            # With a question of the caller's still open, it answers that too.
            retelling = self._told and not self._heard
            self._spoken = Line("assistant", now, last=now, retelling=retelling)
            self._cut = Cut(self._spoken, self._telling if retelling else "")
            if self._resuming is not None:
                self._resuming.over = True  # this line has what was left of it
                self._resuming = None
            self._reply.over = False
            created = ora.ResponseCreated(
                response=ora.Response(status="in_progress", voice=self._model)
            )
            voice_sessions.reply_begun(
                self._call.page_id,
                created.event_id,
                words_sent=False,
                carry_on=functools.partial(_carry_on, self._cut),
            )
            await self._out(created)
            await self._call.set_phase("speaking_tts")
        self._spoken.last = now
        return self._spoken

    async def _on_spoken(self, text: str) -> None:
        if self._stopped or (self._spoken is None and not _WORD.search(text)):
            return  # a mark alone is what is left of a line that was cut
        line = await self._open_spoken()
        if not line.text:
            # What came before was a breath.
            line.start = self._answered_at = time.time()
        elif _SENTENCE_END.search(line.text) and text[:1].isupper():
            text = f" {text}"  # the voice went on after a pause
        if self._cut is not None:
            said = len(line.text)
            self._cut.word_ends += [said + w.end() for w in re.finditer(r"\S+", text)]
        line.text += text
        await self._out(
            ora.ResponseTextDelta(delta=text, at=0.0, end=WORD_SEC, spaced=True)
        )

    def _on_heard(self, text: str) -> str:
        """Add to the caller's line and give its id; "" if that is already dealt with."""
        now = time.time()
        self._last_heard = now
        spoken = self._spoken
        talked_over = (
            spoken is not None
            and bool(spoken.text)
            and now - spoken.start > LATE_WORDS_SEC
            and bool(_WORD.search(text))
        )
        if spoken is None or talked_over:
            self._moved_on()
        if self._heard and self._another_line(text, now):
            self._save_heard(before=self._answered_at)
        if not self._heard:
            if not _WORD.search(text):
                self._space = " " if text[-1:].isspace() else self._space
                return ""
            self._call.words_heard += 1
            self._heard.append(Line("user", now, text=self._space))
            self._space = ""
            self._told = False
        self._heard[-1].text += text
        return self._heard[-1].id

    def _another_line(self, text: str, now: float) -> bool:
        """Whether words that came after the voice's answer began are a new request.

        The live model starts one with a capital, and writes on in lowercase when
        the caller only paused. A script without capitals counts as new.
        """
        line, first = self._heard[-1], _WORD.search(text)
        answered = self._answered_at
        if (
            first is None
            or max(line.start, line.last) >= answered
            or now - answered <= LATE_WORDS_SEC
        ):
            return False
        if first[0].islower():
            line.last = now  # the rest of what they say now is this line's too
            return False
        return True

    def _moved_on(self) -> None:
        if self._cut is not None:
            self._cut.over = True

    async def _tick(self) -> None:
        while True:
            await asyncio.sleep(0.1)
            if not self._caller_talks_on():
                self._waited_out = False
            if self._silenced_at:
                async with self._in_order:
                    # The voice may have nothing more to send.
                    if self._silenced_at and not self._closing:
                        await self._play_next()
            now = time.time()
            spoken = self._spoken
            if spoken is not None:
                ended = now - max(spoken.last, self._last_loud) >= LINE_ENDS_SEC
                if spoken.text and (ended or now - spoken.start >= JOIN_SEC):
                    self._save_heard(before=spoken.start)
                if ended:
                    self._finish_spoken()
                    await self._call.set_phase(
                        "waiting_llm" if self._work else "listening"
                    )
            elif self._heard and now - self._last_heard >= UNANSWERED_SEC:
                self._save_heard(before=now)

    def _save_heard(self, before: float) -> None:
        while self._heard and self._heard[0].start < before:
            self._save(self._heard.pop(0))

    def _finish_spoken(self) -> None:
        line, self._spoken = self._spoken, None
        self._reply.over = True
        if line is None:
            return
        if self._cut is not None:
            self._cut.finished = not self._closing
        began, message_id = self._asked
        if began <= line.start:
            line.after = message_id
        self._save(line)

    def _save(self, line: Line) -> None:
        self._saves.put_nowait(line)

    async def _save_all(self) -> None:
        """Write the lines in order, each before the page hears of it."""
        while (line := await self._saves.get()) is not None:
            content = tidy(line.text)
            saved = (
                not content or line.retelling or await self._save_line(line, content)
            )
            await self._out(
                ora.ResponseAudioDone()
                if line.role == "assistant"
                else ora.ConversationItemInputAudioTranscriptionCompleted(
                    item_ids=line.items, unsaved_text="" if saved else content
                )
            )
            self._saves.task_done()

    async def _save_line(self, line: Line, content: str) -> bool:
        body = {
            **self._scope(),
            "id": line.id,  # the same both times, so it is kept once
            "role": line.role,
            "content": content,
            "timestamp": line.start,
            **({"after": line.after} if line.after else {}),
        }
        for wait in (SAVE_AGAIN_SEC, None):
            try:
                await self._post("lines", body)
                return True
            except FAILURES as exc:
                logger.warning("Call line not saved: %s", type(exc).__name__)
            if wait is not None:
                await asyncio.sleep(wait)
        return False

    # -- what the bot does -------------------------------------------------

    def _hand_over(self, work_id: str) -> None:
        """The caller's words since the voice last spoke go to the bot."""
        spoken = self._spoken
        lines = self._heard
        if spoken is not None and lines and lines[-1].start > spoken.start:
            self._save_heard(before=spoken.start)
            self._finish_spoken()  # the bot should know what this answers
        lines, self._heard = self._heard, []
        self._begin_work(lines, "", work_id)

    def _begin_work(
        self,
        lines: list[Line],
        text: str,
        work_id: str | None,
        opening: bool = False,
    ) -> None:
        # What the voice says from their first word on follows the request.
        began = lines[0].start if lines else time.time()
        work = Work(began=began, lines=lines, unsent=text)
        self._start(work, self._do_work(work, work_id, opening))

    def _start(self, work: Work, doing: Any) -> None:
        self._work.add(work)
        work.task = asyncio.create_task(doing)

        def done(task: asyncio.Task[None]) -> None:
            self._work.discard(work)
            if not task.cancelled() and task.exception() is not None:
                logger.error("Live voice work failed", exc_info=task.exception())

        work.task.add_done_callback(done)

    async def _tell_rest(self, cut: Cut, heard: str) -> None:
        await self._opened.wait()
        await self._quiet()
        if self._heard:
            return  # they went on to something else
        logger.info("Carrying on a line cut off by a dropped connection")
        await self._tell(
            "The connection dropped while you were talking, and is back. "
            f"You were telling the user: {cut.told or tidy(cut.line.text)}\n"
            f"They heard you say: {heard or '(nothing)'}\n"
            "Go on with what they didn't hear. Don't repeat what they heard, and "
            "don't mention the connection."
        )
        self._telling, self._resuming = cut.told or cut.line.text, cut

    async def _tell_news(self, work: Work, text: str) -> None:
        await self._opened.wait()
        await self._quiet()
        note_chat_moved_on(self._call.user_id, self._call.bot_id, work.began)
        await self._tell(f"News: {text[:MAX_TOLD_CHARS]}")

    async def _quiet(self) -> None:
        """Wait until nobody is talking and the caller's last question is answered.

        Told something earlier, the voice runs it into that answer, and the
        whole line is saved although the chat already has half of it.
        """
        until = time.time() + CALLER_TALKS_SEC
        while (
            self._speaking(GAP_SEC)
            or time.time() - self._last_heard
            < (NEWS_WAITS_SEC if self._heard else GAP_SEC)
            # Their words arrive a second or more behind their voice.
            or (
                (
                    self._gate.caller_talking
                    or self._gate.new_sound
                    or self._caller_talks_on()
                )
                and time.time() < until
            )
        ):
            await asyncio.sleep(0.05)

    async def _settled(self, work: Work) -> str:
        """The request, once the caller's last words are in.

        Late words land in ``_heard``: they belong to this request unless the
        voice has started answering since.
        """
        until = time.time() + SETTLE_MAX_SEC
        while time.time() - self._last_heard < SETTLE_SEC and time.time() < until:
            await asyncio.sleep(0.05)
        work.lines += self._heard
        self._heard = []
        return tidy("".join(line.text for line in work.lines))

    async def _do_work(
        self,
        work: Work,
        work_id: str | None,
        opening: bool,
    ) -> None:
        call = self._call
        request = "" if opening else work.unsent or await self._settled(work)
        work.items = [item for line in work.lines for item in line.items]
        work.lines, work.unsent = [], request
        if not opening and not _WORD.search(request):
            await self._note("Nothing new was asked, so nothing was started.", work_id)
            return
        await call.switch.settled()
        await call.set_phase("waiting_llm")
        await self._saves.join()
        problems: list[str] = []

        async def on_notice(notice: str) -> None:
            problems.append(notice)
            await self._out(ora.BawtHubVoiceNotice(text=notice, failed=llm.failed))

        llm = StatelessLLMStream(
            tts_mode=True,
            include_summaries=call.include_summaries,
            animations=call.animations,
            avatar_visible=call.avatar_visible,
            user_id=call.user_id or "default",
            bot=call.bot_id or None,
            on_notice=on_notice,
            session_id=call.session_id,
        )

        def accepted() -> None:
            work.position = time.time()
            note_chat_moved_on(call.user_id, call.bot_id, work.position)

        def sent() -> None:
            """The words are out of this call's hands, so the page lets go of them too."""
            work.unsent = ""
            if work.items:
                call.output_queue.put_nowait(
                    ora.ConversationItemInputAudioTranscriptionCompleted(
                        item_ids=work.items, unsaved_text=""
                    )
                )
                work.items = []

        llm.on_accepted = accepted
        llm.on_sent = sent
        ticket = llm.call_handover_ticket = call.switch.ticket
        messages = [{"role": "user", "content": request}]
        question, self._question_id = self._question_id, None
        spoken = await answer_spoken(
            bot=call.bot_id,
            user_id=call.user_id or "default",
            text=request,
            question_id=question,
            on_sent=sent,
        )
        new_turn = True
        open_stream: Callable[[], AsyncIterator[str]]
        if spoken is None:
            work.unsent = request

            def open_stream() -> AsyncIterator[str]:
                return llm.chat_completion(messages)
        else:
            open_stream, new_turn = answer_stream(spoken, llm, messages)
        if new_turn:
            work.ref = llm.user_message_id
            if not opening:
                self._asked = (work.began, llm.user_message_id)
                call.switch.words_sent(llm.user_message_id)
        stream = call.switch.until_handed_off(
            self._reply, stream_with_retry(open_stream, [0], lambda: self._closing)
        )
        said = ""
        rest = ""
        try:
            async for delta in idle_marked(stream, REPLY_IDLE_SEC):
                if delta is not None:
                    rest += delta
                elif rest.strip() and ends_sentence(rest):
                    await self._quiet()
                    said, rest = said + rest, ""
                    work.told = said
                    await self._tell(
                        f"Update: {said[-MAX_TOLD_CHARS:].strip()}", work_id
                    )
                self._question_id = llm.spoken_question_id or self._question_id
        except (httpx.HTTPError, ValueError) as exc:
            logger.warning("Live voice work got no reply: %r", exc)
            if spoken is None and (
                not llm.request_sent or refused_before_admission(exc)
            ):
                work.unsent = ""  # the page has them now
                if self._asked[1] == llm.user_message_id:
                    self._asked = (0.0, "")  # the chat never gets that message
                problems.append(NOT_SENT_NOTICE)
                await self._out(
                    ora.BawtHubVoiceNotice(
                        text=NOT_SENT_NOTICE,
                        refused=True,
                        unsent_text=request,
                        failed=True,
                    )
                )
            else:
                problems.append(LOST_REPLY_NOTICE)
                await self._out(
                    ora.BawtHubVoiceNotice(text=LOST_REPLY_NOTICE, failed=True)
                )
        finally:
            if ticket is not None and llm.request_sent:
                call.switch.ticket_used(ticket)
        if not self._reply.handed_off.is_set():
            await self._quiet()
        if self._reply.handed_off.is_set():
            return  # the call goes on with another bot; the rest is in the chat
        work.ref = ""  # from here on this call has it
        if llm.replaced:
            await self._note(REPLACED_NOTE, work_id)
        elif rest.strip():
            more = "" if len(rest) <= MAX_TOLD_CHARS else "\n(The rest is in the chat.)"
            await self._tell(f"Result: {rest[:MAX_TOLD_CHARS].strip()}{more}", work_id)
        elif problems:
            await self._tell(f"Problem: {problems[-1]}", work_id)
        elif said:
            await self._note("Done. The last update was the whole result.", work_id)
        elif llm.settled:
            await self._note(
                "This joined work already running; its result covers it.", work_id
            )
        else:
            await self._out(ora.BawtHubVoiceNotice(text=LOST_REPLY_NOTICE, failed=True))
            await self._tell(f"Problem: {LOST_REPLY_NOTICE}", work_id)
