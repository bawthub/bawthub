import asyncio
import collections
import functools
import time
from collections.abc import AsyncIterator, Callable, Coroutine
from logging import getLogger
from typing import Any, Literal, NamedTuple, cast

import httpx
import numpy as np
import websockets

import bawthub.openai_realtime_api_events as ora
from bawthub import call_screen
from bawthub.barge_in import BargeIn
from bawthub.call_attachments import CallAttachments
from bawthub.call_hold import CONVERSATION_QUIET_S, CallHold
from bawthub.call_lines import ToldReply, line_scope, narrators_line, save_call_line
from bawthub.call_switch import CallSwitch
from bawthub.carried_attachments import (
    CarriedAttachments,
    Typed,
    settle_typed,
    without_typed,
)
from bawthub.constants import (
    FINAL_ONLY_STT_PROVIDERS,
    MIN_SILENCE_BEFORE_PAUSE_SEC,
    MIN_SPEECH_SEC,
    MIN_SPEECH_WORDS,
    PREPARE_AFTER_QUIET_SEC,
    PREPARE_BEFORE_PAUSE_SEC,
    PREPARE_PAUSE_SCORE,
    SAMPLE_RATE,
    SAMPLES_PER_FRAME,
    STT_SERVER,
)
from bawthub.exceptions import make_ora_error
from bawthub.heard_cut import HeardTracker, post_heard_cut
from bawthub.live_voice.front import LiveFront, bots_pronoun
from bawthub.live_voice.who_speaks import WhoSpeaks
from bawthub.llm.chatbot import Chatbot
from bawthub.llm.llm_utils import (
    INTERRUPTION_CHAR,
    LOST_REPLY_NOTICE,
    NOT_SENT_NOTICE,
    USER_SILENCE_MARKER,
    StatelessLLMStream,
    exception_has_cause,
    idle_marked,
    rechunk_to_words,
    refused_before_admission,
    stream_with_retry,
)
from bawthub.llm.spoken_answer import (
    answer_spoken,
    answer_stream,
    last_user_text,
    say,
)
from bawthub.quest_manager import Quest, QuestManager
from bawthub.reply import HandlerOutput, Reply
from bawthub.speaker_level_gate import (
    SpeakerLevelGate,
)
from bawthub.stream_types import (
    AsyncStreamHandler,
    audio_to_float32,
    wait_for_item,
)
from bawthub.stt.speech_to_text import (
    SpeechToText,
    STTMarkerMessage,
    STTPartialMessage,
)
from bawthub.stt_link import (
    STT_RECONNECT_TIMEOUT_SEC,
    STT_UNHEARD_SEC,
    SttLink,
)
from bawthub.timer import Stopwatch
from bawthub.tts import (
    BaseTTSProvider,
    TTSAudioChunk,
    get_registry,
)
from bawthub.tts.call_turns import (
    MAX_WAITING_REPLIES,
    note_chat_moved_on,
    release_from_call,
    turn_of,
)
from bawthub.tts.held_turns import cut_held, position_at
from bawthub.tts.idle_sleep import get_tts_power
from bawthub.tts.realtime_queue import CALL_LEAD_S, DEFAULT_LEAD_S
from bawthub.tts.segmented import WHOLE_LINE_IDLE_S, SegmentedTTS, segment_idle_s
from bawthub.tts.standin import reply_voice
from bawthub.tts.stream_line import open_stream
from bawthub.tts.utterance import (
    VoiceUnavailableError,
    select_voice_template,
)
from bawthub.tts.voice_level import VoiceLevel
from bawthub.turn_end import (
    has_punctuation,
    is_pause,
    may_still_write,
    silence_to_end,
)
from bawthub.utterance_review import UtteranceReview
from bawthub.voice_filter import VoiceFilter
from bawthub.voice_sessions import CarryOn, voice_sessions

# TTS_DEBUGGING_TEXT: str | None = "What's 'Hello world'?"
# TTS_DEBUGGING_TEXT: str | None = "What's the difference between a bagel and a donut?"
TTS_DEBUGGING_TEXT = None

USER_SILENCE_TIMEOUT = 30.0
FIRST_MESSAGE_TEMPERATURE = 0.7
FURTHER_MESSAGES_TEMPERATURE = 0.3
# TASK-3883: Start over also drops words timed just after the press: the STT's
# word times are approximate, and nobody taps and speaks in the same instant.
START_OVER_MARGIN_SEC = 0.2
# TASK-5040: quiet words no further apart than this are one thing being said.
QUIET_RUN_SEC = 2.0

# TASK-299 — expected transitions for the explicit conversation phase machine.
# Used for observability: an unexpected transition is logged (it points at a
# pipeline ordering bug) but still applied, so a mapping gap can never wedge the
# audio path. The real one-turn-in-flight guard remains `turn_in_flight`.
_ALLOWED_PHASE_TRANSITIONS: dict[str, set[str]] = {
    # captured = VAD/forced end-of-turn (STT flush); waiting_llm = a typed text
    # prompt that skips the STT flush and generates directly.
    "listening": {"captured", "waiting_llm"},
    # A captured turn can be aborted back to listening (e.g. interrupt) before
    # the LLM call starts.
    "captured": {"review", "waiting_llm", "listening"},
    # TASK-2785: the finished utterance waits on screen; the countdown or Send
    # now sends it, Cancel or more speech returns to listening. Words held for
    # the send keyword still go through the cleanup (captured) first.
    "review": {"captured", "waiting_llm", "listening"},
    # Most replies stream text first, but a TTS-only path could surface audio
    # before any text delta — allow the jump straight to speaking_tts.
    "waiting_llm": {"streaming_text", "speaking_tts", "listening"},
    "streaming_text": {"speaking_tts", "listening"},
    "speaking_tts": {"listening"},
}

logger = getLogger(__name__)

# TASK-3855: tell the caller about a wait for a speech stream only past this.
SPEECH_WAIT_NOTICE_S = 3.0
# TASK-4807: an answer this slow lets what was written before it be said first.
LEAD_IN_WAIT_S = 1.0
# A line goes into the chat this long after its last word should have played: a phone
# plays a little behind, and must not show words before they are heard.
HEARD_MARGIN_S = 1.0
# An answer another turn owes the caller is no longer waited for after this.
OWED_MAX_S = 120.0


async def _carry_on(reply: Reply, call: "BawtHubHandler", heard_words: int) -> None:
    """Have ``call`` say what a dropped connection cut off ``reply`` (TASK-4301).

    ``heard_words`` counts the words of it that reached the caller. A reply they
    talked over or stopped has no ``chat_ref`` any more: it stays cut.
    """
    heard, ref = reply.heard, reply.chat_ref
    reply.chat_ref = None
    offset = None if heard is None else heard.rest_after(heard_words)
    if heard is None or ref is None or offset is None:
        return
    message_id, position = ref
    logger.info(
        "Carrying on a reply cut off after %d words (bot=%s)", heard_words, call.bot_id
    )
    lead_at, answer_at = 0, reply.answer_at
    for text, led_from, lead_id in reply.leads:
        lead = text.rstrip()
        if offset < lead_at + len(lead):
            unsaid = lead[max(0, offset - lead_at) :]
            call.speak_delivered(unsaid, led_from, lead_id)
        lead_at += len(lead) + 2
    if reply.told is not None and reply.answering:
        # The rest of the short version, then what the bot writes from here on.
        unsaid = heard.raw[max(offset, answer_at) :]
        call.speak_delivered(unsaid, position, message_id)
        if not heard.all_written:
            release_from_call(message_id, position, heard.written_at)
            voice_sessions.reply_released(call.user_id or "")
        return
    release_from_call(
        message_id, position, heard_text=heard.raw[answer_at : max(offset, answer_at)]
    )
    voice_sessions.reply_released(call.user_id or "")


# Text that reached the call this close to the end of the audio was not in it.
UNSPOKEN_TAIL_SEC = 0.5
# Audio without word timings this long still counts as heard.
HEARD_WITHOUT_WORDS_SEC = 1.0


class QuietWord(NamedTuple):
    """A result in the caller's voice that the level gate turned away."""

    text: str
    start_time: float  # on the recognizer's clock
    first_sec: float  # when it began, on the input clock
    said_sec: float  # where its level was judged
    clear: bool  # not just a weak match of their voice


class BawtHubHandler(AsyncStreamHandler):
    def __init__(self, page_id: str = "") -> None:
        # The page running this call, as it names itself.
        self.page_id = page_id
        super().__init__(
            input_sample_rate=SAMPLE_RATE,
            # IMPORTANT! If set to a higher value, will lead to choppy audio. 🤷‍♂️
            output_frame_size=480,
            output_sample_rate=SAMPLE_RATE,
        )
        self.n_samples_received = 0  # Used for measuring time
        self.output_queue: asyncio.Queue[HandlerOutput] = asyncio.Queue()
        # TASK-3867: what is in the caller's message box, for their next words.
        self.attachments = CallAttachments()
        # TASK-4902: typed text in the caller's message, until a reply takes it.
        self._typed: list[Typed] = []

        self.quest_manager = QuestManager()

        # The last reason shown for a call without a voice, so it shows once.
        self._voice_warning: str | None = None
        self.tts_voice: str | None = None  # Stored separately because TTS is restarted
        self._heard_posts: set[asyncio.Task] = set()
        self.user_id: str | None = None  # User ID for memory/LLM context
        self.bot_id: str | None = None  # Optional bot override from client session
        # An agent keeps working when talked over, so its answer still comes.
        self.agent_bot = False
        # TASK-4732: who speaks on this bot's calls, and who the caller asked for;
        # None follows the bot.
        self.usual_speaker: ora.Speaker = "bot"
        self.speaker: ora.Speaker | None = None
        # TASK-4246: the live speech model answering now. It takes the place of
        # recognizer, turns and TTS.
        self.front: LiveFront | None = None
        self.who_speaks = WhoSpeaks(self)
        # TASK-3268: the question form this call last read aloud.
        self._spoken_question_id: str | None = None
        self.session_id: str | None = None  # Optional owned chat conversation
        self.tts_mode: bool = True  # Voice calls default to TTS mode
        self.include_summaries: bool = True
        # TASK-214: animations + avatar visibility now live on the session
        # and travel with every LLM turn. llm-bawt no longer owns the catalog.
        self.animations: list[dict[str, Any]] = []
        self.avatar_visible: bool = False

        self.chatbot = Chatbot()
        self.paused = False  # When True, suppress auto-prompt after pause detection
        # TASK-300 — when True, the next generate_response() call should
        # proceed even if self.paused is True.  Set by force_response(),
        # consumed (cleared) by generate_response().
        self.force_response_pending = False
        # TASK-2863: caller-chosen silence before a check-in; 0 turns it off.
        self.quiet_check_seconds = USER_SILENCE_TIMEOUT
        # TASK-4523: this bot's own reply speed, from the next reply on. None
        # follows the voice's speed.
        self.speech_rate: float | None = None

        # TASK-298 — turn gate. The lock serialises turn transitions between the
        # two concurrent coroutines (receive() and stt_loop) so a pause-commit
        # and an interrupt can't interleave. The reply enforces exactly one
        # response generating/speaking at a time: `_begin_reply` makes it and
        # every turn-end path (TTS tail, text-only finalize, interrupt, error)
        # marks it over.
        self.turn_transition_lock = asyncio.Lock()
        self.reply = Reply(self.output_queue, over=True)

        # TASK-299 — explicit, observable conversation phase. Emitted to the
        # client (bawthub.conversation_state) at each transition so the UI can
        # distinguish LLM-wait from TTS-wait. The one-turn-in-flight guard is
        # still enforced by `turn_in_flight`; this is the reportable view of it.
        self.phase: ora.ConversationPhase = "listening"

        # TASK-298 — per-turn tracking for robust endpointing.
        # Speech committed in the current user turn (min-speech guard).
        self.user_turn_word_count = 0
        # TASK-2744: ignore speech well below the caller's own level.
        self.speaker_gate = SpeakerLevelGate()
        # TASK-2957: drop words that don't sound like the caller's own voice.
        self.voice_filter = VoiceFilter()
        self.barge_in = BargeIn(self)
        self.stt_link = SttLink(self)
        self.review = UtteranceReview(self)
        # The caller isn't an admin, so to them a private bot doesn't exist.
        self.open_bots_only = False
        self.switch = CallSwitch(self)
        self.user_turn_started_sec = 0.0
        # TASK-3252: input-clock times of the words accepted into the current
        # user message; the final speech pass keeps only re-read words there.
        self.turn_word_secs: list[float] = []
        # The words as first heard: a review replaces the message's own text
        # with corrected wording, which no longer lines up with their times.
        self.turn_live_words: list[str] = []
        # TASK-4199: the start of this message, said before the connection
        # dropped; its audio is gone, so it is never read again.
        self.turn_carried_text = ""
        # TASK-4115: input-clock times of recent words a filter turned away.
        self.rejected_secs: collections.deque[float] = collections.deque(maxlen=200)
        # TASK-2612: last ASR word, so a mid-sentence pause waits longer. Only
        # for STT that punctuates (known per provider, or seen in this call):
        # Vosk never does, and its bare words would all look unfinished.
        self.user_turn_last_word = ""
        # TASK-3883: words spoken before this input-clock time were discarded by
        # Start over, however late the STT delivers them.
        self.start_over_sec = float("-inf")
        # Only the first replacement after an explicit discard can be previewed.
        self._quiet_retry: str | None = None
        # TASK-5040: the caller's words the level gate turned away just now.
        # They come back if it was wrong about them.
        self._quiet_words: list[QuietWord] = []
        # Reply playback runs in real time on the client, independent of mic
        # frames, so its estimate uses a monotonic clock (injectable in tests).
        self.playback_clock: Callable[[], float] = time.monotonic

        # TASK-3385: a call that hears no words says whether its mic audio was
        # silent (client capture) or audible (STT side).
        self.input_peak_rms = 0.0
        self.words_heard = 0
        # TASK-3473: replies the call didn't start (another bot's delivery),
        # spoken in order once the call is free, never over its own reply.
        # Each is (text, its place in the chat, its id): a finished bubble of a turn,
        # or all of it (call_turns.bubble_ref, TASK-4963).
        self._delivered: collections.deque[tuple[str, float, str]] = collections.deque()
        # TASK-4807: the same for what the caller didn't ask for; it waits until
        # the conversation has gone quiet.
        self._unasked: collections.deque[tuple[str, float, str]] = collections.deque()
        # When the caller last sent something: what was written before that is
        # no longer spoken (TASK-4930).
        self._sent_at = 0.0
        # Their words on the way to the bot, not accepted yet: when they went,
        # and the replies waiting then.
        self._going_out: tuple[float, list[tuple[str, float, str]]] | None = None
        # TASK-4751: ids of those whose text is Narrator's line, not the bot's words.
        # What waits for Narrator's line, and the task waiting for the newest one.
        self._being_told: list[tuple[str, float, str]] = []
        self._telling: asyncio.Task[None] | None = None
        # The delivered turn the caller stopped: nothing more of it is spoken.
        self._stopped_turn = ""
        self._retold: collections.deque[str] = collections.deque(maxlen=50)
        # When someone last spoke, and since when the caller's words are being
        # answered by a turn this call doesn't stream itself (playback_clock).
        self._last_talk = self.playback_clock()
        self._owed_at: float | None = None
        self.hold = CallHold(self)
        # TASK-4100: place in the chat of the newest reply the caller has heard.
        # Nothing older is spoken after it.
        self._heard_up_to = float("-inf")
        self.ended = False
        self._delivered_task: asyncio.Task | None = None
        # TASK-4301: says the rest of what a dropped connection cut off.
        self._cut_replies: list[tuple[CarryOn, int]] = []

    def tell_delivered(
        self,
        text: str,
        started_at: float,
        turn_id: str,
        *,
        before: str = "",
        unasked: bool = False,
    ) -> None:
        """:meth:`speak_delivered` for what a bot wrote. With Narrator on, the call
        says Narrator's line for it: the bot's own words only if that fails."""
        if self.chosen_speaker != "narrator" or self.ended or not text.strip():
            self.speak_delivered(
                text, started_at, turn_id, before=before, unasked=unasked
            )
            return
        told_at = time.time()
        waiting, before_this = (text, started_at, turn_id), self._telling
        self._being_told.append(waiting)

        async def tell() -> None:
            line = await narrators_line(
                line_scope(self.bot_id, self.user_id, self.session_id),
                text,
                bots_pronoun(self.tts_voice),
            )
            if before_this is not None:
                await asyncio.wait({before_this})  # bubbles stay in order
            if waiting not in self._being_told:
                return  # the call ended and left it to the chat
            self._being_told.remove(waiting)
            if self._sent_at > told_at:
                return
            if line:
                self._retold.append(turn_id)
            if line != "":  # empty: they were told it already
                item = (line or text, started_at, turn_id)
                if self._going_out is not None and self._going_out[0] > told_at:
                    self._going_out[1].append(item)
                self.speak_delivered(*item, before=before, unasked=unasked)

        self._telling = self._finish(tell())

    def speak_delivered(
        self,
        text: str,
        started_at: float,
        turn_id: str,
        *,
        before: str = "",
        unasked: bool = False,
    ) -> None:
        """Queue a finished bubble or reply to be spoken after what the call says now.

        ``started_at`` is its place in the chat (epoch seconds). ``before`` names
        the call's message whose answer it leads into: if that answer has no
        words yet, it is spoken before it. ``unasked``: nothing the caller said
        led to it, so it waits until the conversation has gone quiet.
        """
        if not text.strip() or (turn_id and turn_of(turn_id) == self._stopped_turn):
            return
        if self.ended:
            release_from_call(turn_id, started_at)
            return
        if self.front is not None:
            self.front.news(text, started_at, turn_id, unasked=unasked)
            return
        if unasked:
            self._unasked.append((text, started_at, turn_id))
            self._speak_when_free()
            return
        self._owed_at = None
        reply = self.reply
        if (
            before
            and self.turn_in_flight
            and not reply.answering
            and reply.chat_ref is not None
            and reply.chat_ref[0] == before
        ):
            reply.lead_in = (text, started_at, turn_id)
            return
        self._delivered.append((text, started_at, turn_id))
        self._speak_when_free()

    def _note_older(self, reply: Reply) -> None:
        """The caller's words just went out. A refused message drops nothing, so
        what waits now is only noted."""
        waiting = [*self._delivered, *self._unasked]
        if reply.lead_in is not None:
            waiting.append(reply.lead_in)
        self._going_out = (time.time(), waiting)

    def _drop_older(self, reply: Reply, message_id: str) -> None:
        """The caller's words were accepted: what was written before they went
        stays in the chat, unread. What came after is still spoken (TASK-4930)."""
        if self._going_out is None:
            return
        (self._sent_at, older), self._going_out = self._going_out, None
        for waiting in (self._delivered, self._unasked):
            newer = [item for item in waiting if item not in older]
            waiting.clear()
            waiting.extend(newer)
        if reply.lead_in in older:
            reply.lead_in = None
        at = position_at(self._sent_at)
        cut_held(self.user_id or "", self.bot_id or "", message_id, at)

    def stop_turn(self, turn_id: str) -> None:
        """The caller stopped this delivered turn: its other bubbles stay text too."""
        self._stopped_turn = turn_id
        for waiting in (self._delivered, self._unasked):
            others = [item for item in waiting if turn_of(item[2]) != turn_id]
            waiting.clear()
            waiting.extend(others)

    def _speak_when_free(self) -> None:
        if self._delivered_task is None or self._delivered_task.done():
            self._delivered_task = asyncio.get_running_loop().create_task(
                self._speak_delivered_loop()
            )

    async def _lead_in_now(self, reply: Reply) -> bool:
        """Whether ``reply``, still without words, can say ``lead_in`` meanwhile.

        Anything the caller is still owed counts as one: they talked over it, and
        the bot may work for minutes before it answers (TASK-4807).
        """
        if (
            reply.answering
            or reply.over
            or reply.scripted is not None
            # sending them drops what is waiting
            or reply.unsent_words
            or self._going_out is not None
            or not (reply.lead_in or self._delivered)
            or self.barge_in.hold_for_caller()
        ):
            return False
        if reply.lead_in is None:
            reply.lead_in = await self._next_delivered()
        return reply.lead_in is not None

    def _between_turns(self) -> bool:
        return (
            self.bot_id is not None  # the call's voice and bot are set
            and not self.switch.pending
            and not self.turn_in_flight
            and self.phase == "listening"
            and self.stt_link.end_of_flush_time is None
        )

    def _free_to_speak(self) -> bool:
        return (
            self._between_turns()
            and self.chatbot.conversation_state() != "user_speaking"
        )

    def _quiet_s(self) -> float:
        """How long nobody has said anything."""
        last = max(self._last_talk, self.reply.audio_end or self._last_talk)
        return self.playback_clock() - last

    def in_conversation(self) -> bool:
        """Whether the caller is talking, waiting for an answer or was just now.

        TASK-4807: nothing they didn't ask for is said meanwhile, and the bot
        starts no other bot's message.
        """
        if self.ended or self.bot_id is None:
            return False
        if self.front is not None:
            return self.front.in_conversation()
        owed = (
            self._owed_at is not None
            and self.playback_clock() - self._owed_at < OWED_MAX_S
        )
        speaking = self.chatbot.conversation_state() == "user_speaking"
        return (
            not self._between_turns()
            or (speaking and not self.paused)
            or bool(self._delivered)
            or owed
            or self._quiet_s() < CONVERSATION_QUIET_S
        )

    def _goes_on(self) -> bool:
        """Whether the next bubble of the news just told waits, with nobody having
        spoken since: it needs no new quiet (TASK-4963)."""
        reply = self.reply
        if (
            not reply.unasked
            or reply.chat_ref is None
            or reply.over_at is None
            or reply.over_at != self._last_talk
            or self._delivered
            or not self._unasked
            or not self._free_to_speak()
        ):
            return False
        following = min(self._unasked, key=lambda item: item[1])
        return turn_of(following[2]) == turn_of(reply.chat_ref[0])

    def nothing_left_to_say(self) -> bool:
        """Whether a live voice could take the call without cutting anything off."""
        return (
            self._between_turns()
            and not self._delivered
            and not self.stt_link.swapping
            and not self.stt_link.catching_up
        )

    async def _next_delivered(
        self, waiting: collections.deque[tuple[str, float, str]] | None = None
    ) -> tuple[str, float, str] | None:
        """Take the oldest waiting reply that is still in order, if any.

        One older than a reply the caller has heard stays in the chat as text
        (TASK-4100). What they didn't ask for was made to wait for their answer,
        so it is said after it whatever its place (TASK-4807).
        """
        waiting = self._delivered if waiting is None else waiting
        oldest = float("-inf") if waiting is self._unasked else self._heard_up_to
        in_order = sorted(
            (reply for reply in waiting if reply[1] >= oldest),
            key=lambda reply: reply[1],
        )
        turns = list(dict.fromkeys(turn_of(ref) or at for _, at, ref in in_order))
        newest = turns[-MAX_WAITING_REPLIES:]
        kept = [item for item in in_order if (turn_of(item[2]) or item[1]) in newest]
        left_out = len(
            {turn_of(item[2]) or item[1] for item in waiting if item not in kept}
        )
        chosen = kept.pop(0) if kept else None
        waiting.clear()
        waiting.extend(kept)
        if left_out:
            logger.info(
                "Leaving %d older waiting replies as text (bot=%s)",
                left_out,
                self.bot_id,
            )
            await self._voice_notice(
                "An older reply wasn't read aloud. It's in the chat."
                if left_out == 1
                else f"{left_out} older replies weren't read aloud. "
                "They're in the chat."
            )
        return chosen

    async def _speak_delivered_loop(self) -> None:
        while self._delivered or self._unasked:
            waiting = self._delivered
            if not waiting and (self._goes_on() or not self.in_conversation()):
                waiting = self._unasked
            if (
                waiting
                and self._free_to_speak()
                and not self.barge_in.hold_for_caller()
            ):
                chosen = await self._next_delivered(waiting)
                if chosen is None:
                    continue
                text, started_at, turn_id = chosen
                logger.info(
                    "Speaking a delivered reply in the call (bot=%s)", self.bot_id
                )
                self.force_response_pending = True
                if await self.generate_response(
                    scripted=text, retold=turn_id in self._retold
                ):
                    self.reply.chat_ref = (turn_id, started_at)
                    self.reply.unasked = waiting is self._unasked
                    note_chat_moved_on(self.user_id, self.bot_id, started_at)
                else:
                    # Another turn took the slot first; look at this one again
                    # after it.
                    waiting.appendleft((text, started_at, turn_id))
            await asyncio.sleep(0.2)

    def stop_sending(self) -> None:
        """This call is over, or goes on in another connection of its page (TASK-4199)."""
        self.ended = True

    def _release_unspoken(self) -> None:
        """Leave what this call hasn't spoken to chat voice.

        That includes the rest of a reply whose first words were heard, when the
        call ends in the quiet while the bot works on (TASK-4091).
        """
        self.ended = True
        reply = self.reply
        self._keep_told(reply)
        if reply.chat_ref is not None:
            nothing_heard, heard_until = self._heard_so_far(reply)
            working = reply.scripted is None and not reply.over
            if nothing_heard or (heard_until is not None and working):
                release_from_call(*reply.chat_ref, heard_until)
            elif working and reply.leads and not reply.answering:
                # Only what leads into the answer was being said.
                release_from_call(*reply.chat_ref, time.time())
            if nothing_heard:
                self._delivered.extend(reply.leads)
        if reply.lead_in is not None:
            self._delivered.append(reply.lead_in)
        self._release_waiting()

    def _release_waiting(self) -> None:
        for waiting in (self._delivered, self._unasked, self._being_told):
            for _text, started_at, turn_id in waiting:
                release_from_call(turn_id, started_at)
            waiting.clear()

    def _heard_so_far(self, reply: Reply) -> tuple[bool, float | None]:
        """Whether the caller heard none of ``reply`` and, if they heard some
        and it is quiet now, when it went quiet (epoch seconds): what the bot
        writes after that is unheard. (False, None) while it is speaking."""
        heard, end = reply.heard, reply.audio_end
        if end is None:
            return True, None
        unplayed = end - self.playback_clock()
        if (
            heard is not None
            and heard.heard_offset(unplayed) == 0
            and heard.played_s(unplayed) < HEARD_WITHOUT_WORDS_SEC
        ):
            return True, None
        if unplayed < 0:
            return False, time.time() + unplayed - UNSPOKEN_TAIL_SEC
        return False, None

    def _note_heard(self, reply: Reply) -> None:
        if reply.leads and not reply.answering:
            self._heard_up_to = max(self._heard_up_to, reply.leads[-1][1])
        elif reply.chat_ref is not None:
            self._heard_up_to = max(self._heard_up_to, reply.chat_ref[1])

    def _keep_unheard(self, reply: Reply) -> None:
        """Keep what the caller talked over before hearing it (TASK-4091).

        It is spoken once they are quiet, unless a newer reply is heard first.

        A reply cut off while it was speaking stays cut. So does a chat bot's
        own answer, even unheard: the caller's next words replace its question.
        """
        nothing_heard, heard_until = self._heard_so_far(reply)
        if not nothing_heard:
            self._note_heard(reply)
        if nothing_heard:
            for lead in reply.leads:
                self.speak_delivered(*lead)
        if reply.lead_in is not None:
            self.speak_delivered(*reply.lead_in)
        if reply.chat_ref is None or not self.tts_mode:
            return
        ref, position = reply.chat_ref
        if reply.scripted is not None:
            if nothing_heard:
                self.speak_delivered(
                    reply.scripted, position, ref, unasked=reply.unasked
                )
            return
        only_leads = bool(reply.leads) and not reply.answering
        if only_leads and heard_until is None and not nothing_heard:
            # They cut off only what leads into the answer, not the answer.
            heard_until = time.time()
        if self.agent_bot and (nothing_heard or heard_until is not None):
            # Quiet between what an agent says as it works: nothing was cut
            # off, and what it writes from here on is unheard.
            logger.info(
                "Talked over before it was heard; it waits (bot=%s)", self.bot_id
            )
            release_from_call(ref, position, heard_until)
            voice_sessions.reply_released(self.user_id or "")

    async def sync_front(self) -> None:
        """Let a live voice answer when this bot has one (TASK-4246)."""
        wanted = self.chosen_speaker == "openai" and self.tts_mode and bool(self.bot_id)
        front = self.front
        if front is not None and (
            not wanted or front.key != (self.bot_id, self.user_id, self.session_id)
        ):
            self.front = None
            front.close_later()
        # Without a recognizer the call opened without one (start_up); trying now says so.
        if (
            not wanted
            and not self.stt_link.started
            and (front is not None or not STT_SERVER)
        ):
            await self.stt_link.start_up()
        if wanted and self.front is None and not self.ended:
            self.front = LiveFront(self, asked=self.speaker == "openai")
            self.front.start()
            for waiting in sorted(self._unasked, key=lambda item: item[1]):
                self.front.news(*waiting, unasked=True)
            self._unasked.clear()
        await self.who_speaks.tell(changed=True)
        cut, self._cut_replies = self._cut_replies, []
        for carry_on, heard_words in cut:
            await carry_on(self, heard_words)

    async def cleanup(self):
        self.who_speaks.cancel()
        self.hold.close()
        if self.front is not None:
            self.front.close_later()
        self._release_unspoken()
        if self._delivered_task is not None:
            self._delivered_task.cancel()
        # The page's next connection may still ask what this reply was.
        while not self.reply.output_queue.empty():
            self.reply.output_queue.get_nowait()
        self.review.close()
        self.barge_in.close()
        self.switch.close()
        await self.stt_link.join_reconnect()
        heard_sec = self.n_samples_received / self.input_sample_rate
        if self.words_heard == 0 and heard_sec >= 5:
            logger.warning(
                "Call heard no words (bot=%s): %.0fs of mic audio, peak level %.4f",
                self.bot_id,
                heard_sec,
                self.input_peak_rms,
            )

    @property
    def chosen_speaker(self) -> ora.Speaker:
        return self.speaker or self.usual_speaker

    @property
    def turn_in_flight(self) -> bool:
        """Whether a reply is being generated or spoken."""
        return not self.reply.over

    @property
    def tts(self) -> BaseTTSProvider | None:
        try:
            quest = self.quest_manager.quests["tts"]
        except KeyError:
            return None
        return cast(Quest[BaseTTSProvider], quest).get_nowait()

    async def add_chat_message_delta(
        self,
        delta: str,
        role: Literal["user", "assistant"],
        generating_message_i: int | None = None,  # Avoid race conditions
    ):
        is_new_message = await self.chatbot.add_chat_message_delta(
            delta, role, generating_message_i=generating_message_i
        )

        return is_new_message

    async def set_phase(
        self, phase: "ora.ConversationPhase", *, user_message_id: str = ""
    ) -> None:
        """Transition the explicit conversation phase and emit it to the client.

        No-op if the phase is unchanged. Unexpected transitions are logged (a
        sign of a pipeline ordering bug) but still applied — the phase is an
        observability layer and must never block the audio path. See
        TASK-299 and `_ALLOWED_PHASE_TRANSITIONS`.
        """
        if phase == self.phase:
            return
        # A live voice (TASK-4246) talks whenever it likes.
        if self.front is None and phase not in _ALLOWED_PHASE_TRANSITIONS.get(
            self.phase, set()
        ):
            logger.warning(
                "Unexpected conversation phase transition: %s -> %s",
                self.phase,
                phase,
            )
        else:
            logger.debug("Conversation phase: %s -> %s", self.phase, phase)
        if phase != "listening":
            self._quiet_retry = None
        self.phase = phase
        await self.output_queue.put(
            ora.BawtHubConversationState(state=phase, user_message_id=user_message_id)
        )

    async def generate_response(
        self,
        scripted: str | None = None,
        *,
        pickup_for: str | None = None,
        retold: bool = False,
    ) -> bool:
        """Start a reply. ``pickup_for``: the move whose first line ``scripted`` is."""
        if self.switch.pending:
            if scripted is not None:
                return False
            # TASK-4241: these words are for whoever has the call then.
            await self.switch.settled()
        if self.front is not None:
            if pickup_for and scripted and self.switch.brought_by(pickup_for):
                self.front.pick_up(scripted)
            return False
        # TASK-300 — force_response sets force_response_pending so the
        # explicit "Send now" button works even when paused.
        forced = self.force_response_pending
        self.force_response_pending = False
        if self.paused and not (forced or pickup_for):
            logger.info("Paused — skipping auto-prompt")
            # TASK-2265 — don't leave the phase stuck at "captured" (which
            # would make force_response a permanent no-op).
            await self.set_phase("listening")
            return False
        self.review.learn_pending()
        # TASK-298 — turn gate. Serialise against interrupt_bot and reject a
        # second concurrent turn. Without this, trailing fragments / TTS echo
        # could spawn overlapping LLM responses (the "freak-out").
        async with self.turn_transition_lock:
            if self.ended:
                logger.info("Call ended — not starting a reply")
                return False
            if self.turn_in_flight:
                logger.info(
                    "Turn already in flight — ignoring duplicate response trigger"
                )
                return False
            if pickup_for:
                if not self.switch.brought_by(pickup_for):
                    return False  # The call has moved on; the line names another bot.
                if self.chatbot.conversation_state() != "waiting_for_user":
                    return False  # The caller spoke first; their words go out.
                self.switch.pickup_said = scripted
            reply = await self._begin_reply(scripted)
            reply.retold = retold
            quest = Quest.from_run_step(
                "llm", lambda: self._generate_response_task(reply)
            )
            await self.quest_manager.add(quest)
        return True

    async def _begin_reply(self, scripted: str | None = None) -> Reply:
        """Take the turn for a new reply. Call with the transition lock held."""
        self._last_talk = self.playback_clock()
        self._owed_at = None
        self.reply = reply = Reply(self.output_queue, scripted=scripted)
        if scripted is None:
            said = last_user_text(self.chatbot.chat_history).strip()
            reply.unsent_words = "" if said == USER_SILENCE_MARKER else said
            reply.typed, self._typed = self._typed, []
        # TASK-299 — LLM request about to start; first token still pending.
        await self.set_phase(
            "waiting_llm",
            user_message_id=reply.message_id if reply.unsent_words else "",
        )
        # Empty message to signal we've started responding.
        # Do it here in the lock to avoid race conditions
        await self.add_chat_message_delta("", "assistant")
        reply.message_i = len(self.chatbot.chat_history)
        return reply

    async def _voice_notice(
        self,
        text: str,
        *,
        refused: bool = False,
        unsent_text: str = "",
        failed: bool = False,
    ) -> None:
        await self.output_queue.put(
            ora.BawtHubVoiceNotice(
                text=text,
                refused=refused,
                unsent_text=unsent_text,
                failed=failed,
            )
        )

    async def _generate_response_task(self, reply: Reply):
        scripted = reply.scripted
        output_queue = reply.output_queue

        llm_stopwatch = Stopwatch()

        # `quest` may be None if no TTS provider is healthy (graceful degrade
        # to text-only). All subsequent code branches on (tts is not None)
        # rather than (quest is not None), since a quest can be present but
        # not yet resolved.
        quest = await self.start_up_tts(reply)

        async def on_notice(text: str) -> None:
            await self._voice_notice(text, failed=llm.failed)

        # TASK-4751: the bot writes its full reply and says a short version of it.
        own_narrator = (
            scripted is None and quest is not None and self.chosen_speaker == "narrator"
        )
        reply.keep_whole = own_narrator

        llm = StatelessLLMStream(
            temperature=FIRST_MESSAGE_TEMPERATURE
            if reply.message_i == 2
            else FURTHER_MESSAGES_TEMPERATURE,
            tts_mode=self.tts_mode,
            own_narrator=own_narrator,
            narrator_pronoun=bots_pronoun(self.tts_voice) if own_narrator else "they",
            include_summaries=self.include_summaries,
            # TASK-214: animations + avatar visibility now flow on each turn.
            animations=self.animations,
            avatar_visible=self.avatar_visible,
            user_id=self.user_id or "default",
            bot=self.bot_id or None,
            on_notice=on_notice,
            session_id=self.session_id,
            user_message_id=reply.message_id,
        )
        heard = HeardTracker(
            getattr(llm, "assistant_message_id", ""),
            getattr(llm, "bot", None),
            getattr(llm, "user_id", None),
        )
        reply.heard = heard
        if reply.retold:
            reply.told = ToldReply(
                tells="", scope=line_scope(llm.bot, llm.user_id, llm.session_id)
            )
            reply.keep_whole, heard.told_from = True, 0

        async def on_narration(on: bool) -> None:
            if on:
                reply.told = ToldReply(
                    tells=llm.user_message_id,
                    scope=line_scope(llm.bot, llm.user_id, llm.session_id),
                    written=llm.written,
                )
            elif reply.told is not None:
                heard.told_to = len(heard.raw)  # the reply's own words follow
            else:
                reply.keep_whole = False
                await self.who_speaks.cant_narrate()

        llm.on_narration = on_narration

        messages = self.chatbot.messages_for_llm()
        ticket = self.switch.ticket if scripted is None else None
        llm.call_handover_ticket = ticket
        llm.call_pickup_said = self.switch.pickup_said

        tts: BaseTTSProvider | None = None

        # TASK-298 — turn gate bookkeeping. The reply is normally
        # marked over by whichever path actually ends the turn: the _tts_loop tail
        # (once EOS is sent) or _end_turn. `turn_handed_off`
        # records that one of those will run, so the finally below only has to
        # release the gate on unexpected error paths (otherwise the gate would
        # stay stuck and no further turns could ever start).
        turn_handed_off = False

        response_words = []
        time_to_first_token = None
        # TASK-217: TTS audio underrun guard. Since llm-bawt now streams text
        # word-by-word (TASK-216 dropped the upstream buffering), Moshi TTS
        # could drain its audio queue faster than new words arrive, causing
        # a 1–2s gap after the opening words. Prebuffer a small lead so the
        # TTS engine always has text ahead of its playback head.
        # TASK-4671: Moshi also waits for a few words itself, so a lead of 20
        # starts 0.1-0.4 s sooner than 40 did, with no gaps at 6 words/s.
        TTS_PREBUFFER_CHARS = 20  # ~3-4 short words
        tts_prebuffer: list[str] = []
        tts_prebuffer_flushed = False
        tts_prebuffer_chars = 0

        # TASK-3666: when the reply's text pauses (an agent running tools),
        # end the TTS segment so the words already sent are spoken now; Moshi
        # otherwise holds the last few until more text arrives. The next text
        # opens a new segment and prebuffers again.
        speak_lock = asyncio.Lock()
        idle_task: asyncio.Task | None = None
        last_text = ""

        async def flush_prebuffer() -> None:
            nonlocal tts_prebuffer, tts_prebuffer_chars
            words, tts_prebuffer, tts_prebuffer_chars = tts_prebuffer, [], 0
            for word in words:
                await tts.send(word)  # type: ignore[union-attr]

        async def end_segment_when_idle() -> None:
            nonlocal tts_prebuffer_flushed, idle_task
            await asyncio.sleep(
                WHOLE_LINE_IDLE_S
                if getattr(llm, "narrating", False)
                else segment_idle_s(last_text)
            )
            # Past the wait, finish even if more text or the reply's end
            # arrives: they queue on speak_lock behind this segment's EOS.
            if idle_task is asyncio.current_task():
                idle_task = None
            end_segment = getattr(tts, "end_segment", None)
            if end_segment is None:
                return
            try:
                async with speak_lock:
                    await flush_prebuffer()
                    if await end_segment():
                        tts_prebuffer_flushed = False
            except Exception:  # noqa: BLE001 - the reply's own EOS still ends it
                logger.warning("Ending a reply speech segment failed", exc_info=True)

        def arm_idle() -> None:
            nonlocal idle_task
            if idle_task is not None:
                idle_task.cancel()
            idle_task = asyncio.create_task(end_segment_when_idle())

        def disarm_idle() -> None:
            nonlocal idle_task
            if idle_task is not None and idle_task is not asyncio.current_task():
                idle_task.cancel()
            idle_task = None

        # TASK-3268: an utterance that names an option of the bot's open
        # question answers it instead of going out as a new message.
        open_stream = lambda: llm.chat_completion(messages)  # noqa: E731
        # Whether this starts a new turn in the chat, not just speaks a line.
        new_turn = scripted is None
        if scripted is not None:
            # TASK-3473: a delivered reply, already written and saved; the
            # call only speaks it.
            open_stream = lambda: say(scripted)  # noqa: E731
        # TASK-3867: what is in the caller's box goes with their words. As with
        # a typed message, one that carries attachments never answers a form.
        said = last_user_text(messages)
        carried = CarriedAttachments(
            self.attachments, llm, said, lambda e: self.output_queue.put_nowait(e)
        )
        if scripted is None and said.strip() not in ("", USER_SILENCE_MARKER):
            await carried.take(reply.typed)
        if scripted is None and self.ended:
            # TASK-4199: the call went on in another connection, which has
            # these words and sends them itself.
            carried.settle(asyncio.CancelledError())
            reply.answer_ready.set()
            return

        # The page drops the caller's words when it hears of the reply, so it
        # hears only once a request has carried them. An upload (TASK-4209) or a
        # stuck connect (TASK-4239) can hold them for seconds, and until then an
        # interruption joins them, a hang-up puts them in the message box, and a
        # redial brings them to its own call.
        unsent = reply.unsent_words
        begun_id = ""
        self._going_out = None

        def words_go_out() -> None:
            nonlocal begun_id
            created = ora.ResponseCreated(
                response=ora.Response(
                    status="in_progress",
                    voice=self.tts_voice or "missing",
                )
            )
            begun_id = created.event_id
            reply.unsent_words = ""
            voice_sessions.reply_begun(
                self.page_id,
                created.event_id,
                words_sent=scripted is None,
                carry_on=functools.partial(_carry_on, reply),
            )
            output_queue.put_nowait(created)

        def words_sent() -> None:
            if reply.unsent_words:
                words_go_out()
                self._note_older(reply)

        def settle_in() -> None:
            carried.settle()
            self._settle_typed(reply.typed, "admitted")

        def accepted() -> None:
            settle_in()
            self._drop_older(reply, getattr(llm, "user_message_id", ""))

        if not reply.unsent_words:
            words_go_out()  # A delivered reply or a silence: nothing to lose.
        llm.on_sent = words_sent
        if scripted is None:
            llm.on_accepted = accepted
        # The form check is the first to carry them. While it is out, sending
        # them again could answer the form and post a message.
        spoken = (
            None
            if scripted is not None or carried
            else await answer_spoken(
                bot=self.bot_id or None,
                user_id=self.user_id or "default",
                text=said,
                question_id=self._spoken_question_id,
                on_sent=words_sent,
            )
        )
        if self.ended and reply.unsent_words:
            # The page redialled during the check's connect and has the words.
            carried.settle(asyncio.CancelledError())
            reply.answer_ready.set()
            return
        if spoken is None and unsent and not reply.unsent_words and not self.ended:
            # They answered no form, so they still have to go as a message.
            reply.unsent_words = unsent
            voice_sessions.reply_begun(self.page_id, begun_id, words_sent=False)
            output_queue.put_nowait(ora.BawtHubWordsWaiting(text=unsent))
        # TASK-4746: "show me that" is done here, and the bot works on. Until it is
        # settled the words are unsent, so talking on takes the choice back.
        shown: tuple[str, str] | None = None
        if (
            own_narrator
            and spoken is None
            and not carried
            and said.strip() not in ("", USER_SILENCE_MARKER)
        ):
            scope = line_scope(llm.bot, llm.user_id, llm.session_id)
            choice = await call_screen.decide(scope, said)
            if self.ended and reply.unsent_words:
                carried.settle(asyncio.CancelledError())
                reply.answer_ready.set()
                return
            if choice is not None:
                words_sent()
                # Once begun it is finished and kept, whatever the caller says next.
                shown = await asyncio.shield(
                    self._finish(call_screen.act(scope, said, choice))
                )
        if spoken is not None or shown is not None:
            self._drop_older(reply, getattr(llm, "user_message_id", ""))
        if spoken is not None:
            self._spoken_question_id = None
            open_stream, new_turn = answer_stream(spoken, llm, messages)
        elif shown is not None:
            line, reply.line_id = shown
            open_stream, new_turn = lambda: say(line), False

        def in_chat_now() -> None:
            # Where this reply stands among the chat's others (TASK-3792).
            now = time.time()
            note_chat_moved_on(self.user_id, self.bot_id, now)
            reply.chat_ref = (getattr(llm, "user_message_id", ""), now)

        if new_turn:
            in_chat_now()
            if said.strip() not in ("", USER_SILENCE_MARKER):
                self.switch.words_sent(getattr(llm, "user_message_id", ""))
        elif scripted is None:
            settle_in()  # The words were dealt with here; no message goes.

        def words_left_out(exc: BaseException | None = None) -> str:
            # TASK-4239: the caller's words, if they never got in. Not ones that
            # answered a form or were acted on here, nor a silence.
            if (
                scripted is not None
                or not new_turn
                or said.strip() == USER_SILENCE_MARKER
                or (
                    getattr(llm, "request_sent", True)
                    and not (exc and refused_before_admission(exc))
                )
            ):
                return ""
            return said

        def lead_in() -> str:
            assert reply.lead_in is not None
            if reply.lead_in[2] in self._retold and heard.told_from is None:
                heard.told_from = len(heard.raw)
            return reply.say_lead_in()

        async def with_lead_in(stream: AsyncIterator[str]) -> AsyncIterator[str]:
            async for text in idle_marked(stream, LEAD_IN_WAIT_S, again=True):
                if text is None:
                    # TASK-4807: still at work, with something of it unsaid.
                    if await self._lead_in_now(reply):
                        yield lead_in()
                    continue
                if not reply.answering:
                    reply.answering = True
                    if reply.lead_in is not None:
                        yield lead_in()
                    if heard.told_from is None:
                        heard.told_from = len(heard.raw)
                yield text

        raw_chunks = [0]
        placed = False
        try:
            async for delta in rechunk_to_words(
                heard.capture(
                    with_lead_in(
                        self.switch.until_handed_off(
                            reply,
                            stream_with_retry(
                                open_stream, raw_chunks, lambda: self.ended
                            ),
                        )
                    )
                )
            ):
                heard.add_word(delta)
                spoken = getattr(llm, "spoken_question_id", None)
                if spoken:
                    self._spoken_question_id = spoken
                response_words.append(delta)

                if time_to_first_token is None:
                    time_to_first_token = llm_stopwatch.time()
                    logger.info("First LLM word received")
                    # TASK-299 — first LLM token arrived; now streaming text and
                    # waiting on TTS first audio (distinct from the LLM wait).
                    await self.set_phase("streaming_text")

                if new_turn and reply.answering and not placed:
                    # A turn that ran while this one was queued is older than
                    # this reply too.
                    placed = True
                    in_chat_now()

                if quest is not None:
                    reply.answer_ready.set()
                    try:
                        tts = await quest.get()
                    except Exception:
                        raise

                if reply.over:
                    break  # We've been interrupted

                assert isinstance(delta, str)  # make Pyright happy
                if tts is not None:
                    async with speak_lock:
                        if not tts_prebuffer_flushed:
                            tts_prebuffer.append(delta)
                            tts_prebuffer_chars += len(delta)
                            if tts_prebuffer_chars >= TTS_PREBUFFER_CHARS:
                                await flush_prebuffer()
                                tts_prebuffer_flushed = True
                        else:
                            await tts.send(delta)
                    if delta.strip():
                        last_text = delta
                    arm_idle()
                else:
                    # No TTS this turn — the _tts_loop normally appends each
                    # word to chat history as the synthesizer confirms it.
                    # With no synthesizer, we mirror that here so the
                    # transcript still updates incrementally.
                    await self.add_chat_message_delta(
                        delta,
                        "assistant",
                        generating_message_i=reply.message_i,
                    )

            carried.settle()  # a stream that just ended refused nothing
            self._settle_typed(reply.typed, "unsure")  # nor did it accept
            await self.stt_link.prompt("".join(response_words))

            handed_off = reply.handed_off.is_set()
            if (
                new_turn
                and not reply.answering
                and not handed_off
                and getattr(llm, "settled", False)
                and not getattr(llm, "replaced", False)
                and not getattr(llm, "failed", False)
            ):
                # Their words joined another turn, whose reply comes later.
                self._owed_at = self.playback_clock()
            if (
                raw_chunks[0] == 0
                and not getattr(llm, "settled", False)
                and not handed_off
            ):
                # TASK-3865: a lost reply shows on screen; the call never
                # speaks words the bot didn't write.
                logger.warning("Empty LLM stream; the reply was lost.")
                await self._voice_notice(LOST_REPLY_NOTICE, failed=True)

            if tts is not None:
                disarm_idle()
                async with speak_lock:
                    # TASK-217: flush any leftover prebuffer for short replies
                    # that never reached the prebuffer threshold.
                    await flush_prebuffer()
                    logger.info("Sending TTS EOS.")
                    await tts.send_eos()
                turn_handed_off = True  # _tts_loop tail will release the gate
            elif quest is not None and handed_off:
                # Nothing to say, so the next bot needn't wait for a voice.
                await self.quest_manager.remove("tts")
                await self._end_turn(reply)
                turn_handed_off = True
            elif quest is not None:
                # TASK-2265 — zero-word reply (e.g. URL-only / empty
                # completion): tts was never resolved, so resolve it now and
                # send EOS so _tts_loop ends the turn and frees the slot.
                reply.answer_ready.set()
                tts = await quest.get()
                logger.info("Sending TTS EOS for empty reply.")
                await tts.send_eos()
                turn_handed_off = True
            else:
                # No quest will ever run, so no _tts_loop will fire — we
                # have to do its end-of-turn cleanup ourselves.
                await self._end_turn(reply)
                turn_handed_off = True
        except asyncio.CancelledError as exc:
            # Interrupted (interrupt_bot cancels this task). interrupt_bot
            # releases the gate itself, so don't fight it here.
            turn_handed_off = True
            carried.settle(exc)
            raise
        except Exception as exc:
            carried.settle(exc)
            typed = reply.typed[:]
            self._settle_typed(reply.typed, carried.outcome(exc))
            disconnected = exception_has_cause(exc, httpx.RemoteProtocolError)
            # TASK-2265 — HTTP status errors (5xx/429), timeouts and queued
            # delivery identity ValueErrors must end the turn, not propagate
            # out of the LLM quest and kill the whole session.
            llm_failed = not disconnected and (
                exception_has_cause(exc, httpx.HTTPError)
                or exception_has_cause(exc, ValueError)
            )
            if disconnected or llm_failed:
                if disconnected:
                    logger.warning(
                        "LLM stream disconnected before completion; finalizing "
                        "turn with partial response.",
                        exc_info=exc,
                    )
                    if not response_words:
                        await self._voice_notice(LOST_REPLY_NOTICE, failed=True)
                else:
                    logger.error("LLM request failed; finalizing turn.", exc_info=exc)
                    unsent = words_left_out(exc)
                    reply.unsent_words = ""  # the notice hands them to the page
                    await self._voice_notice(
                        NOT_SENT_NOTICE if unsent else LOST_REPLY_NOTICE,
                        refused=bool(unsent),
                        unsent_text=without_typed(unsent, typed),
                        failed=True,
                    )
                if tts is not None:
                    disarm_idle()
                    logger.info("Sending TTS EOS after LLM stream disconnect.")
                    await tts.send_eos()
                    turn_handed_off = True  # _tts_loop tail will release the gate
                elif quest is not None:
                    reply.answer_ready.set()
                    tts = await quest.get()
                    await tts.send_eos()
                    turn_handed_off = True
                else:
                    await self._end_turn(reply)
                    turn_handed_off = True
            else:
                raise
        finally:
            disarm_idle()
            if ticket is not None and getattr(llm, "request_sent", False):
                self.switch.ticket_used(ticket)
            reply.answer_ready.set()
            logger.info("End of LLM stream, after %d words.", len(response_words))
            # TASK-298 — safety net: if no end-of-turn path took ownership of the
            # gate (unexpected error before EOS / finalize), release it here so
            # the conversation isn't wedged for the rest of the session.
            if not turn_handed_off:
                reply.over = True

    @staticmethod
    async def _flush_audio(reply: Reply, queue: asyncio.Queue[Any]) -> None:
        """A frame of silence, so the end of the reply's audio leaves the encoder.

        TASK-4565: not for a reply without audio. Phones hold their mic for a
        moment at a call's first sound, while echo cancelling settles; silence
        from a bot that only handed the call over used that up, and the next
        bot heard itself and cut its own first line.
        """
        if reply.audio_end is not None:
            await queue.put(
                (SAMPLE_RATE, np.zeros(SAMPLES_PER_FRAME, dtype=np.float32))
            )

    async def _end_turn(self, reply: Reply) -> None:
        """Close a finished reply and hand the turn back to the caller.

        An interruption ends the turn itself, so a cancelled reply changes
        nothing here.
        """
        await self._flush_audio(reply, reply.output_queue)
        # TASK-4083: the last of the reply is on the caller's phone but not heard
        # yet. Until about then the bot is still speaking and can be cut off.
        if reply.audio_end is not None and not reply.cancelled:
            left = reply.audio_end - self.playback_clock() - DEFAULT_LEAD_S
            if left > 0:
                await asyncio.sleep(left)
        await reply.output_queue.put(ora.ResponseAudioDone())
        if reply.cancelled:
            return
        # Signal that the turn is over by adding an empty message.
        # TASK-298 — turn complete; release the gate so the next turn can start.
        # TASK-2265 — release it *before* the grace sleep: chat state is
        # already waiting_for_user, so a typed prompt in that window must not
        # be rejected as "turn already in flight".
        reply.over = True
        if reply.audio_end is not None:
            self._note_heard(reply)
        if reply.heard is not None:
            self._keep_told(reply, len(reply.heard.raw))
        self._last_talk = reply.over_at = self.playback_clock()
        if reply.lead_in is not None:
            # No answer followed it, so it is spoken on its own.
            lead, reply.lead_in = reply.lead_in, None
            self.speak_delivered(*lead)
        await self.add_chat_message_delta("", "user")
        await asyncio.sleep(1)
        if self.turn_in_flight:
            # A new turn (e.g. typed prompt) started during the grace sleep;
            # don't clobber its phase.
            return
        self.waiting_for_user_start_time = self.audio_received_sec()
        # TASK-299 — back to listening for the next user turn.
        await self.set_phase("listening")

    def audio_received_sec(self) -> float:
        """How much audio has been received in seconds. Used instead of time.time().

        This is so that we aren't tied to real-time streaming.
        """
        return self.n_samples_received / self.input_sample_rate

    async def receive(self, frame: tuple[int, np.ndarray]) -> None:
        # TASK-3474: None only for the moment a mid-call STT reconnect swaps
        # the connection; that frame still counts on the input clock.
        stt = self.stt_link.stt
        sr = frame[0]
        assert sr == self.input_sample_rate

        assert frame[1].shape[0] == 1  # Mono
        array = frame[1][0]

        self.n_samples_received += array.shape[0]
        float_audio = audio_to_float32(array)
        self.speaker_gate.add_frame(self.audio_received_sec(), float_audio)
        self.voice_filter.add_audio(self.audio_received_sec(), float_audio)
        if self.front is not None:
            self.front.hear(self.audio_received_sec(), float_audio)
            self.stt_link.replay_floor_sec = self.audio_received_sec()
            return
        self.review.read_ahead()

        amplitude = float(np.sqrt((float_audio**2).mean()))
        self.input_peak_rms = max(self.input_peak_rms, amplitude)
        if stt is None or self.stt_link.swapping:
            return

        if self.chatbot.conversation_state() == "bot_speaking":
            # Periodically update this not to trigger the "long silence" accidentally.
            self.waiting_for_user_start_time = self.audio_received_sec()

        if TTS_DEBUGGING_TEXT is not None:
            # Debugging mode: always send a fixed string when it's the user's turn.
            if self.chatbot.conversation_state() == "waiting_for_user":
                logger.info("Using TTS debugging text. Ignoring microphone.")
                self.chatbot.chat_history.append(
                    {"role": "user", "content": TTS_DEBUGGING_TEXT}
                )
                await self.generate_response()
            return

        if not await self.stt_link.send_frame(stt, array):
            return
        if self.stt_link.end_of_flush_time is None:
            self.stt_link.watch_deafness(stt, amplitude, array.shape[0])
            self.stt_link.watch_unheard(stt, amplitude, array.shape[0])
            self.stt_link.watch_stall(stt)
            await self.detect_long_silence()
            await self.review.hold_on_speech(stt)

            if self.determine_pause():
                logger.info("Pause detected (bot=%s)", self.bot_id)
                # TASK-299 — end-of-turn captured; flushing STT before the LLM.
                await self.set_phase("captured")

                await self.stt_link.flush(stt)
            else:
                if not self.stt_link.catching_up:
                    # Else its pause score is about sound from a while ago.
                    self.barge_in.watch(stt, amplitude, array.shape[0])
                self._prepare_near_pause(stt)
        else:
            # We do not try to detect interruption here, the STT would be processing
            # a chunk full of 0, so there is little chance the pause score would indicate an interruption.
            if stt.current_time > self.stt_link.end_of_flush_time:
                self.stt_link.end_of_flush_time = None
                elapsed = self.stt_link.flush_timer.time()
                rtf = self.stt_link.flush_sec / elapsed
                logger.info(
                    "Flushing finished, took %.1f ms, RTF: %.1f", elapsed * 1000, rtf
                )
                if (
                    self.stt_link.provider in FINAL_ONLY_STT_PROVIDERS
                    and self.force_response_pending
                    and self.chatbot.conversation_state() != "user_speaking"
                ):
                    # Finalizing an empty CPU utterance must not submit an
                    # empty turn or leave Send now stuck in captured.
                    self.force_response_pending = False
                    await self.set_phase("listening")
                else:
                    self.review.start_submit()

    def _turn_silence(self, stt: SpeechToText) -> tuple[float, float] | None:
        """Seconds since the last word, and how many of them end the turn.

        None while the caller has no turn that a pause could end.
        """
        # TASK-298 — turn gate: never end a turn while one is already
        # generating/speaking. Belt-and-suspenders alongside the state check.
        if self.turn_in_flight:
            return None
        # TASK-2265 — while paused, VAD must not end the turn (only the
        # explicit "Send now" / typed prompt may), otherwise every flush
        # re-fires and the phase sticks at "captured".
        if self.paused:
            return None
        # TASK-2785: the turn already ended and waits in review.
        if self.phase == "review":
            return None
        # TASK-3031: the turn already ended and is being cleaned up.
        if self.review.submitting:
            return None
        if self.chatbot.conversation_state() != "user_speaking":
            return None
        # TASK-4544: more of this turn is still being read.
        if self.stt_link.catching_up:
            return None

        # This is how much wall clock time has passed since we received the last ASR
        # message. Assumes the ASR connection is healthy, so that stt.sent_samples is up
        # to date.
        time_since_last_message = (
            stt.sent_samples / self.input_sample_rate
        ) - self.stt_link.last_message_time

        required_silence = silence_to_end(
            self.user_turn_last_word,
            word_count=self.user_turn_word_count,
            speech_sec=self.audio_received_sec() - self.user_turn_started_sec,
            punctuates=self.stt_link.punctuates,
        )
        if required_silence is None:
            return None
        if self.review.keyword_said():
            required_silence = MIN_SILENCE_BEFORE_PAUSE_SEC
        return time_since_last_message, required_silence

    def _prepare_near_pause(self, stt: SpeechToText) -> None:
        """TASK-4250: the turn looks about to end; get its text ready."""
        silence = self._turn_silence(stt)
        if silence is None:
            return
        ending = (
            silence[1] - silence[0] <= PREPARE_BEFORE_PAUSE_SEC
            # TASK-4502: Vosk sends a stretch's words all at once and its pause
            # after them. Before that, only the first words may have been heard,
            # and what is prepared from those is thrown away.
            and stt.pause_prediction.value > PREPARE_PAUSE_SCORE
        )
        if ending or (
            self.stt_link.punctuates
            and self.review.quiet_since(
                self.audio_received_sec() - PREPARE_AFTER_QUIET_SEC
            )
        ):
            self.review.prepare()

    def determine_pause(self) -> bool:
        stt = self.stt_link.stt
        silence = self._turn_silence(stt) if stt is not None else None
        if stt is None or silence is None:
            return False
        time_since_last_message, required_silence = silence
        if not is_pause(
            stt.pause_prediction.value, time_since_last_message, required_silence
        ):
            return False
        if self.review.caller_voice_in_last(MIN_SILENCE_BEFORE_PAUSE_SEC) and (
            may_still_write(time_since_last_message, required_silence)
            or self.stt_link.retry_silence()
        ):
            return False
        # TASK-4544: nor does it end on a stretch of the caller's speech that
        # gave no words, however quiet the last moment was.
        if (
            self.stt_link.unheard_sec(stt) >= STT_UNHEARD_SEC
            and self.review.caller_voice_in_last(
                time_since_last_message - MIN_SILENCE_BEFORE_PAUSE_SEC
            )
            and self.stt_link.retry_silence()
        ):
            return False
        # Enough to tell a caller who paused from words that were never heard.
        now = self.audio_received_sec()
        logger.info(
            "Pause detected (bot=%s): %.1fs since the last word (needs %.1fs), "
            "mic peak %.0f dB since then, caller's level %s dB",
            self.bot_id,
            time_since_last_message,
            required_silence,
            self.speaker_gate.peak_db(now - time_since_last_message, now),
            self.speaker_gate.reference_db,
        )
        return True

    async def emit(  # pyright: ignore[reportIncompatibleMethodOverride]
        self,
    ) -> HandlerOutput | None:
        return await wait_for_item(self.output_queue)

    def copy(self):
        return BawtHubHandler()

    async def __aenter__(self) -> None:
        await self.quest_manager.__aenter__()

    async def start_up(self):
        self.hold.start()
        if STT_SERVER:
            await self.stt_link.start_up()
        self.waiting_for_user_start_time = self.audio_received_sec()

    async def __aexit__(self, *exc: Any) -> None:
        # Marks the call ended before the connections close, however it ended:
        # a closing STT would otherwise look lost and be redialled.
        try:
            await self.cleanup()
        finally:
            await self.quest_manager.__aexit__(*exc)

    async def stt_loop(self, stt: SpeechToText):
        self.stt_link.loop_stage = "words"
        self.stt_link.forget_start_over_marker()
        try:
            async for data in stt:
                if isinstance(data, STTMarkerMessage):
                    self.stt_link.finish_start_over(data.id)
                    continue
                if isinstance(data, STTPartialMessage):
                    if self.stt_link.start_over_marker is not None or self._quiet_retry:
                        # Don't overwrite a manual preview with an untimed guess.
                        continue
                    # TASK-3527: display only; it never joins the turn.
                    await self.output_queue.put(
                        ora.BawtHubTranscriptionPartial(text=data.text)
                    )
                    await self.barge_in.partial_over_reply(data.text)
                    continue

                # TASK-2744: a word well below the caller's own level (a TV
                # across the room) never reaches the transcript, the turn or
                # barge-in.
                word_input_sec = self.stt_link.to_input_sec(data.start_time)
                text, first_sec = data.text, word_input_sec
                said_sec = word_input_sec
                match = None
                restored: list[QuietWord] = []
                if text:
                    text = self.stt_link.without_reread(text, word_input_sec)
                    if not text:
                        continue
                # TASK-2957: another person's voice is dropped first, so it
                # never teaches the level gate their loudness. Nor does the
                # bot's own echo (TASK-3782).
                if text:
                    text, first_sec, said_sec = await self.barge_in.callers_words(
                        text, word_input_sec
                    )
                    if not text:
                        self.rejected_secs.append(word_input_sec)
                        self.speaker_gate.heard_someone_else()
                        # The weaker matches before it may be that voice too.
                        self._quiet_words = [w for w in self._quiet_words if w.clear]
                        continue
                # Start over can land during speaker verification. A late word
                # must not teach the fresh level gate the old mic volume.
                if text and word_input_sec < self.start_over_sec:
                    logger.info("Ignoring a word spoken before Start over")
                    continue
                if text:
                    # A fresh timed result also ends the discarded guess if the
                    # recognizer lost its marker echo. Time alone cannot do that.
                    self.stt_link.forget_start_over_marker()
                    match = self.voice_filter.match
                    if match is not None and match.word_sec != said_sec:
                        match = None
                    if match is not None and self.speaker_gate.matched_caller(
                        said_sec, match.window, match.clear
                    ):
                        logger.info("Learning the caller's volume anew")
                        restored = self._take_quiet_words(first_sec)
                # TASK-4569: the bot's words may have come first in the result, so
                # the level is judged where the caller's were said.
                gate = self.speaker_gate
                accepted = not text or gate.accept_word(said_sec)
                # Once a prefix needs confirmation, a louder suffix must never
                # auto-send on its own ("don't" followed by "send it").
                if text and (not accepted or self._quiet_retry):
                    if not accepted:
                        self.rejected_secs.append(said_sec)
                        if gate.no_sound(said_sec):
                            logger.info("Ignoring a word heard in silence")
                            continue
                        logger.info(
                            "Ignoring quiet background word: level %.1f dB, "
                            "threshold %.1f dB (reference %.1f dB)",
                            gate.judged_level_db(said_sec),
                            gate.threshold_db(said_sec) or 0.0,
                            gate.reference_db or 0.0,
                        )
                        if match is not None and self._quiet_retry is None:
                            self._hold_quiet_word(
                                QuietWord(
                                    text,
                                    data.start_time,
                                    first_sec,
                                    said_sec,
                                    match.clear,
                                )
                            )
                    if (
                        self._quiet_retry is not None
                        and self.phase == "listening"
                        and not self.turn_in_flight
                        and self.front is None
                    ):
                        self._quiet_retry = f"{self._quiet_retry} {text}".strip()
                        await self.output_queue.put(
                            ora.BawtHubTranscriptionPartial(text=self._quiet_retry)
                        )
                    continue
                if text:
                    self._quiet_retry = None
                    self._quiet_words = []
                # Narrator may have taken over during verification. The last words
                # of a closing recognizer would go out with a later message.
                if self.front is not None:
                    continue

                # Each result keeps its own time, those put back included.
                heard = [(w.text, w.start_time, w.first_sec) for w in restored]
                heard.append((text, data.start_time, first_sec))
                for words, start_time, _ in heard:
                    await self.output_queue.put(
                        ora.ConversationItemInputAudioTranscriptionDelta(
                            delta=words, start_time=start_time
                        )
                    )

                # The STT sends an empty string as the first message, but we
                # don't want to add that because it can trigger a pause even
                # if the user hasn't started speaking yet.
                if text == "":
                    continue
                self.words_heard += 1
                self._last_talk = self.playback_clock()

                await self.barge_in.finish_cut()
                if self.chatbot.conversation_state() == "bot_speaking":
                    logger.info("STT-based interruption (bot=%s)", self.bot_id)
                    await self.interrupt_bot()

                if self.phase == "review":
                    # TASK-2785: the caller kept talking. The words join the
                    # utterance in review, which goes back to listening; the
                    # next pause reviews the whole thing again.
                    logger.info("Speech resumed during review")
                    self.review.stop_timer()
                    stt.pause_prediction.value = 0.0
                    await self.set_phase("listening")

                self.stt_link.last_message_time = data.start_time
                self.user_turn_last_word = text
                if any(has_punctuation(words) for words, _, _ in heard):
                    self.stt_link.punctuates = True
                is_new_message = await self.add_chat_message_delta(
                    " ".join(words for words, _, _ in heard), "user"
                )
                if is_new_message:
                    self.turn_carried_text = ""
                    self.turn_word_secs = []
                    self.turn_live_words = []
                # One time per word: an event can carry several ("AdGuard and"),
                # and the final pass needs a time for every word of the text.
                for i, (words, _, sec) in enumerate(heard):
                    self.stt_link.note_word(sec, first=is_new_message and i == 0)
                    live_words = words.split()
                    self.turn_word_secs.extend([sec] * len(live_words))
                    self.turn_live_words.extend(live_words)
                if is_new_message:
                    # Ensure we don't stop after the first word if the VAD didn't have
                    # time to react.
                    stt.pause_prediction.value = 0.0
                    # TASK-298 — start tracking this user turn for the
                    # minimum-speech endpointing guard.
                    self.user_turn_started_sec = self.audio_received_sec()
                    self.user_turn_word_count = 0
                self.user_turn_word_count += len(heard)
        except websockets.ConnectionClosed:
            logger.info("STT connection closed while receiving messages.")
        self.stt_link.lost(stt)

    async def _select_voice(
        self, *, warn: bool = True
    ) -> tuple[BaseTTSProvider, str | None] | None:
        """The engine and engine-native voice for this call, or None to stay
        text-only. A chosen voice that can't speak is never swapped for
        another one: the caller is told once why there is no voice."""
        registry = get_registry()
        voice = registry.realtime_voice_id(self.tts_voice)
        if voice is None:
            template = await registry.select_template(None)
            if template is None:
                logger.info("No healthy TTS provider; text-only response")
                return None
            return template, None
        try:
            selected = await select_voice_template(
                voice, registry=registry, strict=False
            )
        except VoiceUnavailableError as exc:
            if warn and self._voice_warning != exc.detail:
                self._voice_warning = exc.detail
                await self.output_queue.put(
                    make_ora_error(
                        "warning",
                        f"{exc.detail.rstrip('.')}. Replies are text-only for now.",
                    )
                )
            return None
        self._voice_warning = None
        return selected

    async def prepare_voice(self, *, warn: bool = True) -> bool:
        """A call just picked its voice: warn now if it can't speak, and wake a
        sleeping Moshi so it is up by the time the first reply is due. Gives
        whether there is a voice to speak with."""
        self._voice_warning = None
        if warn and self.front is not None:
            return True  # A live voice answers with its own.
        selected = await self._select_voice(warn=warn)
        if selected is not None and selected[0].provider_name == "moshi":
            get_tts_power().request_wake()
        return selected is not None

    async def start_up_tts(self, reply: Reply) -> Quest[BaseTTSProvider] | None:
        """Pick a TTS provider via the registry and stand up a Quest for it.

        Returns None if no provider is currently healthy — the caller falls
        back to a text-only turn. We resolve the template *before* creating
        the Quest so the no-TTS path doesn't introduce a quest that would
        immediately fail.
        """
        if not self.tts_mode:
            logger.info("tts_mode disabled — skipping TTS for this turn")
            return None

        selected = await self._select_voice()
        if selected is None:
            return None
        template, session_voice = selected

        # TASK-1678: chosen once per reply. While Moshi TTS sleeps, its
        # Pocket stand-in speaks this reply and Moshi wakes for the next one.
        if session_voice:
            template, session_voice = await reply_voice(template, session_voice)

        # One speed for the whole reply; providers without one ignore it.
        speech_rate = self.speech_rate

        async def _init() -> BaseTTSProvider:
            # A turn can work for minutes before it answers; it takes a place
            # on the speech server only once there is something to say.
            await reply.answer_ready.wait()
            # TASK-3666: later text in this reply opens its own session after
            # a pause (tool calls), so the words before it aren't held back.
            level = VoiceLevel(getattr(template, "provider_name", None), session_voice)
            return cast(
                BaseTTSProvider,
                SegmentedTTS(
                    await _connect(),
                    _connect,
                    level=level,
                    on_segment_end=_segment_spoken,
                ),
            )

        async def _segment_spoken() -> None:
            if reply.heard is not None:
                reply.heard.end_segment()

        async def _connect() -> BaseTTSProvider:
            # TASK-3855: a full speech server means waiting in line with the
            # chats' replies. Interrupting or hanging up cancels the wait.
            waiting: asyncio.Task[None] | None = None

            async def say_waiting() -> None:
                await asyncio.sleep(SPEECH_WAIT_NOTICE_S)
                await self.output_queue.put(
                    make_ora_error(
                        type="warning",
                        message="Other replies are being spoken. This one is "
                        "waiting its turn.",
                    )
                )

            def on_wait() -> None:
                nonlocal waiting
                if waiting is None:
                    waiting = asyncio.create_task(say_waiting())

            def new_session() -> BaseTTSProvider:
                return template.new_session(
                    voice=session_voice,
                    # Pace reply audio by wall clock, not mic samples: the
                    # phone pauses its mic for 2.5 s when the first reply
                    # starts (echo calibration), and a mic-sample clock froze
                    # the reply after its first word (TASK-2949).
                    get_time=lambda: self.playback_clock(),
                    lead_s=CALL_LEAD_S,
                    speech_rate=speech_rate,
                )

            # Retry other failures with backoff: the template said the engine
            # is healthy at the registry-cache TTL grain, but a websocket can
            # still race with a restart in between.
            sleep_time = 0.05
            sleep_growth = 1.5
            max_sleep = 1.0
            trials = 5
            last_exc: Exception | None = None
            try:
                for trial in range(trials):
                    try:
                        session, _ = await open_stream(
                            template, new_session, server_down_s=0, on_wait=on_wait
                        )
                        return session
                    except Exception as exc:
                        last_exc = exc
                        if trial == trials - 1:
                            raise
                        logger.warning(
                            "TTS connect failed (%r); retrying in %.3f sec",
                            exc,
                            sleep_time,
                        )
                        await asyncio.sleep(sleep_time)
                        sleep_time = min(max_sleep, sleep_time * sleep_growth)
            finally:
                if waiting is not None:
                    waiting.cancel()
            # Unreachable, but keep type-checkers happy.
            raise last_exc or AssertionError("TTS connect retries exhausted")

        async def _run(tts: BaseTTSProvider):
            await self._tts_loop(tts, reply)

        async def _close(tts: BaseTTSProvider):
            await tts.__aexit__(None, None, None)

        return await self.quest_manager.add(Quest("tts", _init, _run, _close))

    async def _tts_loop(self, tts: BaseTTSProvider, reply: Reply):
        # On interruption, we swap the output queue. This ensures that this
        # worker can never accidentally push to the new queue if it's
        # interrupted mid-frame.
        output_queue = reply.output_queue
        voice_key = f"{type(tts).__name__}:{getattr(tts, 'voice', self.tts_voice)}"
        audio_s = 0.0
        try:
            audio_started = False

            async for message in tts:
                if reply.over:
                    break

                if isinstance(message, TTSAudioChunk):
                    audio = np.array(message.pcm, dtype=np.float32)
                    # The handler's output stage runs at a fixed sample rate;
                    # providers that synthesize at other rates need to resample
                    # before yielding. Assert here so a mismatch surfaces
                    # loudly during integration of new providers.
                    assert self.output_sample_rate == SAMPLE_RATE
                    assert message.sample_rate == SAMPLE_RATE, (
                        f"TTS chunk sample_rate={message.sample_rate} does "
                        f"not match pipeline rate {SAMPLE_RATE}"
                    )

                    await output_queue.put((SAMPLE_RATE, audio))
                    self.voice_filter.add_reply_audio(voice_key, audio)

                    # Estimate when queued reply audio finishes playing. A
                    # chunk after that point (e.g. resuming after a tool
                    # call) starts a new segment with a fresh echo grace.
                    # Wall clock, not the mic-sample clock: the client stops
                    # sending mic audio while it plays (mobile echo guard).
                    now = self.playback_clock()
                    end = reply.audio_end
                    if end is None or now > end:
                        reply.audio_start = now
                        reply.audio_input_sec = self.audio_received_sec()
                        end = now
                    reply.audio_end = end + audio.shape[-1] / SAMPLE_RATE
                    audio_s += audio.shape[-1] / SAMPLE_RATE
                    if reply.heard is not None:
                        reply.heard.add_audio(audio.shape[-1] / SAMPLE_RATE)

                    if not audio_started:
                        audio_started = True
                        # TASK-299 — TTS first audio is now on the wire.
                        await self.set_phase("speaking_tts")
                else:
                    told = None
                    if reply.heard is not None:
                        if reply.heard.next_word_is_told():
                            told = reply.told
                        reply.heard.add_timing(message.text, message.stop_s)
                    line = None
                    # When this word plays, from its place in the reply audio.
                    ahead = message.stop_s - audio_s
                    now = self.playback_clock()
                    end = reply.audio_end
                    if end is None or (ahead > 0 and now > end):
                        end = now
                    self.barge_in.echo.add(message.text, end + ahead)
                    if told is not None and reply.heard is not None:
                        starts_in = end + message.start_s - audio_s - now
                        line = told.add_word(
                            message.text, reply.heard, time.time() + max(0, starts_in)
                        )
                        if line.whole:
                            # In the chat as soon as it is heard, not when all of it was.
                            asyncio.get_running_loop().call_later(
                                max(0, end + ahead - now) + HEARD_MARGIN_S,
                                functools.partial(self._keep_told, reply, last=False),
                            )
                    await output_queue.put(
                        ora.ResponseTextDelta(
                            delta=message.text,
                            at=message.start_s - audio_s,
                            end=message.stop_s - audio_s,
                            line_id=line.id if line else reply.line_id,
                            tells=told.tells if told else "",
                            began=line.began if line else None,
                        )
                    )
                    await self.add_chat_message_delta(
                        message.text,
                        "assistant",
                        generating_message_i=reply.message_i,
                    )

        except websockets.ConnectionClosedError as e:
            logger.error(f"TTS connection closed with an error: {e}")

        await self._end_turn(reply)

    async def interrupt_bot(self, *, keep_unheard: bool = True):
        """Cut off the reply in flight.

        ``keep_unheard`` False drops it even if the caller heard none of it,
        along with words of theirs that hadn't gone out yet.
        """
        # TASK-298 — hold the turn-transition lock so an interrupt can't
        # interleave with a turn being started by generate_response (the two
        # run in different coroutines: receive() / stt_loop). Cancelling the
        # llm/tts quests below pre-empts the _tts_loop tail, so this path is
        # responsible for releasing the gate itself.
        async with self.turn_transition_lock:
            if self.chatbot.conversation_state() != "bot_speaking":
                # Another interruption ended this reply while we waited for
                # the lock (Stop pressed as a word cut it off).
                return

            await self.add_chat_message_delta(INTERRUPTION_CHAR, "assistant")
            reply = self.reply
            self._keep_told(reply)
            if not reply.handed_off.is_set():
                if keep_unheard:
                    self._keep_unheard(reply)
                self._cut_to_heard(reply)
            reply.chat_ref = None
            self.barge_in.reply_cut()

            # Our own websocket transport drains output_queue directly; there is
            # no FastRTC-side emit queue to clear any more.
            dropped, self.output_queue = self.output_queue, asyncio.Queue()
            reply.cancelled = True
            while not dropped.empty():
                # The page must still hear which attachments went (TASK-3867),
                # that words went out or come back, and the word that interrupts
                # (TASK-4209).
                item = dropped.get_nowait()
                if isinstance(
                    item,
                    ora.BawtHubAttachmentsSent
                    | ora.BawtHubPromptSettled
                    | ora.ResponseCreated
                    | ora.BawtHubCallSwitchPrepare
                    | ora.BawtHubCallSwitched
                    | ora.BawtHubCallSwitchRefused
                    | ora.BawtHubWordsWaiting
                    | ora.BawtHubVoiceNotice
                    | ora.ConversationItemInputAudioTranscriptionDelta,
                ):
                    self.output_queue.put_nowait(item)

            await self._flush_audio(reply, self.output_queue)

            await self.output_queue.put(ora.BawtHubInterruptedByVAD())

            await self.quest_manager.remove("tts")
            await self.quest_manager.remove("llm")
            # Turn was cancelled mid-flight; release the gate so the follow-up
            # user turn can generate.
            reply.over = True
            # It is the caller's turn, so a second interruption finds nothing.
            await self.add_chat_message_delta("", "user")
            if reply.unsent_words and keep_unheard:
                # TASK-4209: they never went out; what comes next joins them.
                self._typed, reply.typed = reply.typed + self._typed, []
                await self._take_back(reply.unsent_words)
            elif reply.unsent_words:
                self._settle_typed(reply.typed, "refused")
                await self.output_queue.put(ora.BawtHubUtteranceDiscarded())
            else:
                self._settle_typed(reply.typed, "unsure")
            # TASK-299 — bot turn cancelled; we're listening to the user again.
            await self.set_phase("listening")

    async def detect_long_silence(self):
        """Handle situations where the user doesn't answer for a while."""
        if self.paused or self.quiet_check_seconds <= 0 or self.stt_link.catching_up:
            # Reset timer so unpausing doesn't immediately trigger long silence.
            self.waiting_for_user_start_time = self.audio_received_sec()
            return
        if (
            self.chatbot.conversation_state() == "waiting_for_user"
            and (self.audio_received_sec() - self.waiting_for_user_start_time)
            > self.quiet_check_seconds
        ):
            # This changes the conversation state to "user_speaking"; with the
            # committed-speech counters set below, pause detection then fires.
            # The system prompt has a rule that tells it how to handle the "..."
            # messages.
            logger.info("Long silence detected.")
            await self.add_chat_message_delta(USER_SILENCE_MARKER, "user")
            # TASK-2265 — the marker must satisfy determine_pause's committed
            # speech minimum (MIN_SPEECH_WORDS/SEC), otherwise no reply fires
            # and the user's next words get appended to "...".
            self.user_turn_word_count = max(self.user_turn_word_count, MIN_SPEECH_WORDS)
            self.user_turn_last_word = "."  # The marker is complete, not mid-thought.
            # The "turn" spans the whole silence, so MIN_SPEECH_SEC holds too.
            self.user_turn_started_sec = self.waiting_for_user_start_time

    async def update_session(self, session: ora.SessionConfig):
        if self.bot_id is None and session.resumed is None:
            voice_sessions.forget_replies(self.page_id)
        voice_set = "voice" in session.model_fields_set
        # A partial update leaves the selected voice alone. A null value
        # deliberately returns the call to its provider's default voice.
        next_voice = (session.voice or None) if voice_set else self.tts_voice
        voice_changed = next_voice != self.tts_voice
        speech_disabled = session.tts_mode is False and self.tts_mode
        scope_changed = bool(
            (session.bot_id and session.bot_id != self.bot_id)
            or (session.user_id and session.user_id != self.user_id)
        )
        # Omission preserves the binding for voice/paused updates; explicit
        # null clears it. Never carry an old conversation into another scope.
        next_session_id = (
            session.session_id
            if "session_id" in session.model_fields_set
            else (None if scope_changed else self.session_id)
        )
        route_changed = scope_changed or next_session_id != self.session_id
        if (
            voice_changed or speech_disabled or route_changed
        ) and self.chatbot.conversation_state() == "bot_speaking":
            # Use the existing barge-in path: stop synthesis AND clear browser
            # playback before accepting a different voice or conversation.
            # A new voice says what wasn't heard; another conversation doesn't.
            await self.interrupt_bot(
                keep_unheard=not (speech_disabled or route_changed)
            )
        if scope_changed and session.resumed is None:
            self.switch.cancel()
        starting = self.bot_id is None
        if route_changed:
            self._release_waiting()
            if not starting:
                await self.who_speaks.chat_changed()
                if session.bot_id and session.bot_id != self.bot_id:
                    self.speaker = None  # the next bot's own setting holds

        self.session_id = next_session_id
        if session.user_id:
            self.user_id = session.user_id
            logger.info(f"User ID set to: {self.user_id}")
            self.voice_filter.set_user(session.user_id)

        if session.voice_filter is not None:
            if self.voice_filter.enabled and not session.voice_filter:
                # Turning it off forgets the voiceprint, so a profile learned
                # from the wrong voice can always be reset.
                self.voice_filter.forget()
            self.voice_filter.enabled = session.voice_filter
            logger.info("Voice filter: %s", "on" if session.voice_filter else "off")

        if session.bot_id:
            self.bot_id = session.bot_id
            logger.info(f"Bot ID set to: {self.bot_id}")

        if session.paused is not None:
            self.paused = session.paused
            logger.info(f"Paused set to: {self.paused}")

        if session.quiet_check_seconds is not None:
            self.quiet_check_seconds = session.quiet_check_seconds
            logger.info("Quiet check-in: %.0fs", self.quiet_check_seconds)
        if session.review_seconds is not None:
            self.review.seconds = session.review_seconds
            logger.info("Review before send: %.1fs", self.review.seconds)

        if session.send_keyword is not None:
            await self.review.set_keyword(session.send_keyword)

        if "bot_speed" in session.model_fields_set:
            self.speech_rate = session.bot_speed
            logger.info("Speech rate: %s", self.speech_rate or "the voice's own")

        self.tts_voice = next_voice
        if voice_changed and self.front is not None and not route_changed:
            await self.front.bot_voice_changed()

        if session.tts_mode is not None:
            self.tts_mode = session.tts_mode
            logger.info(f"TTS mode set to: {self.tts_mode}")

        if session.include_summaries is not None:
            self.include_summaries = session.include_summaries
            logger.info(f"Include summaries set to: {self.include_summaries}")

        # TASK-214: avatar animation catalog + visibility signal.
        # `animations` arrives as Pydantic AnimationDescriptor objects;
        # serialise to plain dicts so we can hand them straight to the LLM
        # request body without re-typing.
        if session.animations is not None:
            self.animations = [
                {"name": a.name, "description": a.description}
                for a in session.animations
            ]
            logger.info(f"Animation catalog updated: {len(self.animations)} entries")

        if session.avatar_visible is not None:
            self.avatar_visible = session.avatar_visible
            logger.info(f"Avatar visible set to: {self.avatar_visible}")

        if session.speaker is not None:
            if starting:
                self.speaker = session.speaker  # sync_front starts it
            else:
                await self.who_speaks.ask(session.speaker)

        if session.resumed is not None:
            await self._resume(session.resumed)

    async def change_bot(
        self,
        bot_id: str,
        *,
        agent_bot: bool,
        speaker: ora.Speaker,
        voice: str | None,
        speech_rate: float | None,
        session_id: str | None,
    ) -> None:
        """TASK-4241: the call goes on with another bot. Between replies only,
        with the transition lock held."""
        self._release_waiting()
        self._heard_up_to = float("-inf")
        self._spoken_question_id = None
        self.bot_id = bot_id
        self.agent_bot = agent_bot
        self.usual_speaker = speaker
        self.speaker = None
        await self.who_speaks.chat_changed()
        self.tts_voice = voice
        self.speech_rate = speech_rate
        self.session_id = session_id
        if self.phase in ("waiting_llm", "streaming_text", "speaking_tts"):
            await self.set_phase("listening")
        await self.sync_front()

    async def _resume(self, resumed: ora.ResumedCall) -> None:
        """TASK-4199: take back the words a dropped connection left unsent."""
        voice_sessions.move_page_call(
            resumed.from_page, self.page_id, self.user_id or ""
        )
        text = resumed.unsent_text.strip()
        logger.info("Call resumed after a dropped connection (%d chars)", len(text))
        # They may have gone out in the moment the connection died.
        sent = bool(text) and voice_sessions.sent_unseen(
            self.page_id, resumed.last_response
        )
        await self.output_queue.put(
            ora.BawtHubCallResumed(
                last_response=voice_sessions.newest_reply(self.page_id),
                words_sent=sent,
            )
        )
        if resumed.heard_words is not None and (sent or not text):
            # Said once this call knows who speaks in it (sync_front).
            self._cut_replies = voice_sessions.cut_replies(
                self.page_id, resumed.last_response, resumed.heard_words
            )
        if sent:
            logger.info("Those words had already been sent")
            return
        if not text or self.chatbot.conversation_state() != "waiting_for_user":
            return
        await self._take_back(text)

    async def _take_back(self, text: str) -> None:
        """The caller's turn starts with words that never went out.

        They stand as if just said: a pause reviews and sends them, the next
        words join them, and pause or the send keyword holds them.
        """
        await self.add_chat_message_delta(text, "user")
        self.turn_carried_text = text
        self.turn_word_secs = []
        self.turn_live_words = []
        words = text.split()
        self.user_turn_word_count = max(len(words), MIN_SPEECH_WORDS)
        self.user_turn_last_word = words[-1]
        self.user_turn_started_sec = self.audio_received_sec() - MIN_SPEECH_SEC
        if self.stt_link.stt is not None:
            # As for a first word: the caller may be mid-sentence.
            self.stt_link.stt.pause_prediction.value = 0.0

    def _settle_typed(self, typed: list[Typed], outcome: ora.PromptOutcome) -> None:
        settle_typed(typed, self.output_queue.put_nowait, outcome)

    async def receive_text_prompt(
        self, text: str, attachments: bool | list[str] = True, prompt_id: str = ""
    ):
        prompt = text.strip()
        if not prompt:
            return
        if self.switch.defer(
            lambda: self.receive_text_prompt(text, attachments, prompt_id)
        ):
            return

        typed = Typed(prompt, attachments, prompt_id)
        if self.front is not None:
            await self.front.typed(typed)
            return

        if self.chatbot.conversation_state() == "bot_speaking":
            await self.interrupt_bot()

        await self.add_chat_message_delta(prompt, "user")
        # TASK-2265 — a typed prompt is an explicit request; honour it even
        # when auto-prompting is paused.
        self.force_response_pending = True
        self._typed.append(typed)
        await self.generate_response()

    async def force_response(self) -> None:
        """User-driven end-of-turn — short-circuit VAD and generate now.

        Mirrors the exact path that ``determine_pause()`` triggers when it
        detects a natural pause: flush the STT input with silence frames,
        and let the regular ``receive`` loop call ``generate_response()``
        once the flush completes.

        TASK-300 — gates on the handler's conversation *phase* (the
        TASK-299 state machine), not the chatbot's derived
        ``conversation_state()``.  This means the button works from the
        ``listening`` phase even when ``paused`` is True (the flag
        ``force_response_pending`` lets ``generate_response`` proceed).
        A second tap while already flushing or while a turn is in flight
        is a no-op — no double-fire.
        """
        if self.switch.defer(self.force_response):
            return
        if self.review.submitting:
            # TASK-3031: cleanup is running; it sends at once when it returns.
            logger.info("force_response: sending once cleanup returns")
            self.force_response_pending = True
            return
        if self.review.holding:
            # TASK-4094: nothing has read or cleaned these words yet.
            logger.info("force_response: sending the words held for the keyword")
            self.force_response_pending = True
            await self.set_phase("captured")
            self.review.start_submit()
            return
        if self.phase == "review":
            # TASK-2785: Send now skips the rest of the review countdown.
            logger.info("force_response: sending the utterance in review")
            self.review.stop_timer()
            self.force_response_pending = True
            await self.generate_response()
            return
        # --- in-flight / double-tap gate ---
        if self.phase != "listening":
            logger.info("force_response ignored (phase=%s)", self.phase)
            return
        swap = self.stt_link.reconnect_task
        if self.stt_link.swapping and swap is not None:
            # TASK-3474: flush the fresh connection, never the closing one.
            await asyncio.wait({swap}, timeout=STT_RECONNECT_TIMEOUT_SEC)
        if self.stt_link.stt is None:
            logger.info("force_response ignored: STT not initialized")
            return
        if self.stt_link.end_of_flush_time is not None:
            # Already flushing — VAD or a previous force_response beat us.
            logger.debug("force_response: already flushing, no-op")
            return
        if self.turn_in_flight:
            logger.debug("force_response: turn already in flight, no-op")
            return
        if self._quiet_retry and self.front is None:
            preview, self._quiet_retry = self._quiet_retry, None
            await self.receive_text_prompt(preview, attachments=False)
            return
        # CPU words may all still be unfinalized. Flush first, then check for
        # actual speech before generating; preserve Moshi's existing gate.
        if (
            self.chatbot.conversation_state() != "user_speaking"
            and self.stt_link.provider not in FINAL_ONLY_STT_PROVIDERS
        ):
            logger.info(
                "force_response: no user speech accumulated (state=%s)",
                self.chatbot.conversation_state(),
            )
            return

        logger.info("force_response: flushing STT and triggering response")
        # TASK-300 — let generate_response bypass the `paused` check.
        self.force_response_pending = True
        # TASK-299 — user-forced end-of-turn captured; flushing before the LLM.
        await self.set_phase("captured")

        await self.stt_link.flush(self.stt_link.stt, mid_speech=True)

    def _hold_quiet_word(self, word: QuietWord) -> None:
        held = self._quiet_words
        if held and word.first_sec - held[-1].said_sec > QUIET_RUN_SEC:
            held.clear()
        held.append(word)

    def _take_quiet_words(self, before_sec: float) -> list[QuietWord]:
        """The words held just before ``before_sec``, no longer turned away."""
        held, self._quiet_words = self._quiet_words, []
        if not held or before_sec - held[-1].said_sec > QUIET_RUN_SEC:
            return []
        for word in held:
            if word.said_sec in self.rejected_secs:
                self.rejected_secs.remove(word.said_sec)
        return held

    def begin_retry(self) -> None:
        self.speaker_gate.start_over()
        self._quiet_words = []
        self._quiet_retry = ""

    async def start_over(self) -> None:
        """TASK-3883: drop everything heard so far and keep listening.

        Works while the caller speaks and while their words settle. The STT
        trails the audio, so words already spoken can still arrive; they are
        dropped by when they were said (see ``stt_loop``).
        """
        if self.turn_in_flight or self.phase not in ("listening", "captured", "review"):
            logger.info("start_over ignored (phase=%s)", self.phase)
            return
        logger.info("Caller started over (phase=%s)", self.phase)
        self.start_over_sec = self.audio_received_sec() + START_OVER_MARGIN_SEC
        self.begin_retry()

        self.review.stop_timer()
        # No turn is in flight, so this is only the cleanup before review.
        self.review.cancel_submit()
        self.stt_link.end_of_flush_time = None
        self.force_response_pending = False
        await self.stt_link.end_live_guess()
        await self.discard_user_turn()

    async def discard_user_turn(self) -> None:
        self.review.pending_learn = None
        self._settle_typed(self._typed, "refused")
        last = self.chatbot.chat_history[-1] if self.chatbot.chat_history else None
        if last is not None and last["role"] == "user":
            # An empty user message reads as "waiting for the caller", and the
            # next word starts a fresh utterance in it.
            last["content"] = ""
        self.user_turn_word_count = 0
        self.user_turn_last_word = ""
        self.turn_word_secs = []
        self.turn_live_words = []
        self.turn_carried_text = ""
        # The caller just acted: the long-silence nudge counts from now, not
        # from the end of the last reply.
        self.waiting_for_user_start_time = self.audio_received_sec()
        await self.output_queue.put(ora.BawtHubUtteranceDiscarded())
        await self.set_phase("listening")

    def _cut_to_heard(self, reply: Reply) -> None:
        """Store only what the caller heard of the interrupted reply (TASK-2992)."""
        heard, reply.heard = reply.heard, None
        if heard is None or not heard.message_id or reply.keep_whole:
            return
        offset = heard.heard_offset(self._unplayed_sec(reply)) - reply.answer_at
        self._post_heard(post_heard_cut(heard, max(0, offset)))

    def _unplayed_sec(self, reply: Reply) -> float:
        end = reply.audio_end
        return 0.0 if end is None else end - self.playback_clock()

    def _post_heard(self, posting: Coroutine[Any, Any, Any]) -> None:
        self._finish(posting)

    def _finish(self, posting: Coroutine[Any, Any, Any]) -> asyncio.Task[Any]:
        """Run a request to its end, whatever becomes of the reply it is for."""
        task = asyncio.create_task(posting)
        self._heard_posts.add(task)
        task.add_done_callback(self._heard_posts.discard)
        return task

    def _keep_told(
        self, reply: Reply, offset: int | None = None, *, last: bool = True
    ) -> None:
        """Save the short version said of ``reply`` in the chat, as far as it was heard."""
        told, heard = reply.told, reply.heard
        if told is None or heard is None:
            return
        if offset is None:
            offset = heard.heard_offset(self._unplayed_sec(reply))
        for line in told.unsaved(heard, offset, last=last):
            self._post_heard(save_call_line(line))

    async def stop_talking(self) -> None:
        """The caller pressed Stop talking: cut off the reply in flight."""
        if self.front is not None:
            await self.front.stop()
            return
        if (
            not self.turn_in_flight
            or self.chatbot.conversation_state() != "bot_speaking"
        ):
            logger.info("stop_talking ignored (phase=%s)", self.phase)
            return
        logger.info("Reply stopped by the caller")
        if self.reply.scripted is not None and self.reply.chat_ref is not None:
            self.stop_turn(turn_of(self.reply.chat_ref[0]))
        await self.interrupt_bot(keep_unheard=False)
