"""ws /v1/tts/chat/turns — server-owned, per-turn streaming chat voice.

This is the root-cause replacement for the browser-mediated ``/v1/tts/chat``
roundtrip (see TASK-453 design + TASK-457). Instead of the browser segmenting
the LLM response into sentences and re-submitting each one to a stateless
endpoint, the SERVER subscribes to llm-bawt's unified event stream and drives
ONE continuous Moshi session per assistant turn — the same shape the live
voice-call path (``handler.py``) already uses successfully.

Why SSE, not raw Redis
----------------------
The design's tap (B) said "subscribe to llm-bawt's Redis ``text_delta``
stream". But the bawthub Python backend runs in a SEPARATE docker-compose
stack (``bawthub_default``) and reaches llm-bawt only over HTTP via
``BAWTHUB_LLM_URL`` (``host.docker.internal:8642``); it has no route to
llm-bawt's internal ``redis:6379`` and no ``BAWTHUB_REDIS_URL``. llm-bawt
already re-emits the exact same unified stream — sourced from that Redis arm
via a durable consumer group — as Server-Sent Events at
``GET /v1/ws?bot_id&user_id&consumer_id`` (event_stream.py). We consume THAT
over the boundary bawthub already crosses. Single source of truth preserved
(same tokens the browser renders, no duplicate LLM inference); zero infra /
Redis change. (TASK-456 relaxed the publisher gate so NATIVE chat bots — not
just agent backends — put ``text_delta`` on that stream.)

Turn lifecycle (per assistant turn)
-----------------------------------
  turn_start(turn_id)     -> open one paced Moshi session for this turn
  text_delta(turn_id)     -> tts.send(delta) incrementally
  turn_complete(ok)       -> tts.send_eos(); drain the tail; emit {"done"}
  turn_complete(cancelled|
                aborted)  -> cancel the session, discard

Client -> server frames (JSON text):
  {"type": "stop"}          # local barge-in: cancel the current turn's audio

Server -> client frames (JSON text):
  {"type": "ready", "voice": "<id>", "gain": <float>}
  {"type": "turn_start", "turn_id": "..."}
  {"type": "audio", "turn_id": "...", "seq": <int>, "t": <turn audio s>, "delta": "<base64 opus>"}
  {"type": "word", "turn_id": "...", "text": "...", "at": <turn audio s>}
  {"type": "done", "turn_id": "..."}
  {"type": "error", "turn_id": "...", "message": "..."}   # that turn skipped
  {"type": "error", "fatal": true, "message": "..."}      # connection over

Transport note: audio flows through ONE continuous ``OpusStreamWriter`` per
connection (like the old endpoint), so the browser decodes a single opus
stream across all turns. Turns are strictly sequential — a turn's audio is
fully drained before the next turn's begins — so frames never interleave.
"""

from __future__ import annotations

import asyncio
import base64
import collections
import contextlib
import dataclasses
import json
import logging
import time
import uuid
from collections.abc import Mapping
from typing import Any, Callable, Coroutine

import httpx
import numpy as np
import sphn
from fastapi import APIRouter, WebSocket, WebSocketDisconnect, status

from bawthub.constants import LLM_SERVER, SAMPLE_RATE, SAMPLES_PER_FRAME
from bawthub.exceptions import (
    MissingServiceAtCapacity,
    MissingServiceUnavailable,
    iter_leaf_exceptions,
)
from bawthub.page_place import Place, place_of
from bawthub.tts.base_provider import (
    BaseTTSProvider,
    TTSProviderError,
    TTSWordTiming,
)
from bawthub.tts.call_turns import (
    is_call_turn,
    is_out_of_order,
    note_chat_moved_on,
    released_at,
)
from bawthub.tts.held_turns import HeldTurn, drop, held_turn, held_turns, hold
from bawthub.tts.question_speech import QUESTION_TOOL, spoken_question
from bawthub.tts.response_audio import ResponseRecorder
from bawthub.tts.settings import PlaybackSettings, get_store
from bawthub.tts.standin import reply_voice
from bawthub.tts.stream_line import open_stream
from bawthub.tts.utterance import (
    VoiceUnavailableError,
    select_voice_template,
)
from bawthub.voice_sessions import voice_sessions

logger = logging.getLogger(__name__)

router = APIRouter()

# How long to wait for llm-bawt's SSE endpoint on connect before giving up.
SSE_CONNECT_TIMEOUT_S = 10.0

# A turn's speech starts only once this much text arrived (or the turn ended),
# so a one-word opening delta isn't spoken alone and then starved (TASK-2949).
OPENING_HOLD_CHARS = 40
# TASK-3855: a reply waits for a free speech stream as long as it takes (see
# stream_line). A speech server that can't be used at all is reported after this.
SERVER_DOWN_S = 20.0
# TASK-3339: Moshi speaks a word only once it has seen the words after it (or
# EOS), so text that stops arriving mid-turn (an agent's short bubble before
# its tool calls) played about one word and then waited for the next bubble.
# After this long with no new text, the turn's current Moshi session is ended
# so the bubble plays out; the next text opens a fresh session.
SEGMENT_IDLE_S = 1.2


def _speech_error_message(exc: Exception) -> str:
    """Only explicitly sanitized provider messages may cross the socket."""
    for leaf in iter_leaf_exceptions(exc):
        if isinstance(leaf, MissingServiceUnavailable):
            return (
                "The speech server can't be reached right now, so this reply "
                "wasn't read aloud."
            )
        if isinstance(leaf, MissingServiceAtCapacity):
            return "Voice is busy with other replies, so this one wasn't read aloud."
        if isinstance(leaf, TTSProviderError):
            return str(leaf)
    return "Speech generation failed. Try another response or select another voice."


@dataclasses.dataclass(eq=False)
class _Sink:
    """One browser connection receiving a turn's audio (TASK-3274)."""

    ws: WebSocket
    lock: asyncio.Lock
    opus: sphn.OpusStreamWriter
    seq_box: list[int]
    on_done: Callable[[Any], None] | None = None
    # Called when the turn starts waiting for a speech stream (TASK-3855).
    on_wait: Callable[[], None] | None = None


# TASK-3274: the turn being spoken, by user/bot/turn, so a second connection
# for the same chat joins its stream instead of opening another Moshi stream.
_SHARED: dict[str, "_TurnSynth"] = {}


@dataclasses.dataclass(eq=False)
class _Listener:
    """One open page listening for a bot's replies (TASK-3276).

    The page reports the messages it sent and its latest user input, so a
    reply is read aloud on one device instead of every device with the chat
    open.
    """

    ws: Any
    label: str
    opened_at: float = dataclasses.field(default_factory=time.monotonic)
    active_at: float = 0.0
    # A headless test browser (a bot's Playwright). It speaks only replies to
    # messages it sent itself, never a turn a person's page could take.
    automated: bool = False
    # The computer this page runs on (TASK-3794).
    place: Place = Place()
    # The desktop avatar window (TASK-3300): while open it speaks and
    # lip-syncs its bot's replies, so the browser beside it stays quiet.
    stage: bool = False
    # TASK-3573: the site's avatar viewer is open on this page; like the
    # desktop window it always speaks its bot's replies.
    avatar: bool = False
    # TASK-3504: a desktop window is told to switch to the bot the user is
    # using on another page; ``follow`` sends it that bot's slug.
    bot_id: str = ""
    follow: Callable[[str], None] | None = None
    # Set once llm-bawt's event stream is attached; until then the page would
    # not receive a turn it was chosen for.
    attached: bool = False
    # Wall-clock time (like an event's ``ts``) the stream attached; a fresh
    # stream starts at the tail, so it never sees a turn that began earlier.
    attached_at: float = 0.0
    sent: collections.deque[str] = dataclasses.field(
        default_factory=lambda: collections.deque(maxlen=64)
    )
    # Turns this page saw start and left to another page; it never takes
    # one of them over midway (TASK-3364).
    declined: collections.deque[str] = dataclasses.field(
        default_factory=lambda: collections.deque(maxlen=64)
    )

    @property
    def shows_avatar(self) -> bool:
        """An avatar view: it takes its bot's replies from the other pages on
        its computer (TASK-3573, TASK-3794)."""
        return self.stage or self.avatar

    def note_frame(self, msg: dict) -> bool:
        """Apply a client claim frame. False when it isn't one."""
        kind = msg.get("type")
        if kind == "avatar":
            self.avatar = msg.get("open") is True
            return True
        if kind == "sent":
            message_id = msg.get("message_id")
            if isinstance(message_id, str) and message_id:
                self.sent.append(message_id)
            return True
        if kind == "active":
            ago = msg.get("ago_ms")
            ago_s = ago / 1000 if isinstance(ago, (int, float)) and ago >= 0 else 0.0
            self.active_at = max(self.active_at, time.monotonic() - ago_s)
            return True
        if kind == "playback":
            # TASK-3402: one report per reply on what the page did with its audio.
            state = msg.get("state")
            logger.log(
                logging.INFO if state == "playing" else logging.WARNING,
                # TASK-3547: "queued" names the page's output queue state and
                # "written" counts frames that reached its speaker output.
                "tts_turns: listener %s playback %s for %s (frames received %s, "
                "queued %s, written %s, queue %s)",
                self.label,
                state,
                msg.get("turn_id"),
                msg.get("frames_received"),
                msg.get("frames_played"),
                msg.get("frames_written", "?"),
                msg.get("queue", "?"),
            )
            return True
        return False


# TASK-3276: open pages by (user, bot), to pick the one that speaks a reply.
_LISTENERS: dict[tuple[str, str], list[_Listener]] = {}

# TASK-3504: input on a page newer than this moves desktop windows to its bot.
_FOLLOW_INPUT_S = 15.0


def _follow_page(user_id: str, page: _Listener, msg: dict) -> None:
    """Move the user's desktop avatar windows to the bot ``page`` is using.

    Only a person's fresh input counts (a message sent, or a touch reported
    within seconds), so a background tab reconnecting never steals the window.
    """
    if page.stage or page.automated or not page.bot_id:
        return
    kind = msg.get("type")
    if kind == "active":
        ago = msg.get("ago_ms")
        if not isinstance(ago, (int, float)) or ago < 0 or ago > _FOLLOW_INPUT_S * 1000:
            return
    elif kind != "sent":
        return
    for (uid, bid), listeners in list(_LISTENERS.items()):
        if uid != user_id or bid == page.bot_id:
            continue
        for item in listeners:
            if item.stage and item.follow is not None:
                item.follow(page.bot_id)


def _query_flag(websocket: Any, name: str) -> bool:
    params = getattr(websocket, "query_params", None)
    return isinstance(params, Mapping) and params.get(name) == "1"


def _add_listener(user_id: str, bot_id: str, listener: _Listener) -> Callable[[], None]:
    _LISTENERS.setdefault((user_id, bot_id), []).append(listener)

    def _remove() -> None:
        listeners = _LISTENERS.get((user_id, bot_id))
        if listeners and listener in listeners:
            listeners.remove(listener)
            if not listeners:
                del _LISTENERS[(user_id, bot_id)]

    return _remove


# Each page decides for itself as it sees turn_start; the first decision for a
# turn is kept so input arriving in between can't make two pages (or none) speak.
_CHOSEN: collections.OrderedDict[tuple[str, str, str], tuple[_Listener | None, str]] = (
    collections.OrderedDict()
)
_CHOSEN_MAX = 256


def _speaks_beside(me: _Listener | None, speaker: _Listener) -> bool:
    """Whether avatar view ``me`` also reads a turn ``speaker`` was picked for:
    every avatar view on the speaking avatar's computer does (TASK-3573), and
    a headless one always speaks for itself."""
    if me is None or not me.shows_avatar:
        return False
    return me.automated or (
        speaker.shows_avatar and me.place.same_computer(speaker.place)
    )


def _speaker_for_turn(
    user_id: str,
    bot_id: str,
    turn_id: str,
    trigger_message_id: Any,
    started_at: float | None = None,
    handler: Any = None,
) -> tuple[_Listener | None, str]:
    key = (user_id, bot_id, turn_id)
    if key not in _CHOSEN:
        _CHOSEN[key] = _speaker_for(
            user_id, bot_id, trigger_message_id, started_at, handler
        )
        while len(_CHOSEN) > _CHOSEN_MAX:
            _CHOSEN.popitem(last=False)
        speaker, why = _CHOSEN[key]
        if speaker is not None:
            logger.info(
                "tts_turns: %s speaks on listener %s (%s; %d open)",
                turn_id,
                speaker.label,
                why,
                len(_LISTENERS.get((user_id, bot_id), [])),
            )
    return _CHOSEN[key]


def _speaker_for(
    user_id: str,
    bot_id: str,
    trigger_message_id: Any,
    started_at: float | None = None,
    handler: Any = None,
) -> tuple[_Listener | None, str]:
    """The page that reads this turn aloud, and why (TASK-3276).

    The page that sent the message speaks its reply. A turn no open page
    asked for (a bot delivery, a scheduled turn) speaks on the page with the
    most recent input, else the most recently opened. An avatar view on that
    page's computer speaks instead of it; one on another computer stays quiet
    (TASK-3794). None when no page is registered (every listener then speaks,
    as before).

    Only pages whose event stream is attached count: one still connecting (or
    replaying its claims on reconnect) would never receive the turn it won.
    Nor does one attached after the turn started (``started_at``, the event's
    ``ts``): its fresh stream begins past that turn_start. The page deciding
    (``handler``, its websocket) received the event, so it always counts.
    """
    listeners = [
        item
        for item in _LISTENERS.get((user_id, bot_id)) or []
        if item.ws is handler
        or (item.attached and (started_at is None or item.attached_at <= started_at))
    ]
    if not listeners:
        return None, "no listeners"
    # A headless browser's avatar view still speaks for itself, but never
    # takes the reply from a person's pages.
    avatars = [item for item in listeners if item.shows_avatar and not item.automated]
    chosen: _Listener | None = None
    why = ""
    if isinstance(trigger_message_id, str) and trigger_message_id:
        for listener in listeners:
            if trigger_message_id in listener.sent:
                chosen, why = listener, "sent the message"
                break
    if chosen is None:
        people = [item for item in listeners if not item.automated]
        chosen = max(
            people or listeners, key=lambda item: (item.active_at, item.opened_at)
        )
        why = "most recent input" if chosen.active_at else "most recently opened"
    if chosen.automated:
        return chosen, why
    # Nobody has touched any page: an open avatar is the likeliest to be heard.
    if why != "most recently opened":
        avatars = [i for i in avatars if i.place.same_computer(chosen.place)]
    if avatars:
        return max(avatars, key=lambda item: item.opened_at), f"avatar view; {why}"
    return chosen, why


# TASK-3364: turn_start of each turn still running, by (user, bot, turn), so
# a connection opened midway (voice switched, page reloaded, network blip)
# can pick the turn up at its next text instead of staying silent.
_RUNNING: collections.OrderedDict[tuple[str, str, str], dict] = (
    collections.OrderedDict()
)
_RUNNING_MAX = 256

# Put in a connection's event queue when one of the user's calls opens or ends.
_CALL_CHANGED = "_call_changed"

# Events carrying a running turn's text; one can start a midway join.
_JOIN_EVENTS = frozenset({"text_delta", "tts_delta", "tool_await_result"})


def call_handoff_text(event: dict) -> str:
    """What a call speaks for a finished reply it didn't start.

    TASK-3700: when llm-bawt sent scrubbed speech (``tts_text``), that is the
    answer even if empty (a code-only reply); raw ``response_text`` would
    read the code aloud. Raw text is only for events that carry no speech.
    """
    if event.get("tts_text") is not None or event.get("tts_scrubbed"):
        return event.get("tts_text") or ""
    return event.get("response_text") or ""


def _note_running(user_id: str, bot_id: str, event: dict) -> None:
    key = (user_id, bot_id, event["turn_id"])
    _RUNNING[key] = event
    _RUNNING.move_to_end(key)
    while len(_RUNNING) > _RUNNING_MAX:
        _RUNNING.popitem(last=False)


def _may_join(user_id: str, bot_id: str, turn_id: str, websocket: Any) -> bool:
    """Whether this connection should speak a turn already under way.

    Yes when nobody was picked to speak it, this page was, or the page that
    was is gone (it was this same page before a voice switch or reload). The
    joining page then becomes the speaker, so only one page takes over.
    """
    key = (user_id, bot_id, turn_id)
    chosen = _CHOSEN.get(key)
    speaker = chosen[0] if chosen else None
    if speaker is None or speaker.ws is websocket:
        return True
    listeners = _LISTENERS.get((user_id, bot_id)) or []
    me = next((item for item in listeners if item.ws is websocket), None)
    if _speaks_beside(me, speaker):
        return True
    if speaker in listeners or (me is not None and turn_id in me.declined):
        return False
    _CHOSEN[key] = (me, "took over a running turn")
    logger.info(
        "tts_turns: %s continues on listener %s (previous page gone)",
        turn_id,
        me.label if me else "?",
    )
    return True


def _shared_key(user_id: str, bot_id: str, turn_id: str, voice: str) -> str:
    return f"{user_id}|{bot_id}|{turn_id}|{voice}"


class _TurnSynth:
    """One assistant turn = paced Moshi sessions, one per stretch of text.

    Usually that is one session. When text stops arriving for
    ``SEGMENT_IDLE_S`` (an agent's bubble before its tool calls), the session
    gets EOS so the bubble is spoken in full, and the next text opens a new
    session played after it (TASK-3339).

    Text is fed incrementally as ``text_delta`` events arrive; a background
    drain task pulls paced audio out of the session, opus-encodes it into the
    shared per-connection stream, and ships it to the browser. ``finish()``
    sends EOS and the drain completes naturally with the tail; ``cancel()``
    tears it down for barge-in / cancellation.
    """

    def __init__(
        self,
        *,
        websocket: WebSocket,
        send_lock: asyncio.Lock,
        turn_id: str,
        template: BaseTTSProvider,
        engine_voice: str,
        opus_writer: sphn.OpusStreamWriter,
        seq_box: list[int],
        on_done: Callable[[_TurnSynth], None] | None = None,
        recorder: ResponseRecorder | None = None,
    ) -> None:
        # TASK-3274: every connection listening to this turn (the same chat
        # open on two devices) gets this one Moshi stream's audio, each through
        # its own opus encoder. sinks[0] owns the text input.
        self.sinks: list[_Sink] = [
            _Sink(websocket, send_lock, opus_writer, seq_box, on_done)
        ]
        self.registry_key: str | None = None
        # TASK-1115: saves this reply's PCM for replay; never affects playback.
        self._recorder = recorder
        self.turn_id = turn_id
        # Called (sync) when this turn's drain fully finishes or is torn down,
        # so the route can clear it as "current" only once its audio is really
        # done — NOT before the paced drain-out (else a stop during playback
        # would find no current turn to cancel).
        # paced=True releases audio ~1x real time (RealtimeQueue), like the
        # live call path — bounds the client buffer and cuts the main-thread
        # refill pressure that starves heavy pages (avatar WebGL). See
        # TASK-453 §3 pacing decision.
        self._template = template
        self._engine_voice = engine_voice
        self._drain_task: asyncio.Task | None = None
        # The segment taking text now; None between segments (TASK-3339).
        self._tts: BaseTTSProvider | None = None
        # Opened segments, in order, for the drain; None ends the turn.
        self._segments: asyncio.Queue[tuple[Any, BaseTTSProvider] | None] = (
            asyncio.Queue()
        )
        # Sessions not yet closed, so a cancel closes every one of them.
        self._open_sessions: list[Any] = []
        self._segment_has_text = False
        self._idle_task: asyncio.Task | None = None
        self._open_lock = asyncio.Lock()
        # Set while this reply waits for a speech stream (TASK-3855).
        self._opening_task: asyncio.Task[tuple[Any, BaseTTSProvider]] | None = None
        # When true, text_delta stays visual-only; TTS receives the separate
        # scrubbed tts_delta stream and optional terminal scrubbed recovery.
        self.defer_tts = False
        # Backend time this turn started (turn_start ts); compared with a
        # later user message's sent time to decide barge-in (TASK-3163).
        self.started_at: float | None = None
        self._scrubbed_prefix = ""
        # Scrubbed-stream offset where this synth's speech begins. None for a
        # turn joined midway (TASK-3364): the first block's offset sets it.
        self._scrubbed_base: int | None = 0
        self._input_lock = asyncio.Lock()
        # turn_complete closes text input for this session. A tts_delta can be
        # delivered just after turn_complete when the two event publishers race;
        # accepting it after the terminal fallback + EOS repeats the reply.
        self._text_closed = False
        self._failure_reported = False
        # The user pressed stop on it.
        self.stopped = False
        self._session_closed = False
        self._drained_successfully = False
        self._length_limited = False
        # Opening text held back until OPENING_HOLD_CHARS; None once released.
        self._opening: str | None = ""
        # PCM samples of this turn handed to the encoder (TASK-3223).
        self._audio_samples = 0

    def join_midway(self) -> None:
        """Speak from the next scrubbed block on (TASK-3364): the turn's
        earlier speech went out on a connection that is gone."""
        self._scrubbed_base = None

    def speak_from(self, base: int | None) -> None:
        """Speak from this offset of the turn's speech on (TASK-3792)."""
        self._scrubbed_base = base

    @property
    def heard(self) -> bool:
        """Whether any of this turn's audio went out, or the user stopped it."""
        return self.stopped or self._audio_samples > 0

    async def start(self) -> None:
        """Get ready to speak. The speech slot opens with the first text
        (TASK-3804): a bot can work for minutes before it says anything, and
        two of those used to hold every slot."""
        self._drain_task = asyncio.create_task(
            self._drain(), name=f"tts_turn.drain.{self.turn_id}"
        )

    @property
    def waiting_for_stream(self) -> bool:
        return self._opening_task is not None

    async def _win_stream(self) -> tuple[Any, BaseTTSProvider]:
        """Open a speech session, waiting in line while the server is full."""
        return await open_stream(
            self._template,
            lambda: self._template.new_session(voice=self._engine_voice, paced=True),
            server_down_s=SERVER_DOWN_S,
            on_wait=lambda: logger.info(
                "tts_turns: %s waits for a speech stream", self.turn_id
            ),
        )

    async def _open_segment(self) -> None:
        # Its own task, so a stop (_close_session) ends the wait at once.
        began = time.monotonic()
        task = self._opening_task = asyncio.create_task(
            self._win_stream(), name=f"tts_turn.open.{self.turn_id}"
        )
        for sink in list(self.sinks):
            if sink.on_wait is not None:
                sink.on_wait()
        try:
            await asyncio.wait({task})
        except asyncio.CancelledError:
            if not task.cancelling():  # a second cancel would cut its cleanup
                task.cancel()
            await asyncio.wait({task})
            if not task.cancelled() and task.exception() is None:
                with contextlib.suppress(Exception):
                    await task.result()[0].__aexit__(None, None, None)
            raise
        finally:
            self._opening_task = None
        if task.cancelled():
            return  # stopped while it waited
        session, tts = task.result()
        if self._session_closed:
            # Stopped just as the stream opened: the turn's cleanup already
            # ran, so close this session here.
            with contextlib.suppress(Exception):
                await session.__aexit__(None, None, None)
            return
        waited = time.monotonic() - began
        if waited >= 1:
            logger.info("tts_turns: %s got a stream after %.1fs", self.turn_id, waited)
        if not self._text_closed:
            # The idle timer may have run out during the wait (TASK-3339).
            self._arm_idle()
        if self._recorder is not None:
            # Only once a slot is won, so a reply that never got one keeps its
            # Read aloud button. Later segments' calls do nothing.
            self._recorder.begin()
        self._open_sessions.append(session)
        self._tts = tts
        self._segment_has_text = False
        await self._segments.put((session, tts))

    async def _send(self, text: str) -> None:
        """Send reply text, opening a segment if none is taking text."""
        if self._length_limited or self._drain_task is None or self._session_closed:
            return
        async with self._open_lock:
            # Raw text_delta feeds don't hold the input lock: two deltas must
            # not each open a segment.
            if self._tts is None and not self._session_closed:
                await self._open_segment()
        if self._tts is None or self._session_closed:
            return  # stopped meanwhile
        await self._tts.send(text)
        self._segment_has_text = True

    def _arm_idle(self) -> None:
        if self._idle_task is not None:
            self._idle_task.cancel()
        self._idle_task = asyncio.create_task(
            self._end_segment_when_idle(), name=f"tts_turn.idle.{self.turn_id}"
        )

    def _disarm_idle(self) -> None:
        task, self._idle_task = self._idle_task, None
        if task is not None and task is not asyncio.current_task():
            task.cancel()

    async def _end_segment_when_idle(self) -> None:
        await asyncio.sleep(SEGMENT_IDLE_S)
        # Drop our own reference first: a failure below cancels the drain,
        # whose cleanup disarms the idle task. Cancelling this task then would
        # cancel that cleanup while it waits on us (TASK-3339 review).
        if self._idle_task is asyncio.current_task():
            self._idle_task = None
        try:
            await self.end_segment()
        except Exception as exc:  # noqa: BLE001 - reported like any input failure
            await self.fail(exc)

    async def end_segment(self) -> None:
        """No more text for now: let what was sent play out (TASK-3339).

        Sends EOS on the current Moshi session so its last words are spoken
        instead of waiting on text that may be minutes away. Later text in the
        same turn opens a new session, played after this one.
        """
        async with self._input_lock:
            if self._text_closed:
                return
            # A short opening still held back has no segment yet; this opens it.
            await self._flush_opening()
            if self._tts is None or not self._segment_has_text:
                return
            tts, self._tts = self._tts, None
            await tts.send_eos()

    async def feed(self, text: str) -> None:
        if self._drain_task is None or not text or self._length_limited:
            return
        self._arm_idle()
        if self._opening is not None:
            # TASK-2949: hold a tiny opening ("Right,") until there's enough
            # text to keep speaking. Paced audio leaves the browser ~240 ms of
            # buffer, so speaking one word and then waiting on the next delta
            # plays the word, fades out (a click), pauses, then resumes.
            self._opening += text
            if len(self._opening) < OPENING_HOLD_CHARS:
                return
            text, self._opening = self._opening, None
        await self._send(text)

    async def _flush_opening(self) -> None:
        opening, self._opening = self._opening, None
        if opening and not self._length_limited:
            await self._send(opening)

    async def feed_scrubbed(self, text: str, offset: int | None = None) -> None:
        """Speak only a contiguous prefix; terminal text repairs any gap.

        Offsets count Python characters in the scrubbed speech stream, not
        raw markdown or UTF-16 units. Missing offsets retain legacy ordering.
        Future blocks are left for terminal recovery rather than spoken early.
        """
        async with self._input_lock:
            if not text or self._text_closed:
                return
            if self._scrubbed_base is None:
                # TASK-3364: joined midway; speech starts at this block.
                self._scrubbed_base = (
                    offset if type(offset) is int and offset >= 0 else 0
                )
            cursor = len(self._scrubbed_prefix)
            if offset is None:
                offset = cursor
            elif type(offset) is int and offset >= 0:
                offset -= self._scrubbed_base
                if offset < 0:
                    # Starts before where this synth joined: keep the rest.
                    if -offset >= len(text):
                        return
                    text, offset = text[-offset:], 0
            if type(offset) is not int or offset < 0 or offset > cursor:
                return
            overlap = min(cursor - offset, len(text))
            if self._scrubbed_prefix[offset : offset + overlap] != text[:overlap]:
                return
            suffix = text[overlap:]
            if suffix:
                await self.feed(suffix)
                self._scrubbed_prefix += suffix

    async def speak_aside(self, text: str) -> None:
        """Speak text that is not part of the reply's scrubbed stream (TASK-3251).

        Used for a question form. It bypasses ``_scrubbed_prefix`` so later
        reply blocks and the terminal repair still line up with the reply.
        """
        async with self._input_lock:
            if (
                self._drain_task is None
                or self._text_closed
                or self._length_limited
                or not text.strip()
            ):
                return
            self._arm_idle()
            await self._flush_opening()
            await self._send(f" {text.strip()} ")

    async def finish(self, fallback_text: str | None = None) -> None:
        """Signal end-of-text (EOS) WITHOUT blocking on the drain.

        The paced drain-out can take ~the turn's audio length; blocking the SSE
        loop on it would (a) make the whole turn un-stoppable during playback and
        (b) delay the next turn. We only send EOS here — the drain task keeps
        running, ships the tail + `done`, and clears itself via `_on_done`. This
        turn stays the `current` turn until then, so `stop` can still cancel it.
        """
        async with self._input_lock:
            if self._drain_task is None or self._text_closed:
                return
            # Close first so a concurrently delivered late tts_delta cannot be
            # appended behind the fallback and spoken as a second copy.
            self._text_closed = True
            self._disarm_idle()
            await self._flush_opening()
            if self.defer_tts:
                if fallback_text and self._scrubbed_base:
                    # Joined midway (TASK-3364): repair only what follows.
                    fallback_text = fallback_text[self._scrubbed_base :]
                elif fallback_text and self._scrubbed_base is None:
                    # Joined but no block arrived: don't replay the reply.
                    fallback_text = None
                if fallback_text and fallback_text.startswith(self._scrubbed_prefix):
                    suffix = fallback_text[len(self._scrubbed_prefix) :]
                    if suffix:
                        logger.warning(
                            "tts_turns: recovering %d terminal speech characters for %s",
                            len(suffix),
                            self.turn_id,
                        )
                        await self._send(suffix)
                elif fallback_text:
                    logger.warning(
                        "tts_turns: terminal speech prefix mismatch for %s; not replaying",
                        self.turn_id,
                    )
                elif not self._scrubbed_prefix:
                    logger.warning("tts_turns: no scrubbed speech for %s", self.turn_id)
            # Between segments (the last one already ended) there is nothing
            # left to close; the drain just needs to know no segment follows.
            tts, self._tts = self._tts, None
            if tts is not None:
                await tts.send_eos()
            await self._segments.put(None)

    async def cancel(self) -> None:
        """Abort this turn (barge-in / cancellation) and reclaim the session."""
        if self._drain_task is not None:
            self._drain_task.cancel()
        await self._await_drain()
        # A task cancelled before its first scheduling slice never enters its
        # finally block. Reclaim the already-open provider in that case too.
        await self._close_session()

    async def _close_session(self) -> None:
        if self._session_closed:
            return
        self._session_closed = True
        self._disarm_idle()
        if self._opening_task is not None and not self._opening_task.cancelling():
            self._opening_task.cancel()
        if self._recorder is not None:
            # Stop/cancel/failure keep what was spoken as a labelled partial.
            with contextlib.suppress(Exception):
                self._recorder.finish(complete=self._drained_successfully)
        if not self._drained_successfully:
            # The encoder is shared across turns. Discard its partial packet
            # and lookahead on failure/stop, or the next turn can speak old PCM.
            for sink in self.sinks:
                with contextlib.suppress(Exception):
                    sink.opus.append_pcm(np.zeros(SAMPLES_PER_FRAME, dtype=np.float32))
        sessions, self._open_sessions = self._open_sessions, []
        for session in sessions:
            with contextlib.suppress(Exception):
                await session.__aexit__(None, None, None)
        if self.registry_key is not None and _SHARED.get(self.registry_key) is self:
            del _SHARED[self.registry_key]
        for sink in list(self.sinks):
            if sink.on_done is not None:
                with contextlib.suppress(Exception):
                    sink.on_done(self)

    async def fail(self, exc: Exception) -> None:
        """Stop a failed input path before reporting its recoverable turn error."""
        await self.cancel()
        await self._report_failure(exc)

    async def _report_failure(self, exc: Exception) -> None:
        if self._failure_reported:
            return
        self._failure_reported = True
        self._text_closed = True
        logger.warning("tts_turns: synthesis failed for %s", self.turn_id, exc_info=exc)
        await self._send_json(
            {
                "type": "error",
                "turn_id": self.turn_id,
                "message": _speech_error_message(exc),
            }
        )

    @property
    def text_closed(self) -> bool:
        """Whether this turn's text is complete (only paced playback remains)."""
        return self._text_closed

    async def wait_drained(self) -> None:
        """Wait for this turn's audio to finish playing out (or be stopped)."""
        if self._drain_task is not None:
            await asyncio.wait({self._drain_task})

    async def _await_drain(self) -> None:
        if self._drain_task is not None:
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await self._drain_task

    async def _drain(self) -> None:
        try:
            # One Moshi session per segment, played in order (TASK-3339).
            while (segment := await self._segments.get()) is not None:
                session, tts = segment
                await self._drain_segment(tts)
                if session in self._open_sessions:
                    self._open_sessions.remove(session)
                    with contextlib.suppress(Exception):
                        await session.__aexit__(None, None, None)
                if self._length_limited:
                    break
                if self._tts is tts:
                    # The stream ended without our EOS: the turn is over.
                    self._tts = None
                    self._text_closed = True
                    break
            done: dict[str, object] = {"type": "done", "turn_id": self.turn_id}
            if self._length_limited:
                done.update(truncated=True, reason="length_limit")
            await self._send_json(done)
            self._drained_successfully = True
        except Exception as exc:
            # This drain is detached from the route TaskGroup. Consume failures
            # here so the browser receives a terminal event, not a stuck turn.
            # CancelledError deliberately bypasses this: barge-in is not failure.
            with contextlib.suppress(Exception):  # socket may already be gone
                await self._report_failure(exc)
        finally:
            # Single cleanup path — closes the moshi websocket whether we
            # finished with EOS or were cancelled mid-drain.
            await self._close_session()

    async def _drain_segment(self, tts: BaseTTSProvider) -> None:
        # Word times are per Moshi session; the turn's clock runs on.
        offset_s = self._audio_samples / SAMPLE_RATE
        async for msg in tts:
            if isinstance(msg, TTSWordTiming):
                # TASK-3223: the avatar subtitle lights each word when the
                # audio reaches it. `at` is seconds into this turn's audio,
                # the same clock as the audio frames' `t`.
                await self._send_json(
                    {
                        "type": "word",
                        "turn_id": self.turn_id,
                        "text": msg.text,
                        "at": round(offset_s + msg.start_s, 3),
                    }
                )
                continue
            pcm = np.array(msg.pcm, dtype=np.float32)
            limited = False
            if self._recorder is not None:
                # Speak no further than the replay can keep (TASK-1115).
                room = self._recorder.room()
                if room < len(pcm):
                    pcm, limited = pcm[:room], True
                self._recorder.append(pcm)
            if len(pcm):
                self._audio_samples += len(pcm)
                for sink in list(self.sinks):
                    encoded = sink.opus.append_pcm(pcm)
                    if encoded:
                        await self._send_audio(sink, encoded)
            if limited:
                self._length_limited = True
                self._text_closed = True
                self._recorder.truncated = True  # type: ignore[union-attr]
                break
        # Flush the encoder tail with one frame of silence so the last
        # words aren't stranded in the opus lookahead buffer.
        for sink in list(self.sinks):
            tail = sink.opus.append_pcm(np.zeros(SAMPLES_PER_FRAME, dtype=np.float32))
            if tail:
                await self._send_audio(sink, tail)

    async def _send_audio(self, sink: _Sink, encoded: bytes) -> None:
        sink.seq_box[0] += 1
        await self._send_to(
            sink,
            {
                "type": "audio",
                "turn_id": self.turn_id,
                "seq": sink.seq_box[0],
                # Seconds of this turn's audio through this frame (TASK-3223).
                "t": round(self._audio_samples / SAMPLE_RATE, 3),
                "delta": base64.b64encode(encoded).decode("ascii"),
            },
        )

    async def _send_json(self, payload: dict) -> None:
        # Serialize every send on the shared connection so audio frames from
        # the drain task never interleave with control frames from the SSE /
        # receive loops.
        for sink in list(self.sinks):
            await self._send_to(sink, payload)

    async def _send_to(self, sink: _Sink, payload: dict) -> None:
        if len(self.sinks) == 1:
            # One listener: a send failure ends the turn as before.
            async with sink.lock:
                await sink.ws.send_text(json.dumps(payload))
            return
        try:
            async with sink.lock:
                await sink.ws.send_text(json.dumps(payload))
        except Exception:  # noqa: BLE001 - one gone listener never stops the others
            self.detach(sink)

    def attach(self, sink: _Sink) -> None:
        """Another connection for this turn listens from here on."""
        self.sinks.append(sink)

    def detach(self, sink: _Sink) -> bool:
        """Stop sending to one connection. True when nobody is left."""
        if sink in self.sinks:
            self.sinks.remove(sink)
            if sink.on_done is not None:
                with contextlib.suppress(Exception):
                    sink.on_done(self)
        return not self.sinks

    def owns_input(self, sink: _Sink) -> bool:
        return bool(self.sinks) and self.sinks[0] is sink


class _TurnView:
    """One connection's handle on a (possibly shared) turn (TASK-3274).

    Only the connection that owns the turn's input feeds text; the others
    receive the same audio. A stop or cancel from one connection detaches it
    and ends the stream only when no connection is left.
    """

    def __init__(self, synth: _TurnSynth, sink: _Sink) -> None:
        self.synth = synth
        self.sink = sink

    @property
    def turn_id(self) -> str:
        return self.synth.turn_id

    @property
    def defer_tts(self) -> bool:
        return self.synth.defer_tts

    @defer_tts.setter
    def defer_tts(self, value: bool) -> None:
        if self.synth.owns_input(self.sink):
            self.synth.defer_tts = value

    @property
    def started_at(self) -> float | None:
        return self.synth.started_at

    @started_at.setter
    def started_at(self, value: float | None) -> None:
        if self.synth.owns_input(self.sink):
            self.synth.started_at = value

    @property
    def text_closed(self) -> bool:
        return self.synth.text_closed

    @property
    def waiting_for_stream(self) -> bool:
        return self.synth.waiting_for_stream

    async def feed(self, text: str) -> None:
        if self.synth.owns_input(self.sink):
            await self.synth.feed(text)

    async def feed_scrubbed(self, text: str, offset: int | None = None) -> None:
        if self.synth.owns_input(self.sink):
            await self.synth.feed_scrubbed(text, offset)

    async def speak_aside(self, text: str) -> None:
        if self.synth.owns_input(self.sink):
            await self.synth.speak_aside(text)

    async def finish(self, fallback_text: str | None = None) -> None:
        if self.synth.owns_input(self.sink):
            await self.synth.finish(fallback_text)

    async def wait_drained(self) -> None:
        await self.synth.wait_drained()

    async def cancel(self) -> None:
        if self.synth.detach(self.sink):
            await self.synth.cancel()

    async def fail(self, exc: Exception) -> None:
        if self.synth.owns_input(self.sink):
            await self.synth.fail(exc)
        else:
            await self.cancel()


async def _send_json(websocket: WebSocket, lock: asyncio.Lock, payload: dict) -> None:
    async with lock:
        await websocket.send_text(json.dumps(payload))


def _stop_on_call_open(
    user_id: str,
    current: dict[str, Any],
    cancel_current: Callable[[], Coroutine[Any, Any, None]],
) -> Callable[[], None]:
    """TASK-3241: a call opening for this user stops the reply being read
    aloud right now, even one whose text is complete and only playing out.
    The call is the only speaker from then on. Returns the unsubscribe."""
    pending: set[asyncio.Task] = set()

    def _on_call_open() -> None:
        if current["synth"] is None:
            return
        task = asyncio.get_running_loop().create_task(cancel_current())
        pending.add(task)
        task.add_done_callback(pending.discard)

    return voice_sessions.on_call_open(user_id, _on_call_open)


@router.websocket("/v1/tts/chat/turns")
async def tts_chat_turns_route(websocket: WebSocket):
    await websocket.accept()

    bot_id = websocket.query_params.get("bot_id", "").strip()
    user_id = websocket.query_params.get("user_id", "").strip()
    voice = websocket.query_params.get("voice", "").strip()
    send_lock = asyncio.Lock()

    if not bot_id or not user_id or not voice:
        await _send_json(
            websocket,
            send_lock,
            {
                "type": "error",
                "fatal": True,
                "message": "bot_id, user_id and voice query params are required",
            },
        )
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
        return

    # Strict-resolve at connect: the client learns immediately whether this
    # voice can be served, and every turn pins to the same owning provider —
    # never a fallback voice mid-session.
    try:
        template, engine_voice = await select_voice_template(voice, strict=True)
    except VoiceUnavailableError as exc:
        await _send_json(
            websocket,
            send_lock,
            {
                "type": "error",
                "fatal": True,
                "retryable": exc.retryable,
                "message": exc.detail,
            },
        )
        logger.info(
            "chat TTS listener closed at connect: bot=%s voice=%s retryable=%s reason=%s",
            bot_id,
            voice,
            exc.retryable,
            exc.detail,
        )
        await websocket.close(code=status.WS_1011_INTERNAL_ERROR)
        return

    # Cached read; degrades to defaults if the DB is unreachable.
    chat_gain = get_store().get(PlaybackSettings).chat_output_gain

    # NOTE: "ready" is deliberately NOT sent here. The browser must not treat
    # voice as live until our llm-bawt event subscription is actually attached,
    # otherwise a turn fired immediately after connect publishes its events
    # before our consumer group exists and produces ZERO audio (silent). The
    # `ready` frame is now sent from `_sse_loop` once llm-bawt's "hello" arrives
    # — which (post-fix) is emitted only after the consumer group is created.

    # One continuous opus stream per connection; the browser decodes one
    # stream for the whole session across all turns.
    opus_writer = sphn.OpusStreamWriter(SAMPLE_RATE)
    seq_box = [0]
    # Mutable single-slot holder for the in-flight turn so the receive loop
    # (stop frames) and the SSE loop (turn lifecycle) can coordinate.
    current: dict[str, Any] = {"synth": None}

    async def _cancel_current() -> None:
        synth = current["synth"]
        current["synth"] = None
        if synth is not None:
            await synth.cancel()

    unsubscribe_call = _stop_on_call_open(user_id, current, _cancel_current)
    # TASK-3276: one page speaks each reply; its device is logged once here.
    headers = getattr(websocket, "headers", None)
    user_agent = headers.get("user-agent", "") if isinstance(headers, Mapping) else ""
    listener = _Listener(
        websocket,
        uuid.uuid4().hex[:8],
        automated="Headless" in user_agent,
        place=place_of(websocket),
        stage=_query_flag(websocket, "stage"),
        bot_id=bot_id,
    )
    if listener.stage:
        followed: set[str] = set()

        def _follow(slug: str) -> None:
            # Once per bot: the window reloads onto it and this socket closes.
            if slug in followed:
                return
            followed.add(slug)
            logger.info(
                "tts_turns: desktop listener %s follows %s", listener.label, slug
            )
            asyncio.get_running_loop().create_task(
                _send_json(websocket, send_lock, {"type": "follow", "bot_id": slug})
            )

        listener.follow = _follow
    remove_listener = _add_listener(user_id, bot_id, listener)
    logger.info(
        "tts_turns: listener %s open (bot=%s user=%s ua=%.80s)",
        listener.label,
        bot_id,
        user_id,
        # Test fakes have no headers.
        user_agent,
    )

    async def _sse_until_fatal(**kwargs: Any) -> None:
        # The SSE stream is the connection's lifeline: any exit — even a
        # clean EOF — must end the socket rather than leave it open and mute.
        await _sse_loop(**kwargs)
        raise _UpstreamEnded("llm-bawt event stream ended")

    def _attached() -> None:
        listener.attached = True
        listener.attached_at = time.time()

    async def _receive_until_gone() -> None:
        # Withdraw the moment the page is gone, not after the SSE task's
        # cleanup: a turn starting meanwhile must pick a page that can hear it.
        try:
            await _receive_loop(websocket, current, _cancel_current, listener, user_id)
        finally:
            remove_listener()

    async def _sse_until_gone(**kwargs: Any) -> None:
        try:
            await _sse_until_fatal(**kwargs)
        finally:
            remove_listener()

    fatal = False
    # TASK-3577: why each socket ended, so a reconnect loop names its cause.
    close_code: int | None = None
    try:
        async with asyncio.TaskGroup() as tg:
            tg.create_task(_receive_until_gone(), name="tts_turns.receive_loop")
            tg.create_task(
                _sse_until_gone(
                    on_attached=_attached,
                    websocket=websocket,
                    send_lock=send_lock,
                    bot_id=bot_id,
                    user_id=user_id,
                    voice=voice,
                    chat_gain=chat_gain,
                    template=template,
                    engine_voice=engine_voice,
                    opus_writer=opus_writer,
                    seq_box=seq_box,
                    current=current,
                    cancel_current=_cancel_current,
                ),
                name="tts_turns.sse_loop",
            )
    except* WebSocketDisconnect as eg:
        close_code = getattr(eg.exceptions[0], "code", None)
    except* Exception as eg:
        fatal = True
        for exc in eg.exceptions:
            logger.exception("tts_chat_turns connection error", exc_info=exc)
    finally:
        unsubscribe_call()
        remove_listener()
        await _cancel_current()
        if fatal:
            with contextlib.suppress(Exception):
                await _send_json(
                    websocket,
                    send_lock,
                    {
                        "type": "error",
                        "fatal": True,
                        # TASK-3250: the upstream dropped (a server restart,
                        # say), not the voice; the client just reconnects.
                        "reconnect": True,
                        "message": "Voice event stream lost; reconnect.",
                    },
                )
                await websocket.close(code=status.WS_1011_INTERNAL_ERROR)
        logger.info(
            "tts_chat_turns connection closed (listener=%s bot=%s user=%s "
            "voice=%s code=%s after %.0fs%s)",
            listener.label,
            bot_id,
            user_id,
            voice,
            "upstream" if fatal else close_code,
            time.monotonic() - listener.opened_at,
            " stage" if listener.stage else "",
        )


class _UpstreamEnded(Exception):
    """The llm-bawt event stream closed; the voice connection is over."""


async def _receive_loop(
    websocket: WebSocket,
    current: dict[str, Any],
    cancel_current: Callable[[], Coroutine[Any, Any, None]],
    listener: _Listener | None = None,
    user_id: str | None = None,
) -> None:
    while True:
        raw = await websocket.receive_text()
        try:
            msg = json.loads(raw)
        except json.JSONDecodeError:
            logger.warning("tts_turns: unparseable client frame: %.120s", raw)
            continue
        if msg.get("type") == "stop":
            # TASK-3492: a stop naming a turn cancels only that turn, so
            # skipping a reply the client already holds can't cut off the
            # next one this socket is synthesizing. No turn_id: older client.
            wanted = msg.get("turn_id")
            synth = current.get("synth")
            if wanted and (synth is None or getattr(synth, "turn_id", None) != wanted):
                logger.info(
                    "tts_turns: stop for %s ignored, not the current turn", wanted
                )
                continue
            logger.info("tts_turns: stop frame — cancelling current turn")
            # Local barge-in: kill the current turn's audio immediately. The
            # authoritative turn_complete(cancelled) will also arrive on the
            # SSE stream (the frontend fires /v1/chat/abort), which is a no-op
            # once the turn is already gone.
            if isinstance(synth, _TurnView):
                synth.synth.stopped = True
            await cancel_current()
        elif listener is not None and listener.note_frame(msg):
            if user_id is not None:
                _follow_page(user_id, listener, msg)
        else:
            logger.debug("tts_turns: ignoring client frame %.120s", raw)


async def _sse_loop(
    *,
    websocket: WebSocket,
    send_lock: asyncio.Lock,
    bot_id: str,
    user_id: str,
    voice: str,
    chat_gain: float,
    template: BaseTTSProvider,
    engine_voice: str,
    opus_writer: sphn.OpusStreamWriter,
    seq_box: list[int],
    current: dict[str, Any],
    cancel_current: Callable[[], Coroutine[Any, Any, None]],
    on_attached: Callable[[], None] | None = None,
) -> None:
    # Fresh consumer_id per connection → a brand-new consumer group that reads
    # only live events (no stale backlog). We additionally skip replayed=true
    # events below so we never synthesize old audio on any reconnect.
    consumer_id = f"tts-{uuid.uuid4().hex}"
    url = f"{LLM_SERVER}/v1/ws"
    params = {"bot_id": bot_id, "user_id": user_id, "consumer_id": consumer_id}

    # TASK-3562: events are handled one at a time, and a turn waits there for
    # the reply still being spoken. Reading ahead lets the page see the turns
    # waiting behind it ("turn_pending"), so its queue shows them; one that
    # ends up not spoken here is withdrawn ("turn_pending_end").
    inbox: asyncio.Queue[dict | None] = asyncio.Queue()
    announced: set[str] = set()
    # TASK-3855: read but not handled yet. One of these may already end the
    # reply that starts waiting for a speech stream.
    unhandled: collections.deque[dict] = collections.deque()
    checks: set[asyncio.Task] = set()

    async def _check_unhandled() -> None:
        for event in list(unhandled):
            await _end_wait(event, websocket, send_lock, current, cancel_current)

    def _on_wait() -> None:
        if unhandled:
            task = asyncio.create_task(_check_unhandled())
            checks.add(task)
            task.add_done_callback(checks.discard)

    current["on_wait"] = _on_wait

    async def _work() -> None:
        while (event := await inbox.get()) is not None:
            if unhandled and unhandled[0] is event:
                unhandled.popleft()
            await _handle_event(
                event,
                websocket=websocket,
                send_lock=send_lock,
                template=template,
                engine_voice=engine_voice,
                opus_writer=opus_writer,
                seq_box=seq_box,
                current=current,
                cancel_current=cancel_current,
                bot_id=bot_id,
                user_id=user_id,
            )
            turn_id = event.get("turn_id")
            if event.get("_type") == "turn_start" and turn_id in announced:
                announced.discard(turn_id)
                if _speaking_turn(current) != turn_id:
                    await _send_json(
                        websocket,
                        send_lock,
                        {"type": "turn_pending_end", "turn_id": turn_id},
                    )

    def _call_changed() -> None:
        inbox.put_nowait({"_type": _CALL_CHANGED})

    unsubscribe = (
        voice_sessions.on_call_open(user_id, _call_changed),
        voice_sessions.on_call_end(user_id, _call_changed),
    )
    reader = asyncio.current_task()
    worker = asyncio.create_task(_work(), name=f"tts_turns.events.{bot_id}")
    # A handler failure ends the loop at once, as it did when handled inline.
    reading = [True]
    worker.add_done_callback(
        lambda t: (
            reader.cancel()
            if reader and reading[0] and not t.cancelled() and t.exception()
            else None
        )
    )
    busy = lambda: current["synth"] is not None or not inbox.empty()  # noqa: E731

    timeout = httpx.Timeout(SSE_CONNECT_TIMEOUT_S, read=None)
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            async with client.stream("GET", url, params=params) as resp:
                resp.raise_for_status()
                event_name: str | None = None
                data_buf: list[str] = []
                ready_sent = False
                async for line in resp.aiter_lines():
                    if line == "":
                        # Blank line dispatches the accumulated SSE event.
                        if event_name == "event" and data_buf:
                            event = json.loads("\n".join(data_buf))
                            turn_id = event.get("turn_id")
                            if (
                                event.get("_type") == "turn_start"
                                and turn_id
                                and not event.get("replayed")
                                and event.get("speak") is not False
                                and not is_call_turn(event.get("trigger_message_id"))
                                and busy()
                            ):
                                announced.add(turn_id)
                                await _send_json(
                                    websocket,
                                    send_lock,
                                    {"type": "turn_pending", "turn_id": turn_id},
                                )
                            await _end_wait(
                                event, websocket, send_lock, current, cancel_current
                            )
                            unhandled.append(event)
                            inbox.put_nowait(event)
                        elif event_name == "hello" and not ready_sent:
                            # Subscription is now attached (llm-bawt creates the
                            # consumer group before emitting "hello"), so it is safe
                            # to tell the browser voice is live. Sending "ready"
                            # earlier would drop any turn fired before this point.
                            await _send_json(
                                websocket,
                                send_lock,
                                {"type": "ready", "voice": voice, "gain": chat_gain},
                            )
                            ready_sent = True
                            if on_attached is not None:
                                on_attached()
                        event_name = None
                        data_buf = []
                        continue
                    if line.startswith(":"):
                        continue  # ": ping" keepalive comment
                    if line.startswith("event:"):
                        event_name = line[len("event:") :].strip()
                    elif line.startswith("data:"):
                        data_buf.append(line[len("data:") :].lstrip())
        # The stream ended: the events already read are handled, as before.
        reading[0] = False
        inbox.put_nowait(None)
        await worker
    except BaseException:
        if worker.done() and not worker.cancelled() and worker.exception():
            if reading[0] and reader is not None:
                reader.uncancel()  # the cancel was only our wake-up
            raise worker.exception() from None  # type: ignore[misc]
        worker.cancel()
        with contextlib.suppress(asyncio.CancelledError, Exception):
            await worker
        raise
    finally:
        for stop in unsubscribe:
            stop()


def _speaking_turn(current: dict[str, Any]) -> str | None:
    """The turn this connection is speaking now, if any."""
    return getattr(current.get("synth"), "turn_id", None)


def _user_started(event: dict) -> bool:
    """Whether the user's own message started this turn (not a bot or the app)."""
    author = event.get("author")
    return isinstance(author, dict) and author.get("entity_type") == "user"


def _event_time(event: dict, key: str) -> float | None:
    value = event.get(key)
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value)


def _interrupts(event: dict, prior: _TurnSynth) -> bool:
    """Whether this turn's start cuts off the reply still being spoken.

    Only the user's own message interrupts, and only one sent after that
    reply's turn began (TASK-3163). A message queued before the reply began
    waits for it like a bot-started turn. A message without a sent time
    started as it was sent, so it interrupts.
    """
    if not _user_started(event):
        return False
    sent_at = _event_time(event, "trigger_sent_at")
    return sent_at is None or prior.started_at is None or sent_at >= prior.started_at


def _interrupts_here(event: dict, prior: Any) -> bool:
    return prior is not None and _interrupts(event, prior)


async def _end_wait(
    event: dict,
    websocket: WebSocket,
    send_lock: asyncio.Lock,
    current: dict[str, Any],
    cancel_current: Callable[[], Coroutine[Any, Any, None]],
) -> None:
    """Drop a reply still waiting for a speech stream once it is cancelled or
    the user sends something newer (TASK-3855).

    Events are handled one at a time and that wait holds them up, so the event
    that ends it has to be noticed as it is read.
    """
    synth = current["synth"]
    if synth is None or not synth.waiting_for_stream or event.get("replayed"):
        return
    etype, turn_id = event.get("_type"), event.get("turn_id")
    cancelled = (
        etype == "turn_complete"
        and turn_id == synth.turn_id
        and event.get("status") in ("cancelled", "aborted")
    )
    if not cancelled and not (
        etype == "turn_start" and turn_id != synth.turn_id and _interrupts(event, synth)
    ):
        return
    ended = synth.turn_id
    await cancel_current()
    await _send_json(
        websocket, send_lock, {"type": "done", "turn_id": ended, "cancelled": True}
    )


def _hold_for_call(user_id: str, bot_id: str, event: dict, began: float) -> None:
    trigger = event.get("trigger_message_id")
    released = released_at(trigger)
    hold(
        user_id,
        bot_id,
        HeldTurn(
            event,
            began if released is None else max(began, released),
            call_ref=trigger if is_call_turn(trigger) else None,
        ),
    )


async def _offer_held(
    held: HeldTurn,
    *,
    websocket: WebSocket,
    current: dict[str, Any],
    bot_id: str,
    user_id: str,
    **connection: Any,
) -> None:
    """Speak a reply an ended call left unspoken, if it is this page's to speak.

    With a call open again, that call gets it once it is written. Otherwise
    one page reads it aloud from its start as soon as it has text
    (TASK-3792).
    """
    if not held.free() or is_out_of_order(user_id, bot_id, held.position):
        return
    turn_id = held.turn_id
    text = call_handoff_text(held.complete) if held.complete is not None else ""
    if voice_sessions.call_open(user_id):
        if held.complete is None:
            return
        heard = held.synth is not None and held.synth.heard
        if not heard and voice_sessions.speak_in_call(
            user_id, bot_id, text[held.base or 0 :], held.position, turn_id
        ):
            held.hand_to_call()
            logger.info("tts_turns: %s handed to the call (bot=%s)", turn_id, bot_id)
        else:
            drop(user_id, bot_id, turn_id)
        return
    if websocket in held.takers or not (held.blocks or text):
        return
    listeners = _LISTENERS.get((user_id, bot_id)) or []
    chosen = _CHOSEN.get((user_id, bot_id, turn_id))
    if chosen and chosen[0] and chosen[0] not in listeners and not held.takers:
        del _CHOSEN[(user_id, bot_id, turn_id)]
    speaker, _why = _speaker_for_turn(
        user_id,
        bot_id,
        turn_id,
        held.start.get("trigger_message_id"),
        None,
        websocket,
    )
    me = next((item for item in listeners if item.ws is websocket), None)
    if (
        speaker is not None
        and speaker.ws is not websocket
        and not (me is not None and me.shows_avatar)
    ):
        return
    held.takers.append(websocket)
    logger.info("tts_turns: %s taken over from an ended call", turn_id)
    await _handle_event(
        {**held.start, "_joined": True},
        websocket=websocket,
        current=current,
        bot_id=bot_id,
        user_id=user_id,
        **connection,
    )
    view = current["synth"]
    if view is None or view.turn_id != turn_id:
        if voice_sessions.call_open(user_id):
            # A call opened while its voice was starting: that call speaks it.
            held.takers.remove(websocket)
            await _offer_held(
                held,
                websocket=websocket,
                current=current,
                bot_id=bot_id,
                user_id=user_id,
                **connection,
            )
        else:
            drop(user_id, bot_id, turn_id)  # failed, and the page was told
        return
    held.synth = view.synth
    view.defer_tts = True
    if view.synth.owns_input(view.sink):
        view.synth.speak_from(held.base)
    try:
        for offset, block in sorted(held.blocks.items()):
            await view.feed_scrubbed(block, offset)
        if held.complete is not None:
            await view.finish(text)
    except Exception as exc:  # noqa: BLE001 - reported like any input failure
        drop(user_id, bot_id, turn_id)  # a later call must not speak it
        await view.fail(exc)


async def _handle_event(
    event: dict,
    *,
    websocket: WebSocket,
    send_lock: asyncio.Lock,
    template: BaseTTSProvider,
    engine_voice: str,
    opus_writer: sphn.OpusStreamWriter,
    seq_box: list[int],
    current: dict[str, Any],
    cancel_current: Callable[[], Coroutine[Any, Any, None]],
    bot_id: str = "",
    user_id: str = "",
) -> None:
    # Never synthesize replayed (durable-group pending) events — that would
    # speak stale audio from before we connected.
    if event.get("replayed"):
        return

    etype = event.get("_type")
    turn_id = event.get("turn_id")

    # TASK-3792: replies left to a call are kept, and spoken here (or by the
    # next call) when that call ends without starting them.
    held = held_turn(user_id, bot_id, turn_id)
    if etype == "steer_lifecycle":
        message_id = event.get("message_id")
        if turn_id and event.get("state") == "started" and is_call_turn(message_id):
            # The call speaks the reply from here on.
            if held is None:
                start = _RUNNING.get((user_id, bot_id, turn_id)) or {
                    "_type": "turn_start",
                    "turn_id": turn_id,
                }
                began = _event_time(start, "ts") or time.time()
                held = hold(user_id, bot_id, HeldTurn(start, began, base=None))
            held.steered(str(message_id))
    elif etype == _CALL_CHANGED or (held is not None and etype != "turn_start"):
        if held is not None:
            held.note(event)
        if etype == "turn_complete" and event.get("status") in ("cancelled", "aborted"):
            drop(user_id, bot_id, str(turn_id))
        else:
            for turn in [held] if held is not None else held_turns(user_id, bot_id):
                await _offer_held(
                    turn,
                    websocket=websocket,
                    send_lock=send_lock,
                    template=template,
                    engine_voice=engine_voice,
                    opus_writer=opus_writer,
                    seq_box=seq_box,
                    current=current,
                    cancel_current=cancel_current,
                    bot_id=bot_id,
                    user_id=user_id,
                )
        if etype == _CALL_CHANGED:
            return

    # TASK-3241: a reply that began before the user's call opened stops at
    # its next event instead of speaking over the call (the route's call-open
    # listener stops one whose text is already complete).
    if (
        etype != "turn_start"
        and current["synth"] is not None
        and voice_sessions.call_open(user_id)
    ):
        await cancel_current()
        return

    # TASK-3364: this connection opened while a turn was already being
    # spoken (the voice changed, the page reloaded). Pick it up from here,
    # in this connection's voice, as if its turn_start had just arrived.
    if (
        etype in _JOIN_EVENTS
        and turn_id
        and (held is None or (held.takers and websocket not in held.takers))
        and current["synth"] is None
        and current.get("seen") != turn_id
        and bot_id
        and user_id
        and not voice_sessions.call_open(user_id)
    ):
        start = _RUNNING.get((user_id, bot_id, turn_id))
        if start is None and etype == "tts_delta":
            # TASK-3547: no open page saw this turn start (a long agent turn
            # begun before every page of this chat connected). Its speech
            # still reaches us; pick one page now, as for a turn nobody asked
            # for, and every page agrees through _CHOSEN.
            start = {"_type": "turn_start", "turn_id": turn_id, "tts_scrubbed": True}
            _note_running(user_id, bot_id, start)
            _speaker_for_turn(user_id, bot_id, turn_id, None, None, websocket)
        if start is not None and _may_join(user_id, bot_id, turn_id, websocket):
            await _handle_event(
                {**start, "_joined": True},
                websocket=websocket,
                send_lock=send_lock,
                template=template,
                engine_voice=engine_voice,
                opus_writer=opus_writer,
                seq_box=seq_box,
                current=current,
                cancel_current=cancel_current,
                bot_id=bot_id,
                user_id=user_id,
            )

    if etype == "turn_start":
        if not turn_id:
            return
        joined = bool(event.get("_joined"))
        # This connection has seen the turn start (it may still be waiting
        # for a speech slot); its deltas never start a midway join.
        current["seen"] = turn_id
        # TASK-3241: while the user is on a call, the call is the only
        # speaker. Reading other turns aloud too (a bot delivery's reply)
        # talked over the call's own reply; those stay text-only in chat.
        # Checked before the drain wait so nothing keeps playing either.
        if voice_sessions.call_open(user_id):
            await cancel_current()
            started_at = _event_time(event, "ts") or time.time()
            if _user_started(event):
                # TASK-3792: a message typed during the call also leaves
                # replies from before it unspoken.
                note_chat_moved_on(user_id, bot_id, started_at)
            # TASK-3473: the call speaks this reply itself: one it asked for as
            # it is written, any other once it's complete (see _offer_held).
            if bot_id and event.get("speak") is not False:
                _hold_for_call(user_id, bot_id, event, started_at)
            return
        if (
            not joined
            and bot_id
            and event.get("speak") is not False
            and (held or released_at(event.get("trigger_message_id")) is not None)
        ):
            # TASK-3792: asked for in a call that already ended. Its first
            # text decides who speaks it, as the user may be calling again.
            _hold_for_call(
                user_id, bot_id, event, _event_time(event, "ts") or time.time()
            )
            return
        if bot_id and user_id and not joined:
            _note_running(user_id, bot_id, event)
        # TASK-3276: every page with this chat open gets the turn, but only
        # one reads it aloud: the one that sent the message, else the one with
        # the latest input. The others show it with the normal Read aloud.
        speaker, _why = (
            (None, "joined")
            if joined
            else _speaker_for_turn(
                user_id,
                bot_id,
                turn_id,
                event.get("trigger_message_id"),
                _event_time(event, "ts"),
                websocket,
            )
        )
        me = next(
            (
                item
                for item in _LISTENERS.get((user_id, bot_id)) or []
                if item.ws is websocket
            ),
            None,
        )
        if (
            speaker is not None
            and speaker.ws is not websocket
            and not _speaks_beside(me, speaker)
        ):
            for item in _LISTENERS.get((user_id, bot_id)) or []:
                if item.ws is websocket:
                    item.declined.append(turn_id)
            # The user's own new message still stops reading here (barge-in).
            if _interrupts_here(event, current["synth"]):
                await cancel_current()
            return
        # TASK-2964: a reply still being spoken finishes before a turn the
        # user didn't start (another bot's delivery, a continuation). Its text
        # is complete, so this only waits out its paced drain; a stop frame
        # still cancels it. The user's own message interrupts only a reply
        # that began before it was sent (TASK-3163).
        prior = current["synth"]
        if prior is not None and prior.text_closed and not _interrupts(event, prior):
            await prior.wait_drained()
        # Supersede any still-open turn (barge-in / reap). Sequential turns
        # keep the shared opus stream coherent.
        await cancel_current()
        # TASK-2950: status replies (a bare /new's reset receipt) are not
        # spoken. Without a synth, this turn's deltas and completion no-op.
        if event.get("speak") is False:
            return
        # TASK-2964: a live call already speaks the turns it started itself.
        if is_call_turn(event.get("trigger_message_id")):
            return

        def _clear_if_current(s: _TurnSynth) -> None:
            held = current["synth"]
            if held is s or getattr(held, "synth", None) is s:
                current["synth"] = None

        # TASK-3274: this chat open on another device or window already
        # speaks this turn. Listen to that stream instead of opening a second
        # Moshi stream, which used up the server and dropped other replies.
        key = _shared_key(user_id, bot_id, turn_id, engine_voice)
        shared = _SHARED.get(key) if bot_id and user_id else None
        if shared is not None:
            sink = _Sink(
                websocket,
                send_lock,
                opus_writer,
                seq_box,
                _clear_if_current,
                current.get("on_wait"),
            )
            shared.attach(sink)
            current["synth"] = _TurnView(shared, sink)
            await _send_json(
                websocket, send_lock, {"type": "turn_start", "turn_id": turn_id}
            )
            return

        # TASK-1678: chosen once per turn, so a reply never changes voice
        # midway; a sleeping Moshi's Pocket stand-in speaks this turn only.
        turn_template, turn_voice = await reply_voice(template, engine_voice)
        # TASK-1115: keep this reply for replay. The owner is this
        # connection's subscriber, never the event body.
        recorder = (
            ResponseRecorder(
                turn_id=turn_id,
                bot_id=bot_id,
                user_id=user_id,
                session_id=event.get("session_id"),
                assistant_message_id=event.get("assistant_message_id"),
            )
            if bot_id and user_id
            else None
        )
        synth = _TurnSynth(
            websocket=websocket,
            send_lock=send_lock,
            turn_id=turn_id,
            template=turn_template,
            engine_voice=turn_voice,
            opus_writer=opus_writer,
            seq_box=seq_box,
            on_done=_clear_if_current,
            recorder=recorder,
        )
        synth.sinks[0].on_wait = current.get("on_wait")
        view = _TurnView(synth, synth.sinks[0])
        if bot_id and user_id:
            synth.registry_key = key
            _SHARED[key] = synth
        try:
            await synth.start()
        except Exception as exc:  # noqa: BLE001
            logger.warning("tts_turns: failed to open session for %s: %r", turn_id, exc)
            if _SHARED.get(key) is synth:
                del _SHARED[key]
            # Everyone who joined while it waited for a slot hears why too.
            for sink in list(synth.sinks):
                with contextlib.suppress(Exception):
                    await _send_json(
                        sink.ws,
                        sink.lock,
                        {
                            "type": "error",
                            "turn_id": turn_id,
                            "message": _speech_error_message(exc),
                        },
                    )
            return
        # TASK-3241: a call admitted while this turn's voice or session was
        # starting owns the speaker now; drop the turn before publishing it.
        if voice_sessions.call_open(user_id):
            await synth.cancel()
            return
        # Every speakable turn uses the scrubbed tts_delta block stream
        # instead of raw markdown text_delta.
        synth.defer_tts = bool(event.get("tts_scrubbed"))
        synth.started_at = _event_time(event, "ts")
        if joined:
            synth.join_midway()
        current["synth"] = view
        await _send_json(
            websocket, send_lock, {"type": "turn_start", "turn_id": turn_id}
        )

    elif etype == "text_delta":
        synth = current["synth"]
        delta = event.get("delta") or ""
        # Scrubbed turns never feed raw text_delta to the speech provider;
        # it carries markdown for the visual stream only.
        if (
            synth is not None
            and synth.turn_id == turn_id
            and delta
            and not synth.defer_tts
            and not synth.text_closed
        ):
            try:
                await synth.feed(delta)
            except Exception as exc:
                await synth.fail(exc)

    elif etype == "tts_delta":
        # Scrubbed block-boundary audio counterpart to visual text_delta.
        synth = current["synth"]
        delta = event.get("delta") or ""
        if synth is not None and synth.turn_id == turn_id and delta and synth.defer_tts:
            try:
                await synth.feed_scrubbed(delta, event.get("tts_offset"))
            except Exception as exc:
                await synth.fail(exc)

    elif etype == "tool_await_result":
        # TASK-3251: a question form is read aloud like the reply around it,
        # so a listening user hears it instead of having to read the picker.
        synth = current["synth"]
        if (
            synth is not None
            and synth.turn_id == turn_id
            and event.get("tool_name") == QUESTION_TOOL
        ):
            spoken = spoken_question(event.get("arguments"))
            logger.debug(
                "Chat voice speaks question %s: %s", event.get("tool_use_id"), spoken
            )
            try:
                await synth.speak_aside(spoken)
            except Exception as exc:
                await synth.fail(exc)

    elif etype == "steer_lifecycle":
        # TASK-2997: a call utterance steered into a turn chat voice is
        # already speaking (say, another bot's delivery). From here on the
        # call speaks the reply itself; speaking it here too played it twice.
        # Close this turn's text so what was said before the steer plays out,
        # and later deltas and turn_complete become no-ops.
        synth = current["synth"]
        if (
            synth is not None
            and synth.turn_id == turn_id
            and event.get("state") == "started"
            and is_call_turn(event.get("message_id"))
        ):
            try:
                await synth.finish()
            except Exception as exc:
                await synth.fail(exc)

    elif etype == "turn_complete":
        if turn_id:
            _RUNNING.pop((user_id, bot_id, turn_id), None)
        synth = current["synth"]
        if synth is None or synth.turn_id != turn_id:
            return
        st = event.get("status")
        if st in ("cancelled", "aborted"):
            await cancel_current()
            # TASK-3788: a quiet turn may still speak, so the page can't infer
            # its end from silence; say so when a turn ends without its drain.
            await _send_json(
                websocket,
                send_lock,
                {"type": "done", "turn_id": turn_id, "cancelled": True},
            )
        else:
            # Repair any missing scrubbed suffix, not just zero-delta turns.
            # ok / timeout: send EOS but DON'T block on the drain and DON'T clear
            # `current` yet — the synth keeps draining paced audio and stays the
            # current turn (so `stop` during playback can still cancel it). It
            # clears itself via _on_done when the drain truly finishes.
            try:
                await synth.finish(event.get("tts_text") if synth.defer_tts else None)
            except Exception as exc:
                await synth.fail(exc)


__all__ = ["router"]
