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
  {"type": "turn_pending", "turn_id": "..."}              # waits its turn
  {"type": "turn_pending_end", "turn_id": "..."}          # won't be spoken here
  {"type": "turn_start", "turn_id": "..."}
  {"type": "audio", "turn_id": "...", "seq": <int>, "t": <turn audio s>, "delta": "<base64 opus>"}
  {"type": "word", "turn_id": "...", "text": "...", "at": <turn audio s>}
  {"type": "done", "turn_id": "..."}
  {"type": "error", "turn_id": "...", "message": "..."}   # that turn skipped
  {"type": "error", "fatal": true, "message": "..."}      # connection over

Transport note: audio flows through ONE continuous ``OpusOutput`` per
connection (like the old endpoint), so the browser decodes a single opus
stream across all turns. Turns are strictly sequential — a turn's audio is
fully drained before the next turn's begins — so frames never interleave.
"""

from __future__ import annotations

import asyncio
import collections
import contextlib
import dataclasses
import json
import logging
import time
import uuid
from collections.abc import Callable, Mapping
from typing import Any

import httpx
from fastapi import APIRouter, WebSocket, WebSocketDisconnect, status

from bawthub.constants import LLM_SERVER
from bawthub.llm_client import client
from bawthub.page_place import place_of
from bawthub.tts.base_provider import BaseTTSProvider
from bawthub.tts.call_turns import (
    is_call_turn,
    is_out_of_order,
    note_chat_moved_on,
    released_at,
)
from bawthub.tts.chat_turn import (
    SHARED,
    Sink,
    TurnSynth,
    TurnView,
    shared_key,
    speech_error_message,
)
from bawthub.tts.held_turns import (
    HeldTurn,
    Position,
    call_handoff_text,
    cut_held,
    drop,
    ends_bubble,
    event_position,
    held_turn,
    held_turns,
    hold,
)
from bawthub.tts.opus_output import OpusOutput
from bawthub.tts.question_speech import QUESTION_TOOL, spoken_question
from bawthub.tts.response_audio import ResponseRecorder
from bawthub.tts.settings import PlaybackSettings, get_store
from bawthub.tts.speaker_choice import (
    CHOSEN,
    LISTENERS,
    RUNNING,
    Listener,
    add_listener,
    asked_away_from_call,
    follow_page,
    may_join,
    note_running,
    page_has_turn,
    speaker_for_turn,
    speaks_beside,
)
from bawthub.tts.standin import reply_voice
from bawthub.tts.utterance import (
    VoiceUnavailableError,
    select_voice_template,
)
from bawthub.tts.voice_speed import asked_speech_rate
from bawthub.voice_sessions import voice_sessions

logger = logging.getLogger(__name__)

router = APIRouter()

# How long to wait for llm-bawt's SSE endpoint on connect before giving up.
SSE_CONNECT_TIMEOUT_S = 10.0

# Put in a connection's event queue when one of the user's calls opens or ends.
_CALL_CHANGED = "_call_changed"
# And when the reply being spoken here is over.
_SPEECH_ENDED = "_speech_ended"

# Events carrying a running turn's text; one can start a midway join.
_JOIN_EVENTS = frozenset({"text_delta", "tts_delta", "tool_await_result"})


async def _send_json(websocket: WebSocket, lock: asyncio.Lock, payload: dict) -> None:
    async with lock:
        await websocket.send_text(json.dumps(payload))


@dataclasses.dataclass(eq=False)
class Connection:
    """One page's voice connection and the reply it is speaking."""

    websocket: WebSocket
    template: BaseTTSProvider
    engine_voice: str
    # One continuous opus stream per connection; the browser decodes one
    # stream for the whole session across all turns.
    opus_writer: OpusOutput
    bot_id: str = ""
    user_id: str = ""
    send_lock: asyncio.Lock = dataclasses.field(default_factory=asyncio.Lock)
    seq_box: list[int] = dataclasses.field(default_factory=lambda: [0])
    # The reply being spoken. The receive loop (stop frames) and the event
    # loop (turn lifecycle) both act on it.
    speaking: TurnView | None = None
    # The last turn this connection saw start (it may still be waiting for a
    # speech slot); its deltas never start a midway join.
    seen: str | None = None
    # Called when a reply here starts waiting for a speech stream.
    on_wait: Callable[[], None] | None = None
    # Called when the reply being spoken here is over.
    on_idle: Callable[[], None] | None = None
    # Events read but not handled yet, oldest first. One of these may already
    # end the reply that starts waiting for a speech stream (TASK-3855).
    unhandled: collections.deque[dict] = dataclasses.field(
        default_factory=collections.deque
    )
    # TASK-4131: the user's messages that wait for a turn of their own.
    queued_messages: set[str] = dataclasses.field(default_factory=set)
    # Turns the user didn't ask for that wait for those answers: each one's
    # events so far, by turn id, oldest first.
    waiting_turns: dict[str, list[dict]] = dataclasses.field(default_factory=dict)
    # TASK-4930: the user's messages that already stopped what came before them.
    cut_for: collections.deque[str] = dataclasses.field(
        default_factory=lambda: collections.deque(maxlen=64)
    )
    # Where the latest of them stands in the event stream.
    cut_at: Position = (0.0, 0)
    cuts: int = 0
    # TASK-4440: no page behind it; it only hands turns to a call.
    for_call: bool = False
    # TASK-4523: the bot's own speed; None follows the voice's.
    speech_rate: float | None = None

    @property
    def answer_first(self) -> bool:
        """Whether a message the user already sent is still to be answered."""
        return bool(self.queued_messages) or any(
            event.get("_type") == "turn_start"
            and event.get("turn_id")
            and not event.get("replayed")
            and event.get("speak") is not False
            and _user_started(event)
            for event in self.unhandled
        )

    async def send(self, payload: dict) -> None:
        if not self.for_call:
            await _send_json(self.websocket, self.send_lock, payload)

    async def cancel_current(self) -> None:
        turn, self.speaking = self.speaking, None
        if turn is not None:
            await turn.cancel()

    async def cut_older(self, message_id: str, at: Position) -> None:
        """The user sent a message: nothing written before it is read any more.

        What a turn still at work writes from here on is, as if the page joined
        it midway (TASK-4930). ``at`` is the event that says the message was
        accepted, so one that is refused cuts nothing. Later events name the same
        message; only the first one cuts, so nothing written after it is lost.
        """
        if message_id:
            if message_id in self.cut_for:
                return
            self.cut_for.append(message_id)
        self.cuts += 1
        self.cut_at = max(self.cut_at, at)
        waiting, self.waiting_turns = list(self.waiting_turns), {}
        cut_held(self.user_id, self.bot_id, message_id, at)
        self.seen = None
        turn, self.speaking = self.speaking, None
        if turn is not None:
            # For every page that hears it: each gets the message too.
            await turn.synth.cancel()
        for turn_id in waiting:
            await self.send({"type": "turn_pending_end", "turn_id": turn_id})
        await self.send({"type": "cut"})

    def clear(self, synth: TurnSynth) -> None:
        """``synth`` is done; forget it if it is still the one speaking."""
        if self.speaking is not None and self.speaking.synth is synth:
            self.speaking = None
        if self.on_idle is not None:
            self.on_idle()

    @property
    def listener(self) -> Listener | None:
        """This page among those listening to the bot."""
        return next(
            (
                item
                for item in LISTENERS.get((self.user_id, self.bot_id)) or []
                if item.ws is self.websocket
            ),
            None,
        )


def _query_flag(websocket: Any, name: str) -> bool:
    params = getattr(websocket, "query_params", None)
    return isinstance(params, Mapping) and params.get(name) == "1"


def _left_to_call(
    conn: Connection, turn_id: Any, trigger: Any, started_at: float | None = None
) -> bool:
    """Whether an open call keeps this turn from being read aloud here.

    While the user is on a call, the call is the only speaker (TASK-3241),
    except that a reply to a message sent from a page away from that call is
    read there, not in the call (TASK-4731). A turn already held for the call
    stays the call's.
    """
    user_id, bot_id = conn.user_id, conn.bot_id
    return voice_sessions.call_open(user_id) and (
        held_turn(user_id, bot_id, turn_id) is not None
        or not asked_away_from_call(user_id, bot_id, trigger, started_at)
    )


def _speaking_left_to_call(conn: Connection) -> bool:
    """Whether a call silences the reply being read aloud here."""
    view = conn.speaking
    return view is not None and _left_to_call(conn, view.turn_id, view.synth.trigger)


def _stop_on_call_open(conn: Connection) -> Callable[[], None]:
    """TASK-3241: a call opening for this user stops the reply being read
    aloud right now, even one whose text is complete and only playing out,
    unless it goes on beside the call (``_left_to_call``). Returns the
    unsubscribe."""
    pending: set[asyncio.Task] = set()

    def _on_call_open() -> None:
        if not _speaking_left_to_call(conn):
            return
        task = asyncio.get_running_loop().create_task(conn.cancel_current())
        pending.add(task)
        task.add_done_callback(pending.discard)

    return voice_sessions.on_call_open(conn.user_id, _on_call_open)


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

    conn = Connection(
        websocket,
        template,
        engine_voice,
        OpusOutput(),
        bot_id,
        user_id,
        send_lock,
        speech_rate=asked_speech_rate(websocket),
    )
    unsubscribe_call = _stop_on_call_open(conn)
    # TASK-3276: one page speaks each reply; its device is logged once here.
    headers = getattr(websocket, "headers", None)
    user_agent = headers.get("user-agent", "") if isinstance(headers, Mapping) else ""
    listener = Listener(
        websocket,
        uuid.uuid4().hex[:8],
        automated="Headless" in user_agent,
        place=place_of(websocket),
        stage=_query_flag(websocket, "stage"),
        bot_id=bot_id,
    )
    remove_listener = add_listener(user_id, bot_id, listener)
    logger.info(
        "tts_turns: listener %s open (bot=%s user=%s ua=%.80s)",
        listener.label,
        bot_id,
        user_id,
        # Test fakes have no headers.
        user_agent,
    )

    async def _sse_until_fatal() -> None:
        # The SSE stream is the connection's lifeline: any exit — even a
        # clean EOF — must end the socket rather than leave it open and mute.
        await _sse_loop(conn, voice=voice, chat_gain=chat_gain, on_attached=_attached)
        raise _UpstreamEnded("llm-bawt event stream ended")

    def _attached() -> None:
        listener.attached = True
        listener.attached_at = time.time()

    async def _receive_until_gone() -> None:
        # Withdraw the moment the page is gone, not after the SSE task's
        # cleanup: a turn starting meanwhile must pick a page that can hear it.
        try:
            await _receive_loop(conn, listener)
        finally:
            remove_listener()

    async def _sse_until_gone() -> None:
        try:
            await _sse_until_fatal()
        finally:
            remove_listener()

    fatal = False
    # TASK-3577: why each socket ended, so a reconnect loop names its cause.
    close_code: int | None = None
    try:
        async with asyncio.TaskGroup() as tg:
            tg.create_task(_receive_until_gone(), name="tts_turns.receive_loop")
            tg.create_task(_sse_until_gone(), name="tts_turns.sse_loop")
    except* WebSocketDisconnect as eg:
        close_code = getattr(eg.exceptions[0], "code", None)
    except* Exception as eg:
        fatal = True
        for exc in eg.exceptions:
            logger.exception("tts_chat_turns connection error", exc_info=exc)
    finally:
        unsubscribe_call()
        remove_listener()
        await conn.cancel_current()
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


async def _receive_loop(conn: Connection, listener: Listener | None = None) -> None:
    while True:
        raw = await conn.websocket.receive_text()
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
            turn = conn.speaking
            if wanted and (turn is None or turn.turn_id != wanted):
                logger.info(
                    "tts_turns: stop for %s ignored, not the current turn", wanted
                )
                continue
            logger.info("tts_turns: stop frame — cancelling current turn")
            # Local barge-in: kill the current turn's audio immediately. The
            # authoritative turn_complete(cancelled) will also arrive on the
            # SSE stream (the frontend fires /v1/chat/abort), which is a no-op
            # once the turn is already gone.
            if turn is not None:
                turn.synth.stopped = True
            await conn.cancel_current()
        elif listener is not None and listener.note_frame(msg):
            follow_page(conn.user_id, listener, msg)
        else:
            logger.debug("tts_turns: ignoring client frame %.120s", raw)


async def _sse_loop(
    conn: Connection,
    *,
    voice: str,
    chat_gain: float,
    on_attached: Callable[[], None] | None = None,
) -> None:
    # Fresh consumer_id per connection → a brand-new consumer group that reads
    # only live events (no stale backlog). We additionally skip replayed=true
    # events below so we never synthesize old audio on any reconnect.
    consumer_id = f"tts-{uuid.uuid4().hex}"
    url = f"{LLM_SERVER}/v1/ws"
    params = {
        "bot_id": conn.bot_id,
        "user_id": conn.user_id,
        "consumer_id": consumer_id,
    }

    # TASK-3562: events are handled one at a time, and a turn waits there for
    # the reply still being spoken. Reading ahead lets the page see the turns
    # waiting behind it ("turn_pending"), so its queue shows them; one that
    # ends up not spoken here is withdrawn ("turn_pending_end").
    inbox: asyncio.Queue[dict | None] = asyncio.Queue()
    announced: set[str] = set()
    unhandled = conn.unhandled
    checks: set[asyncio.Task] = set()

    async def _check_unhandled() -> None:
        for event in list(unhandled):
            await _end_wait(event, conn)

    def _on_wait() -> None:
        if unhandled:
            task = asyncio.create_task(_check_unhandled())
            checks.add(task)
            task.add_done_callback(checks.discard)

    conn.on_wait = _on_wait
    conn.on_idle = lambda: inbox.put_nowait({"_type": _SPEECH_ENDED})

    async def _work() -> None:
        while (event := await inbox.get()) is not None:
            if unhandled and unhandled[0] is event:
                unhandled.popleft()
            await _handle_event(event, conn)
            turn_id = event.get("turn_id")
            if event.get("_type") == "turn_start" and turn_id in announced:
                announced.discard(turn_id)
                if turn_id not in conn.waiting_turns and (
                    conn.speaking is None or conn.speaking.turn_id != turn_id
                ):
                    await conn.send({"type": "turn_pending_end", "turn_id": turn_id})
            await _speak_waiting(conn)

    def _call_changed() -> None:
        inbox.put_nowait({"_type": _CALL_CHANGED})

    unsubscribe = (
        voice_sessions.on_call_open(conn.user_id, _call_changed),
        voice_sessions.on_call_end(conn.user_id, _call_changed),
    )
    if voice_sessions.call_open(conn.user_id):
        # TASK-4301: after a network loss the call can be back before its page,
        # which then missed the word about a reply left for it to pass on.
        _call_changed()
    reader = asyncio.current_task()
    worker = asyncio.create_task(_work(), name=f"tts_turns.events.{conn.bot_id}")
    # A handler failure ends the loop at once, as it did when handled inline.
    reading = [True]
    worker.add_done_callback(
        lambda t: (
            reader.cancel()
            if reader and reading[0] and not t.cancelled() and t.exception()
            else None
        )
    )
    busy = lambda: conn.speaking is not None or not inbox.empty()  # noqa: E731

    timeout = httpx.Timeout(SSE_CONNECT_TIMEOUT_S, read=None)
    try:
        async with client(timeout) as http:
            async with http.stream("GET", url, params=params) as resp:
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
                                await conn.send(
                                    {"type": "turn_pending", "turn_id": turn_id}
                                )
                            at = event_position(event)
                            for message_id in _sent_messages(event, conn):
                                await conn.cut_older(message_id, at)
                            unhandled.append(event)
                            _note_message(event, conn)
                            await _end_wait(event, conn)
                            inbox.put_nowait(event)
                        elif event_name == "hello" and not ready_sent:
                            # Subscription is now attached (llm-bawt creates the
                            # consumer group before emitting "hello"), so it is safe
                            # to tell the browser voice is live. Sending "ready"
                            # earlier would drop any turn fired before this point.
                            await conn.send(
                                {"type": "ready", "voice": voice, "gain": chat_gain}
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


async def follow_events(conn: Connection) -> None:
    """Read the bot's events for a call, until the stream ends (TASK-4440)."""
    await _sse_loop(conn, voice="", chat_gain=1.0)


def _user_started(event: dict) -> bool:
    """Whether the user's own message started this turn (not a bot or the app)."""
    author = event.get("author")
    return isinstance(author, dict) and author.get("entity_type") == "user"


def _event_time(event: dict, key: str) -> float | None:
    value = event.get(key)
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value)


def _sent_messages(event: dict, conn: Connection) -> list[str]:
    """The user's messages this event says were sent ("" for one without an id).

    A turn's start names one too. It was sent before the reply being spoken
    when its sent time says so (TASK-3163); then nothing here is older than it.
    """
    if event.get("replayed"):
        return []
    etype = event.get("_type")
    if etype == "inter_bot_delivery" and event.get("ordinary_chat"):
        if event.get("status") != "QUEUED":
            return []
        joined = (event.get("joined") or {}).get("message_ids") or []
        ids = [event.get("user_message_id"), *joined]
    elif etype == "steer_message" and _user_started(event):
        ids = [event.get("joined_message_id") or event.get("message_id")]
    elif etype == "turn_start" and event.get("turn_id") and _user_started(event):
        prior, sent_at = conn.speaking, _event_time(event, "trigger_sent_at")
        if (
            prior is not None
            and sent_at is not None
            and prior.started_at is not None
            and sent_at < prior.started_at
        ):
            return []
        return [str(event.get("trigger_message_id") or "")]
    else:
        return []
    return [
        message_id for message_id in ids if isinstance(message_id, str) and message_id
    ]


def _note_message(event: dict, conn: Connection) -> None:
    """Keep track of the user's messages that wait for a turn (TASK-4131)."""
    if event.get("replayed"):
        return
    etype = event.get("_type")
    if etype == "inter_bot_delivery" and event.get("ordinary_chat"):
        message_id, state = event.get("user_message_id"), event.get("status")
        if message_id and state == "QUEUED":
            conn.queued_messages.add(message_id)
        elif state != "DISPATCHING":  # joins the running turn, or is over
            conn.queued_messages.discard(message_id)
    elif etype == "turn_start":
        conn.queued_messages.discard(event.get("trigger_message_id"))
    elif etype == "steer_lifecycle" and event.get("state") == "started":
        conn.queued_messages.discard(event.get("message_id"))


async def _speak_waiting(conn: Connection) -> None:
    """Speak the oldest waiting turn once the user's answers are done."""
    while (
        conn.waiting_turns
        and conn.speaking is None
        and not conn.answer_first
        and not voice_sessions.call_open(conn.user_id)
    ):
        turn_id = next(iter(conn.waiting_turns))
        for event in conn.waiting_turns.pop(turn_id):
            await _handle_event({**event, "_waited": True}, conn)
        if turn_id not in conn.waiting_turns and (
            conn.speaking is None or conn.speaking.turn_id != turn_id
        ):
            await conn.send({"type": "turn_pending_end", "turn_id": turn_id})


async def _drop_waiting(conn: Connection) -> None:
    """A call opened: what waits stays in the chat, unread."""
    dropped, conn.waiting_turns = list(conn.waiting_turns), {}
    for turn_id in dropped:
        await conn.send({"type": "turn_pending_end", "turn_id": turn_id})


async def _end_wait(event: dict, conn: Connection) -> None:
    """Stop the reply being spoken once it is cancelled while it waits for a
    speech stream (TASK-3855).

    Events are handled one at a time and that wait holds them up, so the event
    that ends it has to be noticed as it is read.
    """
    synth = conn.speaking
    if (
        synth is not None
        and not event.get("replayed")
        and synth.waiting_for_stream
        and event.get("_type") == "turn_complete"
        and event.get("turn_id") == synth.turn_id
        and event.get("status") in ("cancelled", "aborted")
    ):
        await conn.cancel_current()
        await conn.send({"type": "done", "turn_id": synth.turn_id, "cancelled": True})


def _hold_for_call(user_id: str, bot_id: str, event: dict, began: float) -> None:
    trigger = event.get("trigger_message_id")
    released = released_at(trigger)
    in_call = is_call_turn(trigger)
    hold(
        user_id,
        bot_id,
        HeldTurn(
            event,
            began if released is None else max(began, released),
            call_ref=trigger if in_call else None,
            asked=in_call or released is not None,
        ),
    )


def _behind(held: HeldTurn, conn: Connection) -> bool:
    """Whether the chat moved on past this reply for good.

    A call gets every reply that finished during it and decides by what the
    caller has heard; it never brings back one left from before it opened.
    """
    if not is_out_of_order(conn.user_id, conn.bot_id, held.position):
        return False
    opened = voice_sessions.in_call_since(conn.user_id, conn.bot_id)
    return opened is None or (
        held.completed_at is not None and held.completed_at < opened
    )


def _asked_for(held: HeldTurn) -> bool:
    """Whether this turn answers the user, not only another bot or the app."""
    return held.asked or _user_started(held.start) or bool(held.joined)


async def _offer_held(held: HeldTurn, conn: Connection) -> None:
    """Speak a reply a call left unspoken, if it is this page's to speak.

    An open call gets each bubble as soon as it is finished (TASK-4963).
    Otherwise one page reads it aloud from its start as soon as it has text
    (TASK-3792).
    """
    websocket, bot_id, user_id = conn.websocket, conn.bot_id, conn.user_id
    if not held.free() or _behind(held, conn):
        return
    turn_id = held.turn_id
    text = call_handoff_text(held.complete) if held.complete is not None else ""
    if voice_sessions.call_open(user_id):
        heard = held.synth is not None and held.synth.heard
        ready = held.for_call()
        ref, position = held.next_for_call()
        if not heard and voice_sessions.speak_in_call(
            user_id, bot_id, ready, position, ref, unasked=not _asked_for(held)
        ):
            held.hand_to_call()
            logger.info("tts_turns: %s handed to the call (bot=%s)", ref, bot_id)
        elif held.complete is not None and (ready.strip() or not held.handed):
            # What a call was given may still come back when it ends.
            drop(user_id, bot_id, turn_id)
        return
    unspoken = text[held.base or 0 :] if held.complete else held.unspoken_text()
    if conn.for_call or websocket in held.takers or not unspoken.strip():
        return
    listeners = LISTENERS.get((user_id, bot_id)) or []
    chosen = CHOSEN.get((user_id, bot_id, turn_id))
    if chosen and chosen[0] and chosen[0] not in listeners and not held.takers:
        del CHOSEN[(user_id, bot_id, turn_id)]
    speaker, _why = speaker_for_turn(
        user_id,
        bot_id,
        turn_id,
        held.start.get("trigger_message_id"),
        None,
        websocket,
    )
    me = conn.listener
    if (
        speaker is not None
        and speaker.ws is not websocket
        and not (me is not None and me.shows_avatar)
    ):
        return
    held.takers.append(websocket)
    logger.info("tts_turns: %s taken over from an ended call", turn_id)
    await _start_turn({**held.start, "_joined": True}, conn)
    view = conn.speaking
    if view is None or view.turn_id != turn_id:
        if voice_sessions.call_open(user_id):
            # A call opened while its voice was starting: that call speaks it.
            held.takers.remove(websocket)
            await _offer_held(held, conn)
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
        elif held.bubble_over:
            await view.end_bubble()
    except Exception as exc:  # noqa: BLE001 - reported like any input failure
        drop(user_id, bot_id, turn_id)  # a later call must not speak it
        await view.fail(exc)


def _give_to_asking_page(conn: Connection, turn_id: str, message_id: Any) -> None:
    """A message sent away from an open call joined a turn left to that call:
    from its next text on, the page that sent it reads it aloud (TASK-4731)."""
    user_id, bot_id = conn.user_id, conn.bot_id
    if not voice_sessions.call_open(user_id) or not asked_away_from_call(
        user_id, bot_id, message_id
    ):
        return
    key = (user_id, bot_id, turn_id)
    held = held_turn(user_id, bot_id, turn_id)
    if held is not None and held.call_ref is not None:
        return  # the call is answering its own message in it
    start = RUNNING.get(key) or (
        held.start if held else {"_type": "turn_start", "turn_id": turn_id}
    )
    if held is not None or not asked_away_from_call(
        user_id, bot_id, start.get("trigger_message_id")
    ):
        note_running(
            user_id,
            bot_id,
            {**start, "tts_scrubbed": True, "trigger_message_id": message_id},
        )
        drop(user_id, bot_id, turn_id)
        CHOSEN.pop(key, None)
        speaker_for_turn(user_id, bot_id, turn_id, message_id)
    speaker = CHOSEN.get(key, (None, ""))[0]
    if (
        RUNNING[key].get("trigger_message_id") == message_id
        and conn.speaking is None
        and speaker is not None
        and (speaker.ws is conn.websocket or speaks_beside(conn.listener, speaker))
    ):
        conn.seen = None  # so its next text starts it here


async def _start_turn(event: dict, conn: Connection) -> None:
    """Speak a turn that starts, or that this page joins midway (``_joined``)."""
    websocket, bot_id, user_id = conn.websocket, conn.bot_id, conn.user_id
    turn_id = event["turn_id"]
    held = held_turn(user_id, bot_id, turn_id)
    joined = bool(event.get("_joined"))
    conn.seen = turn_id
    # TASK-3241: while the user is on a call, the call is the only
    # speaker. Reading other turns aloud too (a bot delivery's reply)
    # talked over the call's own reply; those stay text-only in chat.
    # Checked before the drain wait so nothing keeps playing either.
    trigger = event.get("trigger_message_id")
    began_at = _event_time(event, "ts") or time.time()
    if voice_sessions.call_open(user_id) and _user_started(event):
        # TASK-3792: a message typed during the call also leaves
        # replies from before it unspoken.
        note_chat_moved_on(user_id, bot_id, began_at)
    if _left_to_call(conn, turn_id, trigger, None if joined else began_at):
        # An answer read here beside the call goes on.
        if _speaking_left_to_call(conn):
            await conn.cancel_current()
        await _drop_waiting(conn)
        # TASK-3473: the call speaks this reply itself: one it asked for as
        # it is written, any other once it's complete (see _offer_held).
        if bot_id and event.get("speak") is not False:
            _hold_for_call(user_id, bot_id, event, began_at)
        return
    if (
        not joined
        and bot_id
        and event.get("speak") is not False
        and (held or released_at(event.get("trigger_message_id")) is not None)
    ):
        # TASK-3792: asked for in a call that already ended. Its first
        # text decides who speaks it, as the user may be calling again.
        _hold_for_call(user_id, bot_id, event, _event_time(event, "ts") or time.time())
        return
    if bot_id and user_id and not joined:
        note_running(user_id, bot_id, event)
    if conn.for_call:
        # The line dropped, or the call is over. A page speaks this one if one
        # receives it; otherwise it is kept for the call that dials again.
        began = _event_time(event, "ts") or time.time()
        if event.get("speak") is not False and not page_has_turn(
            user_id, bot_id, turn_id, began
        ):
            _hold_for_call(user_id, bot_id, event, began)
        return
    # TASK-3276: every page with this chat open gets the turn, but only
    # one reads it aloud: the one that sent the message, else the one with
    # the latest input. The others show it with the normal Read aloud.
    speaker, _why = (
        (None, "joined")
        if joined
        else speaker_for_turn(
            user_id,
            bot_id,
            turn_id,
            event.get("trigger_message_id"),
            _event_time(event, "ts"),
            websocket,
        )
    )
    me = conn.listener
    if (
        speaker is not None
        and speaker.ws is not websocket
        and not speaks_beside(me, speaker)
    ):
        if me is not None:
            me.declined.append(turn_id)
        return
    if not joined and event_position(event) < conn.cut_at:
        conn.seen = None  # what it writes after the user's message starts it here
        return
    # TASK-2964: a reply still being spoken finishes before the next turn. Its
    # text is complete, so this only waits out its paced drain; a stop frame
    # still cancels it. The user's own message already stopped what was
    # written before it (cut_older).
    prior, cuts = conn.speaking, conn.cuts
    if prior is not None and prior.text_closed:
        await prior.wait_drained()
    if conn.cuts != cuts:
        return  # they sent something meanwhile
    # Supersede any still-open turn (barge-in / reap). Sequential turns
    # keep the shared opus stream coherent.
    await conn.cancel_current()
    # TASK-2950: status replies (a bare /new's reset receipt) are not
    # spoken. Without a synth, this turn's deltas and completion no-op.
    if event.get("speak") is False:
        return
    # TASK-2964: a live call already speaks the turns it started itself.
    if is_call_turn(event.get("trigger_message_id")):
        return
    if (
        not _user_started(event)
        and not joined
        and not event.get("_waited")
        and (conn.waiting_turns or conn.answer_first)
    ):
        # TASK-4131: read whole after the answer to a message already sent.
        conn.waiting_turns[turn_id] = [event]
        logger.info("tts_turns: %s waits for the user's answer", turn_id)
        await conn.send({"type": "turn_pending", "turn_id": turn_id})
        return

    # TASK-3274: this chat open on another device or window already
    # speaks this turn. Listen to that stream instead of opening a second
    # Moshi stream, which used up the server and dropped other replies.
    key = shared_key(user_id, bot_id, turn_id, conn.engine_voice)
    shared = SHARED.get(key) if bot_id and user_id else None
    if shared is not None:
        sink = Sink(
            websocket,
            conn.send_lock,
            conn.opus_writer,
            conn.seq_box,
            conn.clear,
            conn.on_wait,
        )
        shared.attach(sink)
        conn.speaking = TurnView(shared, sink)
        await conn.send({"type": "turn_start", "turn_id": turn_id})
        return

    # TASK-1678: chosen once per turn, so a reply never changes voice
    # midway; a sleeping Moshi's Pocket stand-in speaks this turn only.
    turn_template, turn_voice = await reply_voice(conn.template, conn.engine_voice)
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
    synth = TurnSynth(
        websocket=websocket,
        send_lock=conn.send_lock,
        turn_id=turn_id,
        template=turn_template,
        engine_voice=turn_voice,
        opus_writer=conn.opus_writer,
        seq_box=conn.seq_box,
        on_done=conn.clear,
        recorder=recorder,
        speech_rate=conn.speech_rate,
    )
    synth.sinks[0].on_wait = conn.on_wait
    view = TurnView(synth, synth.sinks[0])
    if bot_id and user_id:
        synth.registry_key = key
        SHARED[key] = synth
    try:
        await synth.start()
    except Exception as exc:  # noqa: BLE001
        logger.warning("tts_turns: failed to open session for %s: %r", turn_id, exc)
        if SHARED.get(key) is synth:
            del SHARED[key]
        # Everyone who joined while it waited for a slot hears why too.
        for sink in list(synth.sinks):
            with contextlib.suppress(Exception):
                await _send_json(
                    sink.ws,
                    sink.lock,
                    {
                        "type": "error",
                        "turn_id": turn_id,
                        "message": speech_error_message(exc),
                    },
                )
        return
    # TASK-3241: a call admitted while this turn's voice or session was
    # starting owns the speaker now; drop the turn before publishing it.
    # So does a message the user sent meanwhile.
    if conn.cuts != cuts or _left_to_call(conn, turn_id, trigger):
        await synth.cancel()
        return
    # Every speakable turn uses the scrubbed tts_delta block stream
    # instead of raw markdown text_delta.
    synth.defer_tts = bool(event.get("tts_scrubbed"))
    synth.started_at = _event_time(event, "ts")
    synth.user_started = _user_started(event)
    synth.trigger = trigger
    if joined:
        synth.join_midway()
    conn.speaking = view
    await conn.send({"type": "turn_start", "turn_id": turn_id})


async def _handle_event(event: dict, conn: Connection) -> None:
    # Never synthesize replayed (durable-group pending) events — that would
    # speak stale audio from before we connected.
    if event.get("replayed"):
        return

    websocket, bot_id, user_id = conn.websocket, conn.bot_id, conn.user_id
    etype = event.get("_type")
    turn_id = event.get("turn_id")
    if etype == _SPEECH_ENDED:
        return  # what waits for it is next, see _speak_waiting
    if etype == _CALL_CHANGED and voice_sessions.call_open(user_id):
        await _drop_waiting(conn)
    if turn_id in conn.waiting_turns:
        conn.waiting_turns[turn_id].append(event)
        if etype == "turn_complete":
            RUNNING.pop((user_id, bot_id, turn_id), None)
            if event.get("status") in ("cancelled", "aborted"):
                del conn.waiting_turns[turn_id]
                await conn.send({"type": "turn_pending_end", "turn_id": turn_id})
        return

    # TASK-3792: replies left to a call are kept, and spoken here (or by the
    # next call) when that call ends without starting them.
    held = held_turn(user_id, bot_id, turn_id)
    if etype == "steer_lifecycle":
        message_id = event.get("message_id")
        if (
            turn_id
            and event.get("state") == "started"
            and (
                is_call_turn(message_id)
                # Talked over already, so the call speaks it when it's done.
                or (
                    released_at(message_id) is not None
                    and voice_sessions.call_open(user_id)
                )
            )
        ):
            # The call speaks the reply from here on.
            if held is None:
                start = RUNNING.get((user_id, bot_id, turn_id)) or {
                    "_type": "turn_start",
                    "turn_id": turn_id,
                }
                began = _event_time(start, "ts") or time.time()
                held = hold(user_id, bot_id, HeldTurn(start, began, base=None))
            asked_for = _asked_for(held)
            missed = held.steered(str(message_id))
            if missed.strip() and not asked_for:
                # TASK-4807: another bot's news never goes before their answer.
                voice_sessions.speak_in_call(
                    user_id,
                    bot_id,
                    missed,
                    held.position,
                    f"{turn_id}#before:{message_id}",
                    unasked=True,
                )
            elif missed.strip():
                # Written before their words, so it leads into the answer.
                voice_sessions.speak_in_call(
                    user_id,
                    bot_id,
                    missed,
                    held.position,
                    f"{turn_id}#before:{message_id}",
                    before=str(message_id),
                )
        elif turn_id and event.get("state") == "started":
            _give_to_asking_page(conn, turn_id, message_id)
    elif etype == _CALL_CHANGED or (held is not None and etype != "turn_start"):
        if held is not None:
            held.note(event)
        if etype == "turn_complete" and event.get("status") in ("cancelled", "aborted"):
            drop(user_id, bot_id, str(turn_id))
        else:
            for turn in [held] if held is not None else held_turns(user_id, bot_id):
                await _offer_held(turn, conn)
        if etype == _CALL_CHANGED:
            return

    # TASK-3241: a reply that began before the user's call opened stops at
    # its next event instead of speaking over the call (the route's call-open
    # listener stops one whose text is already complete).
    if etype != "turn_start" and _speaking_left_to_call(conn):
        await conn.cancel_current()
        return

    if (
        etype not in ("turn_start", "turn_complete")
        and event_position(event) < conn.cut_at
    ):
        return  # written before the user's message

    # TASK-3364: this connection opened while a turn was already being
    # spoken (the voice changed, the page reloaded). Pick it up from here,
    # in this connection's voice, as if its turn_start had just arrived.
    if (
        etype in _JOIN_EVENTS
        and not conn.for_call
        and turn_id
        and (held is None or (held.takers and websocket not in held.takers))
        and conn.speaking is None
        and conn.seen != turn_id
        and bot_id
        and user_id
        and not _left_to_call(
            conn,
            turn_id,
            RUNNING.get((user_id, bot_id, turn_id), {}).get("trigger_message_id"),
        )
    ):
        start = RUNNING.get((user_id, bot_id, turn_id))
        if start is None and etype == "tts_delta":
            # TASK-3547: no open page saw this turn start (a long agent turn
            # begun before every page of this chat connected). Its speech
            # still reaches us; pick one page now, as for a turn nobody asked
            # for, and every page agrees through CHOSEN.
            start = {"_type": "turn_start", "turn_id": turn_id, "tts_scrubbed": True}
            note_running(user_id, bot_id, start)
            speaker_for_turn(user_id, bot_id, turn_id, None, None, websocket)
        if start is not None and may_join(user_id, bot_id, turn_id, websocket):
            await _start_turn({**start, "_joined": True}, conn)

    if etype == "turn_start":
        if turn_id:
            await _start_turn(event, conn)

    elif etype == "text_delta":
        synth = conn.speaking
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
        synth = conn.speaking
        delta = event.get("delta") or ""
        if synth is not None and synth.turn_id == turn_id and delta and synth.defer_tts:
            try:
                await synth.feed_scrubbed(delta, event.get("tts_offset"))
            except Exception as exc:
                await synth.fail(exc)

    elif ends_bubble(event):
        synth = conn.speaking
        if synth is not None and synth.turn_id == turn_id:
            try:
                await synth.end_bubble()
            except Exception as exc:
                await synth.fail(exc)

    elif etype == "tool_await_result":
        # TASK-3251: a question form is read aloud like the reply around it,
        # so a listening user hears it instead of having to read the picker.
        synth = conn.speaking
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
                await synth.end_bubble()  # the bot waits for the answer now
            except Exception as exc:
                await synth.fail(exc)

    elif etype == "steer_lifecycle":
        # TASK-2997: a call utterance steered into a turn chat voice is
        # already speaking (say, another bot's delivery). From here on the
        # call speaks the reply itself; speaking it here too played it twice.
        # Close this turn's text so what was said before the steer plays out,
        # and later deltas and turn_complete become no-ops.
        synth = conn.speaking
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
            RUNNING.pop((user_id, bot_id, turn_id), None)
        synth = conn.speaking
        if synth is None or synth.turn_id != turn_id:
            return
        st = event.get("status")
        if st in ("cancelled", "aborted"):
            await conn.cancel_current()
            # TASK-3788: a quiet turn may still speak, so the page can't infer
            # its end from silence; say so when a turn ends without its drain.
            await conn.send({"type": "done", "turn_id": turn_id, "cancelled": True})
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
