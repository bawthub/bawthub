import asyncio
import collections
import itertools
import json
import math
import re
import time
import weakref
from collections.abc import Callable, Hashable
from logging import getLogger
from typing import Any, Literal, cast

import httpx
import numpy as np
import websockets
from pydantic import BaseModel

import bawthub.openai_realtime_api_events as ora
from bawthub import stt_final_pass
from bawthub.call_attachments import CallAttachments, Taken
from bawthub.constants import (
    FINAL_ONLY_STT_PROVIDERS,
    FRAME_TIME_SEC,
    MIN_SILENCE_BEFORE_PAUSE_SEC,
    MIN_SILENCE_INCOMPLETE_SEC,
    MIN_SPEECH_SEC,
    MIN_SPEECH_WORDS,
    PAUSE_THRESHOLD,
    PUNCTUATING_STT_PROVIDERS,
    RECORDINGS_DIR,
    REVIEW_BEFORE_SEND_SEC,
    SAMPLE_RATE,
    SAMPLES_PER_FRAME,
    SHORT_TURN_WORDS,
    STT_DELAY_SEC,
    STT_PROVIDER,
)
from bawthub.echo_match import OVER_ECHO_DB, EchoMatcher
from bawthub.exceptions import make_ora_error
from bawthub.heard_cut import HeardTracker, post_heard_cut
from bawthub.llm.chatbot import Chatbot
from bawthub.llm.llm_utils import (
    INTERRUPTION_CHAR,
    USER_SILENCE_MARKER,
    StatelessLLMStream,
    get_openai_client,
    rechunk_to_words,
)
from bawthub.llm.spoken_answer import answer_spoken, last_user_text, say
from bawthub.quest_manager import Quest, QuestManager
from bawthub.recorder import Recorder
from bawthub.speaker_level_gate import (
    WORD_WINDOW_AFTER_SEC,
    WORD_WINDOW_BEFORE_SEC,
    SpeakerLevelGate,
)
from bawthub.stream_types import (
    AdditionalOutputs,
    AsyncStreamHandler,
    CloseStream,
    audio_to_float32,
    wait_for_item,
)
from bawthub.stt.speech_to_text import (
    SpeechToText,
    STTMarkerMessage,
    STTPartialMessage,
    connect_stt,
)
from bawthub.talk_over import Missed, TalkOverWatch
from bawthub.timer import Stopwatch
from bawthub.transcript_cleanup import clean_transcript
from bawthub.tts import (
    BaseTTSProvider,
    TTSAudioChunk,
    get_registry,
)
from bawthub.tts.call_turns import (
    is_out_of_order,
    note_chat_moved_on,
    release_from_call,
)
from bawthub.tts.feedback import FeedbackKind, TurnFeedback
from bawthub.tts.feedback import prewarm as feedback_prewarm
from bawthub.tts.segmented import SEGMENT_IDLE_S, SegmentedTTS
from bawthub.tts.stream_line import open_stream
from bawthub.tts.voice_speed import saved_voice_config
from bawthub.voice_filter import (
    LEARN_THRESHOLD,
    WORD_AFTER_SEC,
    WORD_BEFORE_SEC,
    VoiceFilter,
)

# TTS_DEBUGGING_TEXT: str | None = "What's 'Hello world'?"
# TTS_DEBUGGING_TEXT: str | None = "What's the difference between a bagel and a donut?"
TTS_DEBUGGING_TEXT = None

DEBUG_PLOT_HISTORY_SEC = 10.0

USER_SILENCE_TIMEOUT = 30.0
FIRST_MESSAGE_TEMPERATURE = 0.7
FURTHER_MESSAGES_TEMPERATURE = 0.3
# For this much time, the VAD does not interrupt the bot. This is needed because at
# least on Mac, the echo cancellation takes a while to kick in, at the start, so the ASR
# sometimes hears a bit of the TTS audio and interrupts the bot. Only happens on the
# first message.
# A word from the ASR can still interrupt the bot.
UNINTERRUPTIBLE_BY_VAD_TIME_SEC = 3
# TASK-3030: a pause score below this during review means the caller resumed
# talking (the same level that lets voice activity cut off a reply).
SPEECH_RESUMED_PREDICTION = 0.4
# TASK-3074: that pause score trails the audio by about a second, so a caller
# who starts talking again in the countdown's last second was only seen after
# it sent half the sentence. If the caller's voice is in that last stretch when
# the countdown ends, it waits this long for the score to catch up first.
REVIEW_RESUME_GRACE_SEC = 1.0
# TASK-3883: Start over also drops words timed just after the press: the STT's
# word times are approximate, and nobody taps and speaks in the same instant.
START_OVER_MARGIN_SEC = 0.2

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
    # now sends it, Cancel or more speech returns to listening.
    "review": {"waiting_llm", "listening"},
    # Most replies stream text first, but a TTS-only path could surface audio
    # before any text delta — allow the jump straight to speaking_tts.
    "waiting_llm": {"streaming_text", "speaking_tts", "listening"},
    "streaming_text": {"speaking_tts", "listening"},
    "speaking_tts": {"listening"},
}

logger = getLogger(__name__)

# TASK-3855: tell the caller about a wait for a speech stream only past this.
SPEECH_WAIT_NOTICE_S = 3.0

HandlerOutput = (
    tuple[int, np.ndarray] | AdditionalOutputs | ora.ServerEvent | CloseStream
)


_CLOSERS = "\"'’”)]"
_PUNCTUATION = re.compile(r"[.?!,;:…]")


def ends_sentence(word: str) -> bool:
    """True when an ASR word closes a sentence; an ellipsis is a hesitation."""
    word = word.strip().rstrip(_CLOSERS)
    if not word:
        return True  # No word seen: keep the ordinary cut-off.
    if word.endswith(("...", "…")):
        return False
    return word.endswith((".", "?", "!"))


class GradioUpdate(BaseModel):
    chat_history: list[dict[str, str]]
    debug_dict: dict[str, Any]
    debug_plot_data: list[dict]


def _exception_has_cause(exc: BaseException, target_type: type[BaseException]) -> bool:
    current: BaseException | None = exc
    while current is not None:
        if isinstance(current, target_type):
            return True
        current = current.__cause__ or current.__context__
    return False


LOST_REPLY_NOTICE = "I couldn't get a reply to that request."
LLM_CONNECT_RETRY_DELAY_S = 2.0
# TASK-3474: an input frame at or above this RMS is audible (speech is
# ~0.02–0.2; a noise-suppressed idle mic reads ~0).
STT_DEAF_LEVEL = 0.02
# Seconds of audible input with no STT word before the STT counts as deaf;
# doubles after each reconnect that hears nothing (steady music, a fan).
STT_DEAF_AUDIBLE_SEC = 6.0
STT_DEAF_MAX_SEC = 60.0
STT_RECONNECT_TIMEOUT_SEC = 5.0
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


async def _llm_stream_with_retry(open_stream: Callable[[], Any], seen: list[int]):
    """Yield the LLM stream, reopening it once if the first connect fails.

    A brief app restart refuses the connection before anything was streamed,
    so one retry is safe. ``seen[0]`` counts raw chunks, letting the caller
    tell an empty stream from a reply whose text was all filtered out.
    """
    for attempt in (1, 2):
        try:
            async for chunk in open_stream():
                seen[0] += 1
                yield chunk
            return
        except Exception as exc:
            if (
                attempt == 2
                or seen[0]
                or not _exception_has_cause(exc, httpx.ConnectError)
            ):
                raise
            logger.warning("LLM connect failed; retrying once.", exc_info=exc)
            await asyncio.sleep(LLM_CONNECT_RETRY_DELAY_S)


def _http_status(exc: BaseException) -> int | None:
    current: BaseException | None = exc
    while current is not None:
        if isinstance(current, httpx.HTTPStatusError):
            return current.response.status_code
        current = current.__cause__ or current.__context__
    return None


def _refused_before_admission(exc: BaseException) -> bool:
    """llm-bawt answered the request itself with 429/503: nothing was admitted."""
    return _http_status(exc) in (429, 503)


_template_counter = itertools.count(1)
_template_tokens: "weakref.WeakKeyDictionary[BaseTTSProvider, int]" = (
    weakref.WeakKeyDictionary()
)


def _template_token(template: BaseTTSProvider) -> int:
    """Stable per template instance, so a same-name replacement misses."""
    try:
        token = _template_tokens.get(template)
        if token is None:
            token = next(_template_counter)
            _template_tokens[template] = token
    except TypeError:  # not weak-referenceable; identity is the best we have
        return -id(template)
    return token


def _synthesis_fingerprint(provider: str, engine_voice: str) -> Hashable:
    """Everything stored that can change how a fixed phrase sounds.

    Provider settings (Azure rate/pitch, ...) and the voice row's config
    (style, role, ...) come from the store's cached snapshot. An unreadable
    store yields a fresh object, which never matches a cached entry.
    """
    from bawthub.tts.settings.store import get_store

    try:
        snapshot = get_store().snapshot()
        settings = snapshot.settings.get(provider)
        voice = next(
            (v for v in snapshot.voices_for(provider) if v.voice_id == engine_voice),
            None,
        )
        # A Moshi engine voice is a file path, not the saved voice's ID.
        config = saved_voice_config(engine_voice) if provider == "moshi" else None
        return json.dumps(
            [
                settings.model_dump(mode="json") if settings is not None else None,
                voice.model_dump(mode="json") if voice is not None else None,
                config,
            ],
            sort_keys=True,
            default=str,
        )
    except Exception:
        return object()


def _feedback_cache_key(template: BaseTTSProvider, engine_voice: str):
    token = _template_token(template)
    return lambda text: (
        template.provider_name,
        token,
        engine_voice,
        _synthesis_fingerprint(template.provider_name, engine_voice),
        text,
    )


class BawtHubHandler(AsyncStreamHandler):
    def __init__(self) -> None:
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
        self._leave_attachments = False
        self.recorder = Recorder(RECORDINGS_DIR) if RECORDINGS_DIR else None

        self.quest_manager = QuestManager()

        self.stt_last_message_time: float = 0
        self.stt_end_of_flush_time: float | None = None
        self.stt_flush_timer = Stopwatch()

        self.tts_voice: str | None = None  # Stored separately because TTS is restarted
        self.tts_output_stopwatch = Stopwatch()
        self._turn_feedback: TurnFeedback | None = None
        self._heard: HeardTracker | None = None
        self._heard_posts: set[asyncio.Task] = set()
        self._feedback_prewarm: asyncio.Task[None] | None = None
        self._feedback_prewarm_voice: str | None = None
        self.user_id: str | None = None  # User ID for memory/LLM context
        self.bot_id: str | None = None  # Optional bot override from client session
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
        self.openai_client = get_openai_client()
        self.paused = False  # When True, suppress auto-prompt after pause detection
        # TASK-300 — when True, the next _generate_response() call should
        # proceed even if self.paused is True.  Set by force_response(),
        # consumed (cleared) by _generate_response().
        self.force_response_pending = False
        # TASK-2785: review before send. Seconds the finished utterance waits
        # (0 = send at once) and the countdown task while it waits.
        self.review_seconds = REVIEW_BEFORE_SEND_SEC
        # TASK-2863: caller-chosen silence before a check-in; 0 turns it off.
        self.quiet_check_seconds = USER_SILENCE_TIMEOUT
        self._review_task: asyncio.Task[None] | None = None
        # TASK-3031: the transcript cleanup in flight; it runs off the receive
        # loop so audio and controls keep flowing while the model answers.
        self._submit_task: asyncio.Task[None] | None = None
        # TASK-2788: caller's reply speed; applies from the next reply on.
        self.speech_rate: float | None = None

        # TASK-298 — turn gate. The lock serialises turn transitions between the
        # two concurrent coroutines (receive() and _stt_loop) so a pause-commit
        # and an interrupt can't interleave. `turn_in_flight` enforces exactly
        # one response generating/speaking at a time; set when a turn starts and
        # cleared at every turn-end path (TTS tail, text-only finalize,
        # interrupt, error).
        self.turn_transition_lock = asyncio.Lock()
        self.turn_in_flight = False

        # TASK-299 — explicit, observable conversation phase. Emitted to the
        # client (bawthub.conversation_state) at each transition so the UI can
        # distinguish LLM-wait from TTS-wait. The one-turn-in-flight guard is
        # still enforced by `turn_in_flight`; this is the reportable view of it.
        self.phase: ora.ConversationPhase = "listening"

        # TASK-298 — per-turn tracking for robust endpointing.
        # Speech committed in the current user turn (min-speech guard) and the
        # audio-clock time the current bot response started (per-turn VAD grace).
        self.user_turn_word_count = 0
        # TASK-2744: ignore speech well below the caller's own level.
        self.speaker_gate = SpeakerLevelGate()
        # TASK-2957: drop words that don't sound like the caller's own voice.
        self.voice_filter = VoiceFilter()
        # TASK-3782: the reply words playing now, to spot their echo.
        self._echo = EchoMatcher()
        self._vad_cut_task: asyncio.Task[None] | None = None
        self._vad_cutting = False
        self._vad_next_check = float("-inf")
        # TASK-3811: what the last sound check decided, and talking it missed.
        self._vad_verdict = "still checking the sound"
        self._talk_over = TalkOverWatch()
        self._missed_tasks: set[asyncio.Task[None]] = set()
        self._last_loud_sec = float("-inf")
        self._delivery_held_since: float | None = None
        # Input-clock time the audible reply segment began.
        self._reply_audio_input_sec = 0.0
        self._misheard = 0
        self._learn_tasks: set[asyncio.Task[None]] = set()
        self._pending_learn: tuple[float, float] | None = None
        # TASK-2826: silence we pad into the STT at each flush, as
        # (STT-clock start, seconds). The STT's word times count it, the
        # input clock doesn't, so without this every turn pushed the gate's
        # lookup ~0.6 s further ahead until real words read as silence.
        self.stt_padding: list[tuple[float, float]] = []
        # TASK-3474: input-clock time the current STT connection started at
        # (0 for the first one; later after a mid-call reconnect).
        self.stt_input_offset_sec = 0.0
        self._stt_clock_owner: SpeechToText | None = None
        # TASK-3474: audible mic audio the STT got since its last word. A
        # live, loud mic with no words for this long means the STT went deaf
        # mid-call; it is logged and the STT reconnected.
        self._deaf_watch: tuple[int, int] = (0, 0)  # (id(stt), received_words)
        self._audible_without_words_sec = 0.0
        self._deaf_limit_sec = STT_DEAF_AUDIBLE_SEC
        self._stt_reconnect_task: asyncio.Task[None] | None = None
        # True while the old STT closes and the new one starts.
        self._stt_swapping = False
        # Where _stt_loop is, so a deaf report can tell a stuck loop apart.
        self._stt_loop_stage = "idle"
        self.user_turn_started_sec = 0.0
        # TASK-3252: input-clock times of the words accepted into the current
        # user message; the final speech pass keeps only re-read words there.
        self.turn_word_secs: list[float] = []
        # TASK-2612: last ASR word, so a mid-sentence pause waits longer. Only
        # for STT that punctuates (known per provider, or seen in this call):
        # Vosk never does, and its bare words would all look unfinished.
        self.user_turn_last_word = ""
        # TASK-3883: words spoken before this input-clock time were discarded by
        # Start over, however late the STT delivers them.
        self._start_over_sec = float("-inf")
        # The marker that ends the discarded live guess; None when none is due.
        self._start_over_marker: int | None = None
        self._start_over_count = 0
        self.stt_provider = STT_PROVIDER
        self.stt_punctuates = self.stt_provider in PUNCTUATING_STT_PROVIDERS
        self.bot_response_start_time = 0.0
        # First reply audio of the current turn; None until it is on the wire.
        self.bot_audio_start_time: float | None = None
        # Estimated end of queued reply audio (playback is real time).
        self.bot_audio_end_time: float | None = None
        # Reply playback runs in real time on the client, independent of mic
        # frames, so its estimate uses a monotonic clock (injectable in tests).
        self.playback_clock: Callable[[], float] = time.monotonic

        self.debug_dict: dict[str, Any] = {
            "timing": {},
            "connection": {},
            "chatbot": {},
        }
        self.debug_plot_data: list[dict] = []
        # TASK-3385: a call that hears no words says whether its mic audio was
        # silent (client capture) or audible (STT side).
        self.input_peak_rms = 0.0
        self.words_heard = 0
        self.last_additional_output_update = self.audio_received_sec()
        # TASK-3473: replies the call didn't start (another bot's delivery),
        # spoken in order once the call is free, never over its own reply.
        # Each is (text, when its turn began, turn id).
        self._delivered: collections.deque[tuple[str, float, str]] = collections.deque()
        # TASK-3792: the reply of the current turn, as (call message or turn id,
        # place in the chat). If the call ends before its audio starts, chat
        # voice speaks it instead.
        self._reply_ref: tuple[str, float] | None = None
        self._ended = False
        self._delivered_task: asyncio.Task | None = None
        self._turn_scripted = False

    def speak_delivered(self, text: str, started_at: float, turn_id: str) -> None:
        """Queue a finished reply to be spoken after what the call says now.

        ``started_at`` is when its turn began (epoch seconds). If the chat moves
        on before the call is free, it stays text only (TASK-3792).
        """
        if not text.strip():
            return
        if self._ended:
            release_from_call(turn_id, started_at)
            return
        self._delivered.append((text, started_at, turn_id))
        if self._delivered_task is None or self._delivered_task.done():
            self._delivered_task = asyncio.get_running_loop().create_task(
                self._speak_delivered_loop()
            )

    def _free_to_speak(self) -> bool:
        return (
            self.bot_id is not None  # the call's voice and bot are set
            and not self.turn_in_flight
            and self.phase == "listening"
            and self.chatbot.conversation_state() != "user_speaking"
            and self.stt_end_of_flush_time is None
        )

    async def _speak_delivered_loop(self) -> None:
        while self._delivered:
            if self._free_to_speak() and not self._hold_for_caller():
                self._delivery_held_since = None
                text, started_at, turn_id = self._delivered.popleft()
                if is_out_of_order(self.user_id, self.bot_id, started_at):
                    logger.info(
                        "Not speaking an older delivered reply, the chat has "
                        "moved on (bot=%s)",
                        self.bot_id,
                    )
                    continue
                logger.info(
                    "Speaking a delivered reply in the call (bot=%s)", self.bot_id
                )
                self.force_response_pending = True
                if await self._generate_response(scripted=text):
                    self._reply_ref = (turn_id, started_at)
                    note_chat_moved_on(self.user_id, self.bot_id, started_at)
                else:
                    # Another turn took the slot first; look at this one again
                    # after it.
                    self._delivered.appendleft((text, started_at, turn_id))
            await asyncio.sleep(0.2)

    def _release_unspoken(self) -> None:
        """Leave replies this call hasn't started speaking to chat voice."""
        self._ended = True
        if self._reply_ref is not None and self.bot_audio_start_time is None:
            release_from_call(*self._reply_ref)
        for _text, started_at, turn_id in self._delivered:
            release_from_call(turn_id, started_at)
        self._delivered.clear()

    async def cleanup(self):
        self._release_unspoken()
        if self._delivered_task is not None:
            self._delivered_task.cancel()
        self._stop_review_timer()
        if self._vad_cut_task is not None:
            self._vad_cut_task.cancel()
        for task in self._missed_tasks:
            task.cancel()
        await self._join_stt_reconnect()
        heard_sec = self.n_samples_received / self.input_sample_rate
        if self.words_heard == 0 and heard_sec >= 5:
            logger.warning(
                "Call heard no words (bot=%s): %.0fs of mic audio, peak level %.4f",
                self.bot_id,
                heard_sec,
                self.input_peak_rms,
            )
        prewarm = getattr(self, "_feedback_prewarm", None)
        if prewarm is not None:
            prewarm.cancel()
        if self._turn_feedback is not None:
            feedback, self._turn_feedback = self._turn_feedback, None
            await feedback.close()
        if self.recorder is not None:
            await self.recorder.shutdown()

    @property
    def stt(self) -> SpeechToText | None:
        if self._stt_swapping:
            return None  # TASK-3474: nothing may use the closing connection
        try:
            quest = self.quest_manager.quests["stt"]
        except KeyError:
            return None
        return cast(Quest[SpeechToText], quest).get_nowait()

    @property
    def tts(self) -> BaseTTSProvider | None:
        try:
            quest = self.quest_manager.quests["tts"]
        except KeyError:
            return None
        return cast(Quest[BaseTTSProvider], quest).get_nowait()

    def get_gradio_update(self):
        self.debug_dict["conversation_state"] = self.chatbot.conversation_state()
        self.debug_dict["paused"] = self.paused
        self.debug_dict["connection"]["stt"] = self.stt.state() if self.stt else "none"
        # `state()` is a Moshi-specific debug helper; absent on the abstract
        # provider interface. Fall back to "none" if the active provider
        # doesn't expose one.
        tts = self.tts
        state = getattr(tts, "state", None)
        self.debug_dict["connection"]["tts"] = state() if callable(state) else "none"
        self.debug_dict["tts_voice"] = getattr(tts, "voice", None) if tts else "none"
        self.debug_dict["stt_pause_prediction"] = (
            self.stt.pause_prediction.value if self.stt else -1
        )

        # This gets verbose
        # cutoff_time = self.audio_received_sec() - DEBUG_PLOT_HISTORY_SEC
        # self.debug_plot_data = [x for x in self.debug_plot_data if x["t"] > cutoff_time]

        return AdditionalOutputs(
            GradioUpdate(
                chat_history=[
                    # Not trying to hide the system prompt, just making it less verbose
                    m
                    for m in self.chatbot.chat_history
                    if m["role"] != "system"
                ],
                debug_dict=self.debug_dict,
                debug_plot_data=[],
            )
        )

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

    async def _set_phase(self, phase: "ora.ConversationPhase") -> None:
        """Transition the explicit conversation phase and emit it to the client.

        No-op if the phase is unchanged. Unexpected transitions are logged (a
        sign of a pipeline ordering bug) but still applied — the phase is an
        observability layer and must never block the audio path. See
        TASK-299 and `_ALLOWED_PHASE_TRANSITIONS`.
        """
        if phase == self.phase:
            return
        if phase not in _ALLOWED_PHASE_TRANSITIONS.get(self.phase, set()):
            logger.warning(
                "Unexpected conversation phase transition: %s -> %s",
                self.phase,
                phase,
            )
        else:
            logger.debug("Conversation phase: %s -> %s", self.phase, phase)
        self.phase = phase
        await self.output_queue.put(ora.BawtHubConversationState(state=phase))

    async def _generate_response(self, scripted: str | None = None) -> bool:
        # TASK-300 — force_response sets force_response_pending so the
        # explicit "Send now" button works even when paused.
        forced = self.force_response_pending
        self.force_response_pending = False
        if self.paused and not forced:
            logger.info("Paused — skipping auto-prompt")
            # TASK-2265 — don't leave the phase stuck at "captured" (which
            # would make force_response a permanent no-op).
            await self._set_phase("listening")
            return False
        if self._pending_learn is not None:
            self._spawn_learn(*self._pending_learn)
            self._pending_learn = None
        # TASK-298 — turn gate. Serialise against interrupt_bot and reject a
        # second concurrent turn. Without this, trailing fragments / TTS echo
        # could spawn overlapping LLM responses (the "freak-out").
        async with self.turn_transition_lock:
            if self.turn_in_flight:
                logger.info(
                    "Turn already in flight — ignoring duplicate response trigger"
                )
                return False
            self.turn_in_flight = True
            self.bot_response_start_time = self.audio_received_sec()
            self.bot_audio_start_time = None
            self.bot_audio_end_time = None
            # TASK-299 — LLM request about to start; first token still pending.
            await self._set_phase("waiting_llm")
            # Empty message to signal we've started responding.
            # Do it here in the lock to avoid race conditions
            await self.add_chat_message_delta("", "assistant")
            quest = Quest.from_run_step(
                "llm", lambda: self._generate_response_task(scripted)
            )
            await self.quest_manager.add(quest)
        return True

    async def _prompt_stt(self, reply: str) -> None:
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

    async def _voice_notice(self, text: str, *, refused: bool = False) -> None:
        await self.output_queue.put(ora.BawtHubVoiceNotice(text=text, refused=refused))

    async def _generate_response_task(self, scripted: str | None = None):
        self._turn_scripted = scripted is not None
        generating_message_i = len(self.chatbot.chat_history)

        await self.output_queue.put(
            ora.ResponseCreated(
                response=ora.Response(
                    status="in_progress",
                    voice=self.tts_voice or "missing",
                    chat_history=self.chatbot.chat_history,
                )
            )
        )

        llm_stopwatch = Stopwatch()

        # `quest` may be None if no TTS provider is healthy (graceful degrade
        # to text-only). All subsequent code branches on (tts is not None)
        # rather than (quest is not None), since a quest can be present but
        # not yet resolved.
        quest = await self.start_up_tts(generating_message_i, feedback=True)
        feedback = self._turn_feedback

        async def tool_started(call_id: str) -> None:
            if feedback is not None:
                await feedback.tool_started(call_id)

        animation_holder: list[str | None] = [None]
        llm = StatelessLLMStream(
            client=self.openai_client,
            temperature=FIRST_MESSAGE_TEMPERATURE
            if generating_message_i == 2
            else FURTHER_MESSAGES_TEMPERATURE,
            tts_mode=self.tts_mode,
            include_summaries=self.include_summaries,
            animation_holder=animation_holder,
            # TASK-214: animations + avatar visibility now flow on each turn.
            animations=self.animations,
            avatar_visible=self.avatar_visible,
            user_id=self.user_id or "default",
            bot=self.bot_id or None,
            on_notice=self._voice_notice,
            session_id=self.session_id,
            on_tool_start=tool_started,
        )
        heard = HeardTracker(
            getattr(llm, "assistant_message_id", ""),
            getattr(llm, "bot", None),
            getattr(llm, "user_id", None),
        )
        self._heard = heard

        if feedback is not None:
            output_queue = self.output_queue

            async def notice(text: str, kind: FeedbackKind) -> None:
                await output_queue.put(
                    ora.BawtHubVoiceNotice(
                        text=text,
                        kind=kind,
                        user_message_id=llm.user_message_id,
                        assistant_message_id=llm.assistant_message_id,
                    )
                )

            # The template is selected before the stream, but the canonical
            # IDs belong to this stream instance. Bind before starting audio.
            feedback.start(notice)

        messages = self.chatbot.messages_for_llm()

        self.tts_output_stopwatch = Stopwatch(autostart=False)
        tts: BaseTTSProvider | None = None

        # TASK-298 — turn gate bookkeeping. The `turn_in_flight` flag is normally
        # cleared by whichever path actually ends the turn: the _tts_loop tail
        # (once EOS is sent) or _finalize_text_only_turn. `turn_handed_off`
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
        TTS_PREBUFFER_CHARS = 40  # ~6-8 short words
        tts_prebuffer: list[str] = []
        tts_prebuffer_flushed = False
        tts_prebuffer_chars = 0

        # TASK-3666: when the reply's text pauses (an agent running tools),
        # end the TTS segment so the words already sent are spoken now; Moshi
        # otherwise holds the last few until more text arrives. The next text
        # opens a new segment and prebuffers again.
        speak_lock = asyncio.Lock()
        idle_task: asyncio.Task | None = None

        async def flush_prebuffer() -> None:
            nonlocal tts_prebuffer, tts_prebuffer_chars
            words, tts_prebuffer, tts_prebuffer_chars = tts_prebuffer, [], 0
            for word in words:
                await tts.send(word)  # type: ignore[union-attr]

        async def end_segment_when_idle() -> None:
            nonlocal tts_prebuffer_flushed, idle_task
            await asyncio.sleep(SEGMENT_IDLE_S)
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
        leave, self._leave_attachments = self._leave_attachments, False
        taken: Taken | None = None
        if (
            scripted is None
            and not leave
            and self.attachments
            and said.strip() not in ("", USER_SILENCE_MARKER)
        ):
            taken = await self.attachments.take()
            llm.attachments = taken

        def settle_attachments(exc: BaseException | None = None) -> None:
            # The box empties only when the message is in, so whatever ends
            # the call before then, a hang-up too, leaves them there.
            nonlocal taken
            if taken is None:
                return
            done, taken = taken, None
            if exc is not None and (
                not llm.request_sent or _refused_before_admission(exc)
            ):
                self.attachments.give_back(done)
                if done.items:
                    self.output_queue.put_nowait(ora.BawtHubAttachmentsClaimed(keys=[]))
            elif done.items or done.unsent:
                # Any other 4xx turned the message itself down. The box keeps
                # its attachments, but they don't go again by themselves: one
                # that can't be accepted would fail every message after it.
                rejected = exc is not None and 400 <= (_http_status(exc) or 0) < 500
                keys = [item.key for item in done.items]
                self.output_queue.put_nowait(
                    ora.BawtHubAttachmentsSent(
                        keys=[] if rejected else keys,
                        unsent=done.unsent,
                        rejected=keys if rejected else [],
                        user_message_id=llm.user_message_id,
                        text=said,
                    )
                )

        if taken is not None:
            llm.on_accepted = settle_attachments
            if taken.items:
                self.output_queue.put_nowait(
                    ora.BawtHubAttachmentsClaimed(keys=[i.key for i in taken.items])
                )
        spoken = (
            None
            if scripted is not None or (taken is not None and taken.items)
            else await answer_spoken(
                str(self.openai_client.base_url),
                self.openai_client.api_key,
                bot=self.bot_id or None,
                user_id=self.user_id or "default",
                text=said,
                question_id=self._spoken_question_id,
            )
        )
        if spoken is not None:
            self._spoken_question_id = None
            result = spoken.get("result") or {}
            continuation = result.get("continuation_prompt") or ""
            if spoken.get("already_answered"):
                # A tap got there first; that answer stands.
                new_turn = False
                open_stream = lambda: say("That one was already answered.")  # noqa: E731
            elif not result.get("live") and continuation:
                # A deferred answer resumes the bot with a new turn, linked
                # to the question like chat's continuation.
                answered = [*messages[:-1], {"role": "user", "content": continuation}]
                llm.answered_question_id = spoken.get("question_id")
                llm.parent_turn_id = result.get("parent_turn_id")
                open_stream = lambda: llm.chat_completion(answered)  # noqa: E731
            else:
                # The held turn takes the answer live and goes on in chat.
                new_turn = False
                ack = f"Got it: {spoken.get('label')}."
                open_stream = lambda: say(ack)  # noqa: E731

        def in_chat_now() -> None:
            # Where this reply stands among the chat's others (TASK-3792).
            now = time.time()
            note_chat_moved_on(self.user_id, self.bot_id, now)
            self._reply_ref = (getattr(llm, "user_message_id", ""), now)

        if new_turn:
            in_chat_now()
        elif scripted is None:
            settle_attachments()  # The words answered a form; no message goes.
            self._reply_ref = None

        raw_chunks = [0]
        try:
            async for delta in rechunk_to_words(
                heard.capture(_llm_stream_with_retry(open_stream, raw_chunks))
            ):
                heard.add_word(delta)
                spoken = getattr(llm, "spoken_question_id", None)
                if spoken:
                    self._spoken_question_id = spoken
                await self.output_queue.put(
                    ora.BawtHubResponseTextDeltaReady(delta=delta)
                )

                response_words.append(delta)

                if time_to_first_token is None:
                    time_to_first_token = llm_stopwatch.time()
                    self.debug_dict["timing"]["to_first_token"] = time_to_first_token
                    logger.info("First LLM word: %s", delta)
                    if new_turn:
                        # A turn that ran while this one was queued is older
                        # than this reply too.
                        in_chat_now()
                    # TASK-299 — first LLM token arrived; now streaming text and
                    # waiting on TTS first audio (distinct from the LLM wait).
                    await self._set_phase("streaming_text")

                self.tts_output_stopwatch.start_if_not_started()
                if quest is not None:
                    if feedback is not None:
                        await feedback.before_answer()
                    try:
                        tts = await quest.get()
                    except Exception:
                        raise

                if len(self.chatbot.chat_history) > generating_message_i:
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
                    arm_idle()
                else:
                    # No TTS this turn — the _tts_loop normally appends each
                    # word to chat history as the synthesizer confirms it.
                    # With no synthesizer, we mirror that here so the
                    # transcript still updates incrementally.
                    await self.add_chat_message_delta(
                        delta,
                        "assistant",
                        generating_message_i=generating_message_i,
                    )

            await self.output_queue.put(
                # The words include the whitespace, so no need to add it here
                ora.ResponseTextDone(text="".join(response_words))
            )
            await self._prompt_stt("".join(response_words))

            if animation_holder[0]:
                await self.output_queue.put(
                    ora.ServiceAnimation(animation=animation_holder[0])
                )

            if raw_chunks[0] == 0 and not getattr(llm, "settled", False):
                # TASK-3865: a lost reply shows on screen; the call never
                # speaks words the bot didn't write.
                logger.warning("Empty LLM stream; the reply was lost.")
                await self._voice_notice(LOST_REPLY_NOTICE)

            if tts is not None:
                disarm_idle()
                async with speak_lock:
                    # TASK-217: flush any leftover prebuffer for short replies
                    # that never reached the prebuffer threshold.
                    await flush_prebuffer()
                    logger.info("Sending TTS EOS.")
                    await tts.send_eos()
                turn_handed_off = True  # _tts_loop tail will release the gate
            elif quest is not None:
                # TASK-2265 — zero-word reply (e.g. URL-only / empty
                # completion): tts was never resolved, so resolve it now and
                # send EOS so _tts_loop ends the turn and frees the slot.
                if feedback is not None:
                    await feedback.before_answer()
                tts = await quest.get()
                logger.info("Sending TTS EOS for empty reply.")
                await tts.send_eos()
                turn_handed_off = True
            else:
                # No quest will ever run, so no _tts_loop will fire — we
                # have to do its end-of-turn cleanup ourselves.
                await self._finalize_text_only_turn()
                turn_handed_off = True
        except asyncio.CancelledError as exc:
            # Interrupted (interrupt_bot cancels this task). interrupt_bot
            # releases the gate itself, so don't fight it here.
            turn_handed_off = True
            settle_attachments(exc)
            raise
        except Exception as exc:
            settle_attachments(exc)
            disconnected = _exception_has_cause(exc, httpx.RemoteProtocolError)
            # TASK-2265 — HTTP status errors (5xx/429), timeouts and queued
            # delivery identity ValueErrors must end the turn, not propagate
            # out of the LLM quest and kill the whole session.
            llm_failed = not disconnected and (
                _exception_has_cause(exc, httpx.HTTPError)
                or _exception_has_cause(exc, ValueError)
            )
            if disconnected or llm_failed:
                if disconnected:
                    logger.warning(
                        "LLM stream disconnected before completion; finalizing "
                        "turn with partial response.",
                        exc_info=exc,
                    )
                    if not response_words:
                        await self._voice_notice(LOST_REPLY_NOTICE)
                else:
                    logger.error("LLM request failed; finalizing turn.", exc_info=exc)
                    await self._voice_notice(
                        LOST_REPLY_NOTICE,
                        refused=_refused_before_admission(exc),
                    )
                await self.output_queue.put(
                    # The words include the whitespace, so no need to add it here
                    ora.ResponseTextDone(text="".join(response_words))
                )
                if tts is not None:
                    disarm_idle()
                    logger.info("Sending TTS EOS after LLM stream disconnect.")
                    await tts.send_eos()
                    turn_handed_off = True  # _tts_loop tail will release the gate
                elif quest is not None:
                    if feedback is not None:
                        await feedback.before_answer()
                    tts = await quest.get()
                    await tts.send_eos()
                    turn_handed_off = True
                else:
                    await self._finalize_text_only_turn()
                    turn_handed_off = True
            else:
                raise
        finally:
            disarm_idle()
            if feedback is not None:
                await feedback.close()
                if self._turn_feedback is feedback:
                    self._turn_feedback = None
            logger.info("End of LLM stream, after %d words.", len(response_words))
            # TASK-298 — safety net: if no end-of-turn path took ownership of the
            # gate (unexpected error before EOS / finalize), release it here so
            # the conversation isn't wedged for the rest of the session.
            if not turn_handed_off:
                self.turn_in_flight = False

    async def _finalize_text_only_turn(self) -> None:
        """End-of-turn cleanup that mirrors `_tts_loop`'s tail when no TTS is
        running. Pushes a frame of silence so any active opus encoder flushes,
        emits ResponseAudioDone, and signals turn-over with an empty user
        delta — same handshake the rest of the pipeline expects.
        """
        await self.output_queue.put(
            (SAMPLE_RATE, np.zeros(SAMPLES_PER_FRAME, dtype=np.float32))
        )
        await self.output_queue.put(self.get_gradio_update())
        await self.output_queue.put(ora.ResponseAudioDone())
        # Empty user delta closes out the turn server-side.
        # TASK-298 — turn complete; release the gate so the next turn can start.
        # TASK-2265 — release it *before* the grace sleep: chat state is
        # already waiting_for_user, so a typed prompt in that window must not
        # be rejected as "turn already in flight".
        self.turn_in_flight = False
        await self.add_chat_message_delta("", "user")
        await asyncio.sleep(1)
        await self.check_for_bot_goodbye()
        if self.turn_in_flight:
            # A new turn (e.g. typed prompt) started during the grace sleep;
            # don't clobber its phase.
            return
        self.waiting_for_user_start_time = self.audio_received_sec()
        # TASK-299 — back to listening for the next user turn.
        await self._set_phase("listening")

    def audio_received_sec(self) -> float:
        """How much audio has been received in seconds. Used instead of time.time().

        This is so that we aren't tied to real-time streaming.
        """
        return self.n_samples_received / self.input_sample_rate

    async def receive(self, frame: tuple[int, np.ndarray]) -> None:
        # TASK-3474: None only for the moment a mid-call STT reconnect swaps
        # the connection; that frame still counts on the input clock.
        stt = self.stt
        sr = frame[0]
        assert sr == self.input_sample_rate

        assert frame[1].shape[0] == 1  # Mono
        array = frame[1][0]

        self.n_samples_received += array.shape[0]

        # If this doesn't update, it means the receive loop isn't running because
        # the process is busy with something else, which is bad.
        self.debug_dict["last_receive_time"] = self.audio_received_sec()
        float_audio = audio_to_float32(array)
        self.speaker_gate.add_frame(self.audio_received_sec(), float_audio)
        self.voice_filter.add_audio(self.audio_received_sec(), float_audio)

        amplitude = float(np.sqrt((float_audio**2).mean()))
        self.input_peak_rms = max(self.input_peak_rms, amplitude)
        self.debug_plot_data.append(
            {
                "t": self.audio_received_sec(),
                "amplitude": amplitude,
                "pause_prediction": stt.pause_prediction.value if stt else -1.0,
            }
        )
        if stt is None or self._stt_swapping:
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
                await self._generate_response()
            return

        if self.chatbot.conversation_state() == "user_speaking":
            self.debug_dict["timing"] = {}

        if stt is not self._stt_clock_owner:
            # TASK-3474: a (re)connected STT counts from zero at this frame.
            self._stt_clock_owner = stt
            self.stt_input_offset_sec = (
                self.n_samples_received - array.shape[0]
            ) / self.input_sample_rate
        await stt.send_audio(array)
        if self.stt_end_of_flush_time is None:
            self._watch_stt_deafness(stt, amplitude, array.shape[0])
            await self.detect_long_silence()
            await self._hold_review_on_speech(stt)

            if self.determine_pause():
                logger.info("Pause detected (bot=%s)", self.bot_id)
                await self.output_queue.put(ora.InputAudioBufferSpeechStopped())
                # TASK-299 — end-of-turn captured; flushing STT before the LLM.
                await self._set_phase("captured")

                await self._flush_stt(stt)
            else:
                blocker = self._sound_blocker(stt)
                if blocker is None:
                    self._start_vad_cut(stt)
                self._watch_talk_over(
                    stt, amplitude, array.shape[0], blocker or self._vad_verdict
                )
        else:
            # We do not try to detect interruption here, the STT would be processing
            # a chunk full of 0, so there is little chance the pause score would indicate an interruption.
            if stt.current_time > self.stt_end_of_flush_time:
                self.stt_end_of_flush_time = None
                elapsed = self.stt_flush_timer.time()
                rtf = stt.delay_sec / elapsed
                logger.info(
                    "Flushing finished, took %.1f ms, RTF: %.1f", elapsed * 1000, rtf
                )
                if (
                    self.stt_provider in FINAL_ONLY_STT_PROVIDERS
                    and self.force_response_pending
                    and self.chatbot.conversation_state() != "user_speaking"
                ):
                    # Finalizing an empty CPU utterance must not submit an
                    # empty turn or leave Send now stuck in captured.
                    self.force_response_pending = False
                    await self._set_phase("listening")
                else:
                    self._submit_task = asyncio.create_task(self._submit_or_review())

    def _reply_audible(self) -> bool:
        # TASK-2612 — VAD alone may only cut off audible speech. While the
        # reply is still pending (agent turns take many seconds), noise would
        # cancel it unheard; a real word still interrupts. Also silent gaps
        # mid-reply (tool calls) are not interruptible.
        return (
            self.chatbot.conversation_state() == "bot_speaking"
            and self.bot_audio_start_time is not None
            and self.bot_audio_end_time is not None
            and self.playback_clock() <= self.bot_audio_end_time
        )

    def _in_echo_grace(self) -> bool:
        """TASK-298 — the start of each reply, before echo cancellation settles."""
        return (
            self.bot_audio_start_time is not None
            and self.playback_clock() - self.bot_audio_start_time
            <= UNINTERRUPTIBLE_BY_VAD_TIME_SEC
        )

    def _sound_blocker(self, stt: SpeechToText) -> str | None:
        """Why a sound on the mic can't cut the reply now; None when it may."""
        if not self._reply_audible():
            return "no reply playing"
        if stt.pause_prediction.value >= SPEECH_RESUMED_PREDICTION:
            return "the recognizer heard no speech"
        can_score = self.voice_filter.active and self.voice_filter.confirmed
        # TASK-3811: with a voice to compare, the caller can cut in from the
        # start; without one, only a word can.
        if self._in_echo_grace() and not can_score:
            return "the reply had just started"
        # The pause score trails the sound by about a second, so a short "hey"
        # is already quiet when it moves. The voice check covers that stretch.
        window = VAD_VOICE_WINDOW_SEC if can_score else 0.3
        if not self.speaker_gate.allows_barge_in(self.audio_received_sec(), window):
            return "quieter than the caller's usual level"
        return None

    def _sound_over_reply(self, stt: SpeechToText) -> bool:
        """Voice activity on the mic while the reply is audible."""
        return self._sound_blocker(stt) is None

    def _watch_talk_over(
        self, stt: SpeechToText, amplitude: float, n_samples: int, blocker: str
    ) -> None:
        """TASK-3811: log why talking over a reply didn't cut it."""
        now_sec = self.audio_received_sec()
        loud = amplitude >= STT_DEAF_LEVEL
        if loud:
            self._last_loud_sec = now_sec
        if self._reply_audible():
            missed = self._talk_over.frame(
                now_sec, n_samples / self.input_sample_rate, amplitude, loud, blocker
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
            self.bot_id,
            missed.blocker,
            missed.peak,
            "none" if score is None else f"{score:.2f}",
            pause,
        )

    def _hold_for_caller(self) -> bool:
        """TASK-3811: whether to keep a waiting reply back, as someone is talking.

        Their first words can take a second to be recognized; a reply starting
        in that gap talks over them. Noise can only hold it so long.
        """
        now_sec = self.audio_received_sec()
        talking = (
            now_sec - self._last_loud_sec < DELIVERY_QUIET_SEC
            and self.speaker_gate.allows_barge_in(now_sec, DELIVERY_QUIET_SEC)
        )
        if not talking:
            self._delivery_held_since = None
            return False
        clock = self.playback_clock()
        if self._delivery_held_since is None:
            self._delivery_held_since = clock
            logger.info("Holding a delivered reply: someone is talking")
        return clock - self._delivery_held_since < DELIVERY_HOLD_MAX_SEC

    def _start_vad_cut(self, stt: SpeechToText) -> None:
        """TASK-3782: check a sound off the receive loop, one check at a time."""
        if self._vad_cut_task is not None and not self._vad_cut_task.done():
            return
        if self.playback_clock() < self._vad_next_check:
            return
        self._vad_cut_task = asyncio.create_task(self._vad_cut(stt))

    async def _vad_cut(self, stt: SpeechToText) -> None:
        """Cut the reply for a sound, unless it is the bot's own voice.

        With a voice to compare, only a sound like the caller's cuts here; a
        short word that scores too low still interrupts when it is recognized
        (``_heard_is_caller``). Without one, the recognizer gets a moment to
        show the sound is echo, then the sound cuts as before.
        """
        reply = self.output_queue
        # Whisper says nothing until the utterance ends, so there is no word to
        # wait for.
        wait = 0.0 if self.stt_provider == "whisper" else VAD_WORD_WAIT_SEC
        started = time.monotonic()
        verdict = ""
        self._vad_verdict = "still checking the sound"
        while not verdict:
            now_sec = self.audio_received_sec()
            early = self._in_echo_grace()
            start_sec = now_sec - VAD_VOICE_WINDOW_SEC
            if early:
                # What the caller said before this reply isn't talking over it.
                start_sec = max(start_sec, self._reply_audio_input_sec)
            score = await self._playback_score(start_sec, now_sec)
            # Interrupted, ended or gone quiet meanwhile.
            if self.output_queue is not reply or not self._sound_over_reply(stt):
                return
            # Echo is at its worst early on, and the bot's own voice can score
            # just over the usual limit. Until its voice is known to compare
            # with (TASK-3836), only a clear match cuts there.
            needed = self.voice_filter.threshold
            if early and self.voice_filter.bot_print is None:
                needed = max(needed, LEARN_THRESHOLD)
            if score is not None and score >= needed:
                verdict = f"caller's voice, score {score:.2f}"
            elif early:
                self._vad_verdict = "the reply had just started, no clear voice match"
                self._vad_next_check = self.playback_clock() + VAD_RECHECK_SEC
                return
            elif (
                over_db := self._db_over_echo(now_sec - VAD_VOICE_WINDOW_SEC, now_sec)
            ) is not None and (
                self._sound_beats_echo(over_db, score)
                or await self._loud_part_beats_echo(over_db, start_sec, now_sec)
            ):
                if self.output_queue is not reply or not self._sound_over_reply(stt):
                    return
                shown = "none" if score is None else f"{score:.2f}"
                verdict = f"{over_db:.0f} dB above the echo's level, score {shown}"
            elif score is not None and self.voice_filter.confirmed:
                self._vad_verdict = (
                    f"not the caller's voice (needs {self.voice_filter.threshold:.2f})"
                )
                self._vad_next_check = self.playback_clock() + VAD_RECHECK_SEC
                return
            elif self._echo.echo_recently(self.playback_clock()):
                self._vad_verdict = "the reply's own words, heard back"
                self._vad_next_check = self.playback_clock() + VAD_RECHECK_SEC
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
        if self.turn_transition_lock.locked():
            return  # something else is already ending this reply
        self._vad_cutting = True
        try:
            await self.interrupt_bot()
            await self.add_chat_message_delta("", "user")
        finally:
            self._vad_cutting = False

    async def _playback_score(self, start_sec: float, end_sec: float) -> float | None:
        try:
            return await asyncio.wait_for(
                self.voice_filter.score_over_playback(start_sec, end_sec),
                VOICE_FILTER_TIMEOUT_SEC,
            )
        except TimeoutError:
            logger.warning("Voice check over the reply timed out")
            return None

    def _db_over_echo(self, start_sec: float, end_sec: float) -> float | None:
        """How far the mic was above the echo as it was before ``start_sec``."""
        return self._echo.db_over_echo(
            self.speaker_gate.peak_db(start_sec, end_sec), self._heard_at(start_sec)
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
                self.voice_filter.score_loud_part(start_sec, end_sec),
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
        return self._echo.louder_than_echo(
            self.speaker_gate.peak_db(start_sec, end_sec), self._heard_at(start_sec)
        )

    def _heard_at(self, input_sec: float) -> float:
        """An input-audio time on the playback clock."""
        return self.playback_clock() - max(0.0, self.audio_received_sec() - input_sec)

    async def _heard_is_caller(self, text: str, word_sec: float) -> bool:
        """TASK-3782: whether a word heard around the reply is the caller's."""
        heard_at = self._heard_at(word_sec)
        if not self._echo.playing(heard_at):
            return await self._voice_filter_accepts(word_sec)
        echo = self._echo.match(text, heard_at)
        command = self._echo.command(text, heard_at)
        self._stt_loop_stage = "voice filter"
        score = await self._playback_score(
            word_sec - WORD_BEFORE_SEC, word_sec + WORD_AFTER_SEC
        )
        self._stt_loop_stage = "words"
        shown = "none" if score is None else f"{score:.2f}"
        if echo:
            if score is not None and score >= self.voice_filter.threshold:
                logger.info(
                    "Reply words in the caller's voice kept: %s, score %s",
                    echo,
                    shown,
                )
                return True
            self._misheard = 0
            self._echo.heard_echo(
                self.playback_clock(),
                self.speaker_gate.word_level_db(word_sec),
                measured_until=heard_at + WORD_WINDOW_AFTER_SEC,
            )
            logger.info("Ignoring the bot's own words: %s, score %s", echo, shown)
            return False
        if score is None or not self.voice_filter.confirmed:
            if (
                command is None
                and (
                    self._echo.level_db is not None
                    or self._echo.echo_recently(self.playback_clock())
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

    async def _partial_over_reply(self, text: str) -> None:
        """TASK-3782: unfinished text, from recognizers whose words come late."""
        if self.chatbot.conversation_state() != "bot_speaking":
            return
        now = self.playback_clock()
        latest = " ".join(text.split()[-3:])
        if not latest or not self._echo.playing(now):
            return
        if self._echo.match(latest, now, partial=True):
            self._echo.heard_echo(now)
            return
        command = self._echo.command(latest, now)
        if command is not None and self.speaker_gate.allows_barge_in(
            self.audio_received_sec()
        ):
            logger.info("Interruption by a cut-in word: %s", command)
            await self._cut_from_sound()

    def determine_pause(self) -> bool:
        stt = self.stt
        if stt is None:
            return False
        # TASK-298 — turn gate: never end a turn while one is already
        # generating/speaking. Belt-and-suspenders alongside the state check.
        if self.turn_in_flight:
            return False
        # TASK-2265 — while paused, VAD must not end the turn (only the
        # explicit "Send now" / typed prompt may), otherwise every flush
        # re-fires and the phase sticks at "captured".
        if self.paused:
            return False
        # TASK-2785: the turn already ended and waits in review.
        if self.phase == "review":
            return False
        # TASK-3031: the turn already ended and is being cleaned up.
        if self._submit_task is not None and not self._submit_task.done():
            return False
        if self.chatbot.conversation_state() != "user_speaking":
            return False

        # This is how much wall clock time has passed since we received the last ASR
        # message. Assumes the ASR connection is healthy, so that stt.sent_samples is up
        # to date.
        time_since_last_message = (
            stt.sent_samples / self.input_sample_rate
        ) - self.stt_last_message_time
        self.debug_dict["time_since_last_message"] = time_since_last_message

        # TASK-298 — robust endpointing. A turn only ends when the user has
        # committed enough speech AND there is a genuinely sustained pause
        # (both a high pause-score EMA and real wall-clock silence). This stops
        # natural inter-word gaps and single stray words from chopping one
        # utterance into many turns.
        speech_duration = self.audio_received_sec() - self.user_turn_started_sec
        enough_speech = (
            self.user_turn_word_count >= MIN_SPEECH_WORDS
            and speech_duration >= MIN_SPEECH_SEC
        )
        required_silence = (
            MIN_SILENCE_BEFORE_PAUSE_SEC
            if not self.stt_punctuates
            or (
                ends_sentence(self.user_turn_last_word)
                # TASK-2963: Moshi puts a full stop on a mid-sentence breath,
                # so a turn of a word or two ("I.") waits the longer silence.
                and self.user_turn_word_count >= SHORT_TURN_WORDS
            )
            else max(MIN_SILENCE_BEFORE_PAUSE_SEC, MIN_SILENCE_INCOMPLETE_SEC)
        )
        sustained_pause = (
            stt.pause_prediction.value > PAUSE_THRESHOLD
            and time_since_last_message >= required_silence
        )

        if enough_speech and sustained_pause:
            self.debug_dict["timing"]["pause_detection"] = time_since_last_message
            logger.debug(
                "Pause detected: prediction=%.2f > threshold=%.2f, "
                "silence=%.2fs >= %.2fs, words=%d, speech=%.2fs",
                stt.pause_prediction.value,
                PAUSE_THRESHOLD,
                time_since_last_message,
                MIN_SILENCE_BEFORE_PAUSE_SEC,
                self.user_turn_word_count,
                speech_duration,
            )
            return True
        return False

    async def emit(  # pyright: ignore[reportIncompatibleMethodOverride]
        self,
    ) -> HandlerOutput | None:
        output_queue_item = await wait_for_item(self.output_queue)

        if output_queue_item is not None:
            return output_queue_item
        else:
            if self.last_additional_output_update < self.audio_received_sec() - 1:
                # If we have nothing to emit, at least update the debug dict.
                # Don't update too often for performance reasons
                self.last_additional_output_update = self.audio_received_sec()
                return self.get_gradio_update()
            else:
                return None

    def copy(self):
        return BawtHubHandler()

    async def __aenter__(self) -> None:
        await self.quest_manager.__aenter__()

    async def start_up(self):
        await self.start_up_stt()
        self.waiting_for_user_start_time = self.audio_received_sec()

    async def __aexit__(self, *exc: Any) -> None:
        await self._join_stt_reconnect()
        return await self.quest_manager.__aexit__(*exc)

    async def _join_stt_reconnect(self) -> None:
        """TASK-3474: let a mid-call STT swap finish before teardown.

        Cancelling it could interrupt the old socket's close and drop the
        cleanup that releases its GPU claim; every step it awaits is bounded.
        """
        task = self._stt_reconnect_task
        if task is not None and not task.done():
            await asyncio.wait({task})

    async def start_up_stt(self, connected: SpeechToText | None = None):
        async def _init() -> SpeechToText:
            stt = connected if connected is not None else await connect_stt()
            self.stt_provider = stt.provider
            self.stt_punctuates = self.stt_provider in PUNCTUATING_STT_PROVIDERS
            return stt

        async def _run(stt: SpeechToText):
            await self._stt_loop(stt)

        async def _close(stt: SpeechToText):
            await stt.shutdown()

        quest = await self.quest_manager.add(Quest("stt", _init, _run, _close))
        # We want to be sure to have the STT before starting anything.
        await quest.get()

    def _watch_stt_deafness(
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
        self._audible_without_words_sec += n_samples / self.input_sample_rate
        if self._audible_without_words_sec < self._deaf_limit_sec:
            return
        if self._stt_reconnect_task is not None and not self._stt_reconnect_task.done():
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
            self.bot_id,
            self._audible_without_words_sec,
            self.input_peak_rms,
            stt.received_words,
            step_age,
            stt.sent_samples / self.input_sample_rate - stt.current_time,
            self._stt_loop_stage,
        )
        self._audible_without_words_sec = 0.0
        self._deaf_limit_sec = min(self._deaf_limit_sec * 2, STT_DEAF_MAX_SEC)
        self._stt_reconnect_task = asyncio.create_task(self._reconnect_stt())

    async def _reconnect_stt(self) -> None:
        """Swap in a fresh STT connection mid-call (TASK-3474)."""
        try:
            fresh = await asyncio.wait_for(connect_stt(), STT_RECONNECT_TIMEOUT_SEC)
        except Exception as exc:
            logger.warning("STT reconnect failed: %r", exc)
            return
        if self.stt_end_of_flush_time is not None:
            # A turn is being flushed on the old connection; retry later.
            logger.info("STT reconnect skipped: a turn is being flushed")
            await fresh.shutdown()
            return
        # Frames stop going to the old STT before its socket starts closing.
        self._stt_swapping = True
        try:
            old = self.quest_manager.quests.get("stt")
            if old is not None and old.task is not None:
                # A reader stuck in a word must not run on into the new clock.
                old.task.cancel()
            self.stt_padding = []
            self.stt_last_message_time = 0.0
            self._stt_loop_stage = "idle"
            try:
                await self.start_up_stt(connected=fresh)
            except asyncio.CancelledError:
                # The call ended mid-swap: don't leak the fresh connection.
                quest = self.quest_manager.quests.get("stt")
                if quest is None or quest.get_nowait() is not fresh:
                    await asyncio.shield(fresh.shutdown())
                raise
        finally:
            self._stt_swapping = False
        logger.info("STT reconnected mid-call (bot=%s)", self.bot_id)

    async def _voice_filter_accepts(self, word_input_sec: float) -> bool:
        """TASK-3474: a scoring that hangs fails open instead of deafening the call."""
        self._stt_loop_stage = "voice filter"
        try:
            return await asyncio.wait_for(
                self.voice_filter.accept_word(word_input_sec),
                VOICE_FILTER_TIMEOUT_SEC,
            )
        except TimeoutError:
            logger.warning(
                "Voice filter scoring took over %.1fs; letting the word through",
                VOICE_FILTER_TIMEOUT_SEC,
            )
            return True
        finally:
            self._stt_loop_stage = "words"

    async def _stt_loop(self, stt: SpeechToText):
        self._stt_loop_stage = "words"
        self._forget_start_over_marker()
        try:
            async for data in stt:
                if isinstance(data, STTMarkerMessage):
                    if data.id == self._start_over_marker:
                        self._start_over_marker = None
                    continue
                if isinstance(data, STTPartialMessage):
                    if self._start_over_marker is not None:
                        continue  # Still guessing at the discarded speech.
                    # TASK-3527: display only; it never joins the turn.
                    await self.output_queue.put(
                        ora.BawtHubTranscriptionPartial(text=data.text)
                    )
                    await self._partial_over_reply(data.text)
                    continue

                # TASK-2744: a word well below the caller's own level (a TV
                # across the room) never reaches the transcript, the turn or
                # barge-in.
                word_input_sec = self.stt_to_input_sec(data.start_time)
                # TASK-2957: another person's voice is dropped first, so it
                # never teaches the level gate their loudness. Nor does the
                # bot's own echo (TASK-3782).
                if data.text and not await self._heard_is_caller(
                    data.text, word_input_sec
                ):
                    continue
                if data.text and not self.speaker_gate.accept_word(word_input_sec):
                    gate = self.speaker_gate
                    logger.info(
                        "Ignoring quiet background word: level %.1f dB, "
                        "threshold %.1f dB (reference %.1f dB)",
                        gate.word_level_db(word_input_sec),
                        gate.threshold_db(word_input_sec) or 0.0,
                        gate.reference_db or 0.0,
                    )
                    continue
                # Checked after the awaits above: Start over can land meanwhile.
                if data.text and word_input_sec < self._start_over_sec:
                    logger.info("Ignoring a word spoken before Start over")
                    continue

                await self.output_queue.put(
                    ora.ConversationItemInputAudioTranscriptionDelta(
                        delta=data.text,
                        start_time=data.start_time,
                    )
                )

                # The STT sends an empty string as the first message, but we
                # don't want to add that because it can trigger a pause even
                # if the user hasn't started speaking yet.
                if data.text == "":
                    continue
                self.words_heard += 1

                if self._vad_cutting and self._vad_cut_task is not None:
                    # The sound of this word is already cutting the reply.
                    await asyncio.wait({self._vad_cut_task})
                if self.chatbot.conversation_state() == "bot_speaking":
                    logger.info("STT-based interruption (bot=%s)", self.bot_id)
                    await self.interrupt_bot()

                if self.phase == "review":
                    # TASK-2785: the caller kept talking. The words join the
                    # utterance in review, which goes back to listening; the
                    # next pause reviews the whole thing again.
                    logger.info("Speech resumed during review")
                    self._stop_review_timer()
                    stt.pause_prediction.value = 0.0
                    await self._set_phase("listening")

                self.stt_last_message_time = data.start_time
                self.user_turn_last_word = data.text
                if _PUNCTUATION.search(data.text):
                    self.stt_punctuates = True
                is_new_message = await self.add_chat_message_delta(data.text, "user")
                if is_new_message:
                    self.turn_word_secs = []
                # One time per word: an event can carry several ("AdGuard and"),
                # and the final pass needs a time for every word of the text.
                self.turn_word_secs.extend([word_input_sec] * len(data.text.split()))
                if is_new_message:
                    # Ensure we don't stop after the first word if the VAD didn't have
                    # time to react.
                    stt.pause_prediction.value = 0.0
                    # TASK-298 — start tracking this user turn for the
                    # minimum-speech endpointing guard.
                    self.user_turn_started_sec = self.audio_received_sec()
                    self.user_turn_word_count = 1
                    await self.output_queue.put(ora.InputAudioBufferSpeechStarted())
                else:
                    self.user_turn_word_count += 1
        except websockets.ConnectionClosed:
            logger.info("STT connection closed while receiving messages.")

    async def start_up_tts(
        self, generating_message_i: int, *, feedback: bool = False
    ) -> Quest[BaseTTSProvider] | None:
        """Pick a TTS provider via the registry and stand up a Quest for it.

        Returns None if no provider is currently healthy — the caller falls
        back to a text-only turn. We resolve the template *before* creating
        the Quest so the no-TTS path doesn't introduce a quest that would
        immediately fail.
        """
        if not self.tts_mode:
            logger.info("tts_mode disabled — skipping TTS for this turn")
            return None

        registry = get_registry()
        session_voice = registry.realtime_voice_id(self.tts_voice)
        template = await registry.select_template(session_voice)
        if template is None:
            logger.info(
                "No healthy TTS provider available (voice=%r) — falling back "
                "to text-only response",
                self.tts_voice,
            )
            return None

        if template.provider_name == "moshi" and self.tts_voice:
            # TASK-1791: a Moshi path with no speaker embedding would be
            # spoken in the server's default voice. Say so and stay text-only.
            from bawthub.tts.utterance import (
                VoiceUnavailableError,
                require_moshi_embedding,
                resolve_engine_voice,
            )

            try:
                await require_moshi_embedding(
                    self.tts_voice, resolve_engine_voice(template, self.tts_voice)
                )
            except VoiceUnavailableError as exc:
                logger.warning("Refusing TTS for voice %r: %s", self.tts_voice, exc)
                await self.output_queue.put(
                    make_ora_error("voice_unavailable", str(exc))
                )
                return None

        # TASK-1678: chosen once per reply. While Moshi TTS sleeps, its
        # Pocket stand-in speaks this reply and Moshi wakes for the next one.
        if template.provider_name == "moshi" and self.tts_voice:
            from bawthub.tts.standin import reply_voice
            from bawthub.tts.utterance import resolve_engine_voice

            reply_template, reply_engine_voice = await reply_voice(
                template, resolve_engine_voice(template, self.tts_voice)
            )
            if reply_template is not template:
                template, session_voice = reply_template, reply_engine_voice

        turn_feedback: TurnFeedback | None = None
        if feedback and session_voice:
            from bawthub.tts.utterance import (
                resolve_engine_voice,
                stream_engine_voice,
            )

            output_queue = self.output_queue
            engine_voice = resolve_engine_voice(template, session_voice)
            session_voice = engine_voice

            async def emit(message: TTSAudioChunk) -> None:
                if message.sample_rate != SAMPLE_RATE:
                    raise ValueError("Feedback sample rate does not match call")
                await output_queue.put(
                    (SAMPLE_RATE, np.array(message.pcm, dtype=np.float32))
                )

            async def no_notice(_text: str, _kind: FeedbackKind) -> None:
                pass

            turn_feedback = TurnFeedback(
                lambda text: stream_engine_voice(template, engine_voice, text),
                emit,
                no_notice,
                lambda: (
                    self.output_queue is output_queue
                    and len(self.chatbot.chat_history) <= generating_message_i
                ),
                # TASK-2504: no "One moment." per prompt. Agent bots rarely
                # answer inside any grace and call tools on most turns, so
                # every submission was acknowledged. Only a tool still
                # running after the progress interval speaks a status line.
                acknowledge=False,
                cache_key=_feedback_cache_key(template, engine_voice),
            )
            self._turn_feedback = turn_feedback

        # TASK-2788: only providers that honour it get the caller's speed.
        rate_kwargs: dict[str, float] = (
            {"speech_rate": self.speech_rate}
            if self.speech_rate is not None
            and getattr(template, "supports_speech_rate", False) is True
            else {}
        )

        async def _init() -> BaseTTSProvider:
            if turn_feedback is not None:
                await turn_feedback.answer_ready.wait()
            # TASK-3666: later text in this reply opens its own session after
            # a pause (tool calls), so the words before it aren't held back.
            return cast(BaseTTSProvider, SegmentedTTS(await _connect(), _connect))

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
                    recorder=self.recorder,
                    # Pace reply audio by wall clock, not mic samples: the
                    # phone pauses its mic for 2.5 s when the first reply
                    # starts (echo calibration), and a mic-sample clock froze
                    # the reply after its first word (TASK-2949).
                    get_time=lambda: self.playback_clock(),
                    **rate_kwargs,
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
            await self._tts_loop(tts, generating_message_i)

        async def _close(tts: BaseTTSProvider):
            await tts.__aexit__(None, None, None)

        return await self.quest_manager.add(Quest("tts", _init, _run, _close))

    def _start_feedback_prewarm(self) -> None:
        """Synthesize the call voice's acknowledgement before the first turn."""
        running = getattr(self, "_feedback_prewarm", None)
        if running is not None and not running.done():
            # Only the latest requested voice is worth warming: a voice
            # change replaces the warm and disabling TTS cancels it.
            if self.tts_mode and self._feedback_prewarm_voice == self.tts_voice:
                return
            running.cancel()
            self._feedback_prewarm = None
        if not self.tts_mode or not self.tts_voice:
            return
        self._feedback_prewarm_voice = self.tts_voice
        self._feedback_prewarm = asyncio.create_task(
            self._prewarm_feedback(self.tts_voice)
        )

    async def _prewarm_feedback(self, voice: str) -> None:
        from bawthub.tts.utterance import resolve_engine_voice, stream_engine_voice

        try:
            template = await get_registry().select_template(voice)
            if template is None:
                return
            engine_voice = resolve_engine_voice(template, voice)
            await feedback_prewarm(
                lambda text: stream_engine_voice(template, engine_voice, text),
                _feedback_cache_key(template, engine_voice),
            )
        except Exception as exc:
            logger.warning("Voice feedback prewarm skipped (%s)", type(exc).__name__)

    async def _tts_loop(self, tts: BaseTTSProvider, generating_message_i: int):
        # On interruption, we swap the output queue. This ensures that this
        # worker can never accidentally push to the new queue if it's
        # interrupted mid-frame.
        output_queue = self.output_queue
        voice_key = f"{type(tts).__name__}:{getattr(tts, 'voice', self.tts_voice)}"
        audio_s = 0.0
        try:
            audio_started = None

            async for message in tts:
                # Throughput debug — only available when the provider exposes
                # received_samples / received_samples_yielded counters. Other
                # providers (e.g. Azure) may not, so guard with getattr.
                if audio_started is not None:
                    time_since_start = self.audio_received_sec() - audio_started
                    received = getattr(tts, "received_samples", 0)
                    yielded = getattr(tts, "received_samples_yielded", 0)
                    time_received = received / self.input_sample_rate
                    time_received_yielded = yielded / self.input_sample_rate
                    assert self.input_sample_rate == SAMPLE_RATE
                    self.debug_dict["tts_throughput"] = {
                        "time_received": round(time_received, 2),
                        "time_received_yielded": round(time_received_yielded, 2),
                        "time_since_start": round(time_since_start, 2),
                        "ratio": round(
                            time_received_yielded / (time_since_start + 0.01), 2
                        ),
                    }

                if len(self.chatbot.chat_history) > generating_message_i:
                    break

                if isinstance(message, TTSAudioChunk):
                    t = self.tts_output_stopwatch.stop()
                    if t is not None:
                        self.debug_dict["timing"]["tts_audio"] = t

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
                    end = self.bot_audio_end_time
                    if end is None or now > end:
                        self.bot_audio_start_time = now
                        self._reply_audio_input_sec = self.audio_received_sec()
                        end = now
                    self.bot_audio_end_time = end + audio.shape[-1] / SAMPLE_RATE
                    audio_s += audio.shape[-1] / SAMPLE_RATE
                    if self._heard is not None:
                        self._heard.add_audio(audio.shape[-1] / SAMPLE_RATE)

                    if audio_started is None:
                        audio_started = self.audio_received_sec()
                        # TASK-299 — TTS first audio is now on the wire.
                        await self._set_phase("speaking_tts")
                else:
                    if self._heard is not None:
                        self._heard.add_timing(message.text, message.stop_s)
                    # When this word plays, from its place in the reply audio.
                    ahead = message.stop_s - audio_s
                    now = self.playback_clock()
                    end = self.bot_audio_end_time
                    if end is None or (ahead > 0 and now > end):
                        end = now
                    self._echo.add(message.text, end + ahead)
                    await output_queue.put(
                        ora.ResponseTextDelta(
                            delta=message.text, at=message.start_s - audio_s
                        )
                    )
                    await self.add_chat_message_delta(
                        message.text,
                        "assistant",
                        generating_message_i=generating_message_i,
                    )

        except websockets.ConnectionClosedError as e:
            logger.error(f"TTS connection closed with an error: {e}")

        # Push some silence to flush the Opus state.
        # Not sure that this is actually needed.
        await output_queue.put(
            (SAMPLE_RATE, np.zeros(SAMPLES_PER_FRAME, dtype=np.float32))
        )

        message = self.chatbot.last_message("assistant")
        if message is None:
            logger.warning("No message to send in TTS shutdown.")
            message = ""

        # It's convenient to have the whole chat history available in the client
        # after the response is done, so send the "gradio update"
        await self.output_queue.put(self.get_gradio_update())
        await self.output_queue.put(ora.ResponseAudioDone())

        # Signal that the turn is over by adding an empty message.
        # TASK-298 — turn complete; release the gate so the next turn can start.
        # TASK-2265 — release it *before* the grace sleep: chat state is
        # already waiting_for_user, so a typed prompt in that window must not
        # be rejected as "turn already in flight".
        self.turn_in_flight = False
        await self.add_chat_message_delta("", "user")
        await asyncio.sleep(1)
        await self.check_for_bot_goodbye()
        if self.turn_in_flight:
            # A new turn (e.g. typed prompt) started during the grace sleep;
            # don't clobber its phase.
            return
        self.waiting_for_user_start_time = self.audio_received_sec()
        # TASK-299 — back to listening for the next user turn.
        await self._set_phase("listening")

    async def interrupt_bot(self):
        # TASK-298 — hold the turn-transition lock so an interrupt can't
        # interleave with a turn being started by _generate_response (the two
        # run in different coroutines: receive() / _stt_loop). Cancelling the
        # llm/tts quests below pre-empts the _tts_loop tail, so this path is
        # responsible for releasing the gate itself.
        async with self.turn_transition_lock:
            if self.chatbot.conversation_state() != "bot_speaking":
                raise RuntimeError(
                    "Can't interrupt bot when conversation state is "
                    f"{self.chatbot.conversation_state()}"
                )

            await self.add_chat_message_delta(INTERRUPTION_CHAR, "assistant")
            self._cut_to_heard()
            self._reply_ref = None
            self._echo.cut(self.playback_clock())
            self._talk_over.reset()

            # Our own websocket transport drains output_queue directly; there is
            # no FastRTC-side emit queue to clear any more.
            dropped, self.output_queue = self.output_queue, asyncio.Queue()
            while not dropped.empty():
                # The page must still hear which attachments went (TASK-3867).
                item = dropped.get_nowait()
                if isinstance(item, ora.BawtHubAttachmentsSent):
                    self.output_queue.put_nowait(item)
            if self._turn_feedback is not None:
                feedback, self._turn_feedback = self._turn_feedback, None
                await feedback.close()

            # Push some silence to flush the Opus state.
            # Not sure that this is actually needed.
            await self.output_queue.put(
                (SAMPLE_RATE, np.zeros(SAMPLES_PER_FRAME, dtype=np.float32))
            )

            await self.output_queue.put(ora.BawtHubInterruptedByVAD())

            await self.quest_manager.remove("tts")
            await self.quest_manager.remove("llm")
            # Turn was cancelled mid-flight; release the gate so the follow-up
            # user turn can generate.
            self.turn_in_flight = False
            # TASK-299 — bot turn cancelled; we're listening to the user again.
            await self._set_phase("listening")

    async def check_for_bot_goodbye(self):
        # TASK-3473: another bot's delivered words never hang up the call.
        if self._turn_scripted:
            return
        last_assistant_message = next(
            (
                msg
                for msg in reversed(self.chatbot.chat_history)
                if msg["role"] == "assistant"
            ),
            {"content": ""},
        )["content"]

        # Using function calling would be a more robust solution, but it would make it
        # harder to swap LLMs.
        if last_assistant_message.lower().endswith("bye!"):
            await self.output_queue.put(
                CloseStream("The assistant ended the conversation. Bye!")
            )

    async def detect_long_silence(self):
        """Handle situations where the user doesn't answer for a while."""
        if self.paused or self.quiet_check_seconds <= 0:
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
            await self.interrupt_bot()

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
            self.review_seconds = session.review_seconds
            logger.info("Review before send: %.1fs", self.review_seconds)

        if session.speech_rate is not None:
            self.speech_rate = session.speech_rate
            logger.info("Speech rate: %.2fx", self.speech_rate)

        self.tts_voice = next_voice

        if session.tts_mode is not None:
            self.tts_mode = session.tts_mode
            logger.info(f"TTS mode set to: {self.tts_mode}")

        if voice_set or session.tts_mode is not None:
            self._start_feedback_prewarm()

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

        if not session.allow_recording and self.recorder:
            await self.recorder.add_event("client", ora.SessionUpdate(session=session))
            await self.recorder.shutdown(keep_recording=False)
            self.recorder = None
            logger.info("Recording disabled for a session.")

    async def receive_text_prompt(self, text: str, attachments: bool = True):
        prompt = text.strip()
        if not prompt:
            return

        if self.chatbot.conversation_state() == "bot_speaking":
            await self.interrupt_bot()
            await self.add_chat_message_delta("", "user")

        await self.add_chat_message_delta(prompt, "user")
        # TASK-2265 — a typed prompt is an explicit request; honour it even
        # when auto-prompting is paused.
        self.force_response_pending = True
        self._leave_attachments = not attachments
        if not await self._generate_response():
            self._leave_attachments = False

    async def _flush_stt(self, stt: SpeechToText) -> None:
        self.stt_end_of_flush_time = stt.current_time + stt.delay_sec
        self.stt_flush_timer = Stopwatch()
        if self.stt_provider in FINAL_ONLY_STT_PROVIDERS:
            # Vosk publishes only final words; Moshi's 0.5 s silence padding
            # is shorter than Vosk's endpoint. Finalize before the padding.
            # Account for queued input too: a stale receive clock must never
            # allow generation before the marker's final words are consumed.
            self.stt_end_of_flush_time = (
                stt.sent_samples / SAMPLE_RATE - STT_DELAY_SEC + stt.delay_sec
            )
            await stt.send_marker(0)
        num_frames = int(math.ceil(stt.delay_sec / FRAME_TIME_SEC)) + 1
        zero = np.zeros(SAMPLES_PER_FRAME, dtype=np.float32)
        self.stt_padding.append(
            (stt.sent_samples / SAMPLE_RATE, num_frames * FRAME_TIME_SEC)
        )
        for _ in range(num_frames):
            await stt.send_audio(zero)

    def stt_to_input_sec(self, stt_sec: float) -> float:
        """Map an STT word time onto the input-audio clock (TASK-2826)."""
        padded = sum(
            min(duration, stt_sec - start)
            for start, duration in self.stt_padding
            if stt_sec > start
        )
        return self.stt_input_offset_sec + stt_sec - padded

    async def force_response(self) -> None:
        """User-driven end-of-turn — short-circuit VAD and generate now.

        Mirrors the exact path that ``determine_pause()`` triggers when it
        detects a natural pause: send `InputAudioBufferSpeechStopped` to the
        client, flush the STT input with silence frames, and let the regular
        ``receive`` loop call ``_generate_response()`` once the flush
        completes.

        TASK-300 — gates on the handler's conversation *phase* (the
        TASK-299 state machine), not the chatbot's derived
        ``conversation_state()``.  This means the button works from the
        ``listening`` phase even when ``paused`` is True (the flag
        ``force_response_pending`` lets ``_generate_response`` proceed).
        A second tap while already flushing or while a turn is in flight
        is a no-op — no double-fire.
        """
        if self._submit_task is not None and not self._submit_task.done():
            # TASK-3031: cleanup is running; it sends at once when it returns.
            logger.info("force_response: sending once cleanup returns")
            self.force_response_pending = True
            return
        if self.phase == "review":
            # TASK-2785: Send now skips the rest of the review countdown.
            logger.info("force_response: sending the utterance in review")
            self._stop_review_timer()
            self.force_response_pending = True
            await self._generate_response()
            return
        # --- in-flight / double-tap gate ---
        if self.phase != "listening":
            logger.info("force_response ignored (phase=%s)", self.phase)
            return
        swap = self._stt_reconnect_task
        if self._stt_swapping and swap is not None:
            # TASK-3474: flush the fresh connection, never the closing one.
            await asyncio.wait({swap}, timeout=STT_RECONNECT_TIMEOUT_SEC)
        if self.stt is None:
            logger.info("force_response ignored: STT not initialized")
            return
        if self.stt_end_of_flush_time is not None:
            # Already flushing — VAD or a previous force_response beat us.
            logger.debug("force_response: already flushing, no-op")
            return
        if self.turn_in_flight:
            logger.debug("force_response: turn already in flight, no-op")
            return
        # CPU words may all still be unfinalized. Flush first, then check for
        # actual speech before generating; preserve Moshi's existing gate.
        if (
            self.chatbot.conversation_state() != "user_speaking"
            and self.stt_provider not in FINAL_ONLY_STT_PROVIDERS
        ):
            logger.info(
                "force_response: no user speech accumulated (state=%s)",
                self.chatbot.conversation_state(),
            )
            return

        logger.info("force_response: flushing STT and triggering response")
        # TASK-300 — let _generate_response bypass the `paused` check.
        self.force_response_pending = True
        await self.output_queue.put(ora.InputAudioBufferSpeechStopped())
        # TASK-299 — user-forced end-of-turn captured; flushing before the LLM.
        await self._set_phase("captured")

        await self._flush_stt(self.stt)

    # --- TASK-2785: review before send --------------------------------------

    def _caller_voice_in_last(self, seconds: float) -> bool:
        """Audio at the caller's speaking level arrived in the last ``seconds``.

        False when the level gate has no reference yet (or is off), so a call
        without one keeps the plain countdown.
        """
        gate = self.speaker_gate
        now = self.audio_received_sec()
        threshold = gate.threshold_db(now)
        return threshold is not None and gate.peak_db(now - seconds, now) >= threshold

    def _stop_review_timer(self) -> None:
        task, self._review_task = self._review_task, None
        if task is not None and task is not asyncio.current_task():
            task.cancel()

    async def _submit_or_review(self) -> None:
        """End of a flushed turn: send it, or hold it on screen for review.

        An explicit Send now (or a typed prompt) sends at once, as does a call
        with review off. Otherwise the caller sees the transcription with a
        countdown and can cancel, send now or keep talking.
        """
        last = self.chatbot.chat_history[-1] if self.chatbot.chat_history else None
        text = last["content"].strip() if last and last["role"] == "user" else ""
        if (
            last is not None
            and text
            and text != USER_SILENCE_MARKER
            and not self.paused
        ):
            text = await self._final_speech_pass(last, text)
            text = await self._clean_utterance(last, text)
            if not text:
                return
        # TASK-2957: the turn's audio teaches the voice filter only once it is
        # actually sent; a cancelled review (maybe a bystander) teaches nothing.
        self._pending_learn = (
            (self.user_turn_started_sec, self.audio_received_sec())
            if text and text != USER_SILENCE_MARKER
            else None
        )
        if (
            self.force_response_pending
            or self.paused
            or self.review_seconds <= 0
            or not text
            # The long-silence nudge isn't the caller's words; nothing to review.
            or text == USER_SILENCE_MARKER
        ):
            await self._generate_response()
            return
        await self._set_phase("review")
        await self.output_queue.put(
            ora.BawtHubPendingSubmit(text=text, seconds=self.review_seconds)
        )
        self._review_task = asyncio.create_task(
            self._review_countdown(self.review_seconds)
        )

    async def _hold_review_on_speech(self, stt: SpeechToText) -> None:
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
            self.phase != "review"
            or stt.pause_prediction.value >= SPEECH_RESUMED_PREDICTION
            or not self.speaker_gate.allows_barge_in(self.audio_received_sec())
        ):
            return
        logger.info("Speech resumed during review (voice activity)")
        self._stop_review_timer()
        await self._set_phase("listening")

    async def _final_speech_pass(self, last: dict, text: str) -> str:
        """TASK-3252: re-read the finished utterance knowing the names in it.

        Returns the text to clean: the re-read when it is plausible, else the
        live words. If the caller kept talking meanwhile, the live text comes
        back unchanged and the cleanup below stands this turn down.
        """
        secs = list(self.turn_word_secs)
        if (
            not stt_final_pass.configured()
            or not secs
            or self.stt_provider == "whisper"
        ):
            return text
        end_sec = self.audio_received_sec()
        start_sec = secs[0] - stt_final_pass.LEAD_SEC
        # Word times are relative to the clip's real first sample.
        buffered = self.voice_filter.buffered_since()
        if buffered is None:
            return text
        start_sec = max(start_sec, buffered)
        audio = self.voice_filter.audio_between(start_sec, end_sec)
        reply = next(
            (
                m["content"]
                for m in reversed(self.chatbot.chat_history[:-1])
                if m["role"] == "assistant" and m["content"].strip()
            ),
            "",
        )
        reread = await stt_final_pass.reread(
            audio,
            text,
            source=f"call bot={self.bot_id}",
            last_reply=reply,
            clip_start_sec=start_sec,
            live_word_secs=secs,
        )
        history = self.chatbot.chat_history
        if not history or history[-1] is not last or last["content"].strip() != text:
            return text
        if not reread:
            return text
        last["content"] = reread
        return reread

    async def _clean_utterance(self, last: dict, text: str) -> str:
        """TASK-3031: fix the transcript, or drop noise; "" when dropped.

        Send now never drops: the caller asked for exactly this to go.
        """
        recent = [
            {"role": m["role"], "content": m["content"]}
            for m in self.chatbot.chat_history[:-1]
            if m["role"] in ("user", "assistant") and m["content"].strip()
        ][-2:]
        # Fetched before cleanup so nothing awaits after the history check.
        vocabulary: tuple[str, ...] = ()
        if stt_final_pass.configured():
            current = await stt_final_pass.settings()
            if current.enabled:
                vocabulary = current.words
        result = await clean_transcript(text, recent, self.bot_id or None)
        history = self.chatbot.chat_history
        if not history or history[-1] is not last or last["content"].strip() != text:
            # The caller kept talking while the model ran; that turn's own
            # flush submits the combined words, so this one stands down.
            return ""
        if result.drop and not self.force_response_pending:
            logger.info("Utterance dropped as noise")
            await self.output_queue.put(ora.BawtHubUtteranceDropped(text=text))
            await self._discard_user_turn()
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
        task = asyncio.create_task(self.voice_filter.learn_turn(start_sec, end_sec))
        self._learn_tasks.add(task)
        task.add_done_callback(self._learn_tasks.discard)

    async def _review_countdown(self, seconds: float) -> None:
        await asyncio.sleep(seconds)
        if self.phase == "review" and self._caller_voice_in_last(
            REVIEW_RESUME_GRACE_SEC
        ):
            # The caller may have just resumed; _hold_review_on_speech ends
            # the review if the pause score confirms it in this time.
            await asyncio.sleep(REVIEW_RESUME_GRACE_SEC)
        if self.phase != "review":
            return
        self._review_task = None
        logger.info("Review ended; sending the utterance (bot=%s)", self.bot_id)
        await self._generate_response()

    async def cancel_pending(self) -> None:
        """Discard the utterance in review. Nothing is sent to the bot."""
        if self.phase != "review":
            logger.info("cancel_pending ignored (phase=%s)", self.phase)
            return
        self._stop_review_timer()
        logger.info("Utterance in review cancelled by the caller")
        await self._discard_user_turn()

    async def start_over(self) -> None:
        """TASK-3883: drop everything heard so far and keep listening.

        Works while the caller speaks and while their words settle. The STT
        trails the audio, so words already spoken can still arrive; they are
        dropped by when they were said (see ``_stt_loop``).
        """
        if self.turn_in_flight or self.phase not in ("listening", "captured", "review"):
            logger.info("start_over ignored (phase=%s)", self.phase)
            return
        logger.info("Caller started over (phase=%s)", self.phase)
        self._start_over_sec = self.audio_received_sec() + START_OVER_MARGIN_SEC
        self._stop_review_timer()
        # No turn is in flight, so this is only the cleanup before review.
        submit, self._submit_task = self._submit_task, None
        if submit is not None:
            submit.cancel()
        self.stt_end_of_flush_time = None
        self.force_response_pending = False
        await self._end_live_guess()
        await self._discard_user_turn()

    def _forget_start_over_marker(self) -> None:
        """A new STT connection never echoes a marker sent to an old one."""
        self._start_over_marker = None

    async def _end_live_guess(self) -> None:
        """Make a final-only STT finish the discarded speech now.

        Its live guess has no word times and would keep showing the old words.
        """
        if self.stt_provider not in FINAL_ONLY_STT_PROVIDERS or self._stt_swapping:
            return
        self._start_over_count += 1
        try:
            stt = self.stt  # A failed STT quest re-raises here.
            if stt is not None:
                self._start_over_marker = self._start_over_count
                await stt.send_marker(self._start_over_marker)
        except Exception:
            self._start_over_marker = None
            logger.warning("Could not end the live guess", exc_info=True)

    async def _discard_user_turn(self) -> None:
        self._pending_learn = None
        last = self.chatbot.chat_history[-1] if self.chatbot.chat_history else None
        if last is not None and last["role"] == "user":
            # An empty user message reads as "waiting for the caller", and the
            # next word starts a fresh utterance in it.
            last["content"] = ""
        self.user_turn_word_count = 0
        self.user_turn_last_word = ""
        self.turn_word_secs = []
        # The caller just acted: the long-silence nudge counts from now, not
        # from the end of the last reply.
        self.waiting_for_user_start_time = self.audio_received_sec()
        await self.output_queue.put(ora.BawtHubUtteranceDiscarded())
        await self._set_phase("listening")

    def _cut_to_heard(self) -> None:
        """Store only what the caller heard of the interrupted reply (TASK-2992)."""
        heard, self._heard = self._heard, None
        if heard is None or not heard.message_id:
            return
        end = self.bot_audio_end_time
        unplayed = 0.0 if end is None else end - self.playback_clock()
        offset = heard.heard_offset(unplayed)
        task = asyncio.create_task(post_heard_cut(heard, offset))
        self._heard_posts.add(task)
        task.add_done_callback(self._heard_posts.discard)

    async def stop_talking(self) -> None:
        """The caller pressed Stop talking: cut off the reply in flight."""
        if (
            not self.turn_in_flight
            or self.chatbot.conversation_state() != "bot_speaking"
        ):
            logger.info("stop_talking ignored (phase=%s)", self.phase)
            return
        logger.info("Reply stopped by the caller")
        await self.interrupt_bot()
        await self.add_chat_message_delta("", "user")
