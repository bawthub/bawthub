"""One spoken chat reply and the connections listening to it."""

from __future__ import annotations

import asyncio
import base64
import contextlib
import dataclasses
import json
import logging
import time
from collections.abc import Callable
from typing import Any

import numpy as np
from fastapi import WebSocket

from bawthub.constants import SAMPLE_RATE, SAMPLES_PER_FRAME
from bawthub.exceptions import (
    MissingServiceAtCapacity,
    MissingServiceUnavailable,
    iter_leaf_exceptions,
)
from bawthub.tts.base_provider import (
    BaseTTSProvider,
    TTSProviderError,
    TTSWordTiming,
    word_fields,
)
from bawthub.tts.opus_output import OpusOutput
from bawthub.tts.response_audio import ResponseRecorder
from bawthub.tts.segmented import SegmentedTTS, segment_idle_s
from bawthub.tts.stream_line import open_stream
from bawthub.tts.voice_level import VoiceLevel

logger = logging.getLogger(__name__)

# A turn's speech starts only once this much text arrived (or the turn ended),
# so a one-word opening delta isn't spoken alone and then starved (TASK-2949).
OPENING_HOLD_CHARS = 40
# TASK-3855: a reply waits for a free speech stream as long as it takes (see
# stream_line). A speech server that can't be used at all is reported after this.
SERVER_DOWN_S = 20.0


def speech_error_message(exc: Exception) -> str:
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
class Sink:
    """One browser connection receiving a turn's audio (TASK-3274)."""

    ws: WebSocket
    lock: asyncio.Lock
    opus: OpusOutput
    seq_box: list[int]
    on_done: Callable[[Any], None] | None = None
    # Called when the turn starts waiting for a speech stream (TASK-3855).
    on_wait: Callable[[], None] | None = None


# TASK-3274: the turn being spoken, by user/bot/turn, so a second connection
# for the same chat joins its stream instead of opening another Moshi stream.
SHARED: dict[str, "TurnSynth"] = {}


def shared_key(user_id: str, bot_id: str, turn_id: str, voice: str) -> str:
    return f"{user_id}|{bot_id}|{turn_id}|{voice}"


class TurnSynth:
    """One assistant turn = paced Moshi sessions, one per stretch of text.

    Usually that is one session. When text stops arriving for
    ``segment_idle_s`` (an agent's bubble before its tool calls), the session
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
        opus_writer: OpusOutput,
        seq_box: list[int],
        on_done: Callable[[TurnSynth], None] | None = None,
        recorder: ResponseRecorder | None = None,
        speech_rate: float | None = None,
    ) -> None:
        # TASK-3274: every connection listening to this turn (the same chat
        # open on two devices) gets this one Moshi stream's audio, each through
        # its own opus encoder. sinks[0] owns the text input.
        self.sinks: list[Sink] = [
            Sink(websocket, send_lock, opus_writer, seq_box, on_done)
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
        self._speech_rate = speech_rate
        self._drain_task: asyncio.Task | None = None
        self._idle_task: asyncio.Task | None = None
        self._last_text = ""
        # Opens its first session with the first text: a bot can work for
        # minutes before it says anything (TASK-3804). Any speech failure ends
        # the turn, so the page can say why.
        self._speech = SegmentedTTS(
            None,
            self._open_stream,
            level=VoiceLevel(getattr(template, "provider_name", None), engine_voice),
            fail_fast=True,
            on_segment_end=self._flush_tail,
            on_bubble_end=self._tell_bubble_end,
        )
        # Whether text was given since the last bubble end (TASK-4681).
        self._bubble_open = False
        # When true, text_delta stays visual-only; TTS receives the separate
        # scrubbed tts_delta stream and optional terminal scrubbed recovery.
        self.defer_tts = False
        # Backend time this turn started (turn_start ts); compared with a
        # later user message's sent time to decide barge-in (TASK-3163).
        self.started_at: float | None = None
        # Whether the user's own message started it.
        self.user_started = False
        # The message it answers, which decides whether a call silences it.
        self.trigger: str | None = None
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
        """Get ready to speak. The speech slot opens with the first text."""
        self._drain_task = asyncio.create_task(
            self._drain(), name=f"tts_turn.drain.{self.turn_id}"
        )

    @property
    def waiting_for_stream(self) -> bool:
        return self._speech.opening

    async def _open_stream(self) -> BaseTTSProvider:
        """Open a speech session, waiting in line while the server is full."""
        began = time.monotonic()
        for sink in list(self.sinks):
            if sink.on_wait is not None:
                sink.on_wait()
        session, _ = await open_stream(
            self._template,
            lambda: self._template.new_session(
                voice=self._engine_voice, paced=True, speech_rate=self._speech_rate
            ),
            server_down_s=SERVER_DOWN_S,
            on_wait=lambda: logger.info(
                "tts_turns: %s waits for a speech stream", self.turn_id
            ),
        )
        if self._session_closed:
            return session  # stopped just as it opened; SegmentedTTS closes it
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
        return session

    async def _send(self, text: str) -> None:
        """Send reply text, opening a segment if none is taking text."""
        if self._length_limited or self._drain_task is None or self._session_closed:
            return
        await self._speech.send(text)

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
        await asyncio.sleep(segment_idle_s(self._last_text))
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
            await self._speech.end_segment()

    async def end_bubble(self) -> None:
        """The bot started a tool: its text bubble is complete (TASK-4681).

        Once the bubble has played out the page is told, so another bot's
        waiting bubble can go next while this turn works on.
        """
        async with self._input_lock:
            if self._text_closed or not self._bubble_open:
                return
            self._bubble_open = False
            self._disarm_idle()
            await self._flush_opening()
            await self._speech.end_bubble()

    async def _tell_bubble_end(self) -> None:
        await self._send_json({"type": "bubble_end", "turn_id": self.turn_id})

    async def feed(self, text: str) -> None:
        if self._drain_task is None or not text or self._length_limited:
            return
        if text.strip():
            self._last_text = text
            self._bubble_open = True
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
            self._bubble_open = True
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
            await self._speech.send_eos()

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
        if self._recorder is not None:
            # Stop/cancel/failure keep what was spoken as a labelled partial. So
            # does a turn picked up midway: its first part isn't in this recording.
            with contextlib.suppress(Exception):
                self._recorder.finish(
                    complete=self._drained_successfully and self._scrubbed_base == 0
                )
        if not self._drained_successfully:
            # The encoder is shared across turns: after a failure or stop the
            # next turn must not speak this one's leftover PCM.
            for sink in self.sinks:
                with contextlib.suppress(Exception):
                    sink.opus.restart()
        await self._speech.__aexit__(None, None, None)
        if self.registry_key is not None and SHARED.get(self.registry_key) is self:
            del SHARED[self.registry_key]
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
                "message": speech_error_message(exc),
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
            await self._play()
            # The stream may have ended without our EOS: the turn is over.
            self._text_closed = True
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

    async def _play(self) -> None:
        async for msg in self._speech:
            if isinstance(msg, TTSWordTiming):
                # TASK-3223: the avatar subtitle lights each word when the
                # audio reaches it. `at` is seconds into this turn's audio,
                # the same clock as the audio frames' `t`.
                if self._recorder is not None:
                    self._recorder.word(msg)
                await self._send_json(
                    {"type": "word", "turn_id": self.turn_id, **word_fields(msg)}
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
                await self._send_pcm(pcm)
            if limited:
                self._length_limited = True
                self._text_closed = True
                self._recorder.truncated = True  # type: ignore[union-attr]
                await self._flush_tail()
                break

    async def _flush_tail(self) -> None:
        """Flush the encoder with one frame of silence, so a segment's last
        words aren't stranded in the opus lookahead buffer."""
        await self._send_pcm(np.zeros(SAMPLES_PER_FRAME, dtype=np.float32))

    async def _send_pcm(self, pcm: np.ndarray) -> None:
        for sink in list(self.sinks):
            if sink not in self.sinks:
                continue  # left while another one was being sent to
            encoded = sink.opus.append_pcm(pcm)
            if encoded:
                await self._send_audio(sink, encoded)

    async def _send_audio(self, sink: Sink, encoded: bytes) -> None:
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

    async def _send_to(self, sink: Sink, payload: dict) -> None:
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

    def attach(self, sink: Sink) -> None:
        """Another connection for this turn listens from here on."""
        self.sinks.append(sink)

    def detach(self, sink: Sink) -> bool:
        """Stop sending to one connection. True when nobody is left."""
        if sink in self.sinks:
            self.sinks.remove(sink)
            if not self._drained_successfully:
                with contextlib.suppress(Exception):
                    sink.opus.restart()
            if sink.on_done is not None:
                with contextlib.suppress(Exception):
                    sink.on_done(self)
        return not self.sinks

    def owns_input(self, sink: Sink) -> bool:
        return bool(self.sinks) and self.sinks[0] is sink


class TurnView:
    """One connection's handle on a (possibly shared) turn (TASK-3274).

    Only the connection that owns the turn's input feeds text; the others
    receive the same audio. A stop or cancel from one connection detaches it
    and ends the stream only when no connection is left.
    """

    def __init__(self, synth: TurnSynth, sink: Sink) -> None:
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

    async def end_bubble(self) -> None:
        if self.synth.owns_input(self.sink):
            await self.synth.end_bubble()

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
