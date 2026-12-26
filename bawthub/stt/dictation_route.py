"""Dictation: speech-to-text only, no LLM and no TTS (TASK-1003).

`ws /v1/stt/dictate` is the backend half of the floating mic toggle. The
browser sends Ogg/opus pages (or, with `?format=pcm16`, the Android app sends
raw little-endian int16 mono at 24 kHz, TASK-3255) from the same opus-recorder capture the voice
call uses, as **binary** frames. The server forwards PCM to Moshi STT and
streams the recognised words back as JSON text frames. `?bot=` (with `user` and
`session`) names the chat being written to, whose last messages then guide the
final wording (TASK-3800); a field outside a chat leaves it out:

    server → {"type": "ready"}               STT connected, start talking
    server → {"type": "word", "text": "hi"}  one recognised word
    server → {"type": "partial", "text": …}  live guess (CPU STT, TASK-3527):
                                             replaces the previous one, ""
                                             clears it; never final text
    client → {"type": "stop"}                flush the tail, then finish
    server → {"type": "done"}                every word has been delivered;
                                             "text" (TASK-3031) is the cleaned
                                             wording when it differs, after
                                             the name-aware re-read (TASK-3252)
    server → {"type": "error", "message": …} fatal; the socket then closes

Moshi STT lags the audio, so on `stop` the server pushes silence, a marker and
`delay_sec` more silence, and only reports `done` once the marker echoes back.
That way the last words spoken before the tap aren't dropped.
"""

import asyncio
import json
import math
from logging import getLogger

import numpy as np
from fastapi import APIRouter, WebSocket, WebSocketDisconnect, status

from bawthub import stt_final_pass
from bawthub.constants import (
    FRAME_TIME_SEC,
    SAMPLE_RATE,
    SAMPLES_PER_FRAME,
    STT_LAST_WORD_SEC,
)
from bawthub.exceptions import MissingServiceAtCapacity, MissingServiceTimeout
from bawthub.stt import dictation_context
from bawthub.stt.dictation_context import ChatContext
from bawthub.stt.opus_input import OpusInput, pcm16_to_float32
from bawthub.stt.speech_to_text import (
    SpeechToText,
    STTMarkerMessage,
    STTPartialMessage,
    connect_stt,
)
from bawthub.transcript_cleanup import clean_transcript
from bawthub.voice_sessions import AdmissionDenied, voice_sessions

logger = getLogger(__name__)

router = APIRouter()

_FLUSH_MARKER_ID = 1
_NO_CHAT = ChatContext()
# Safety net if the marker never echoes (STT stalled) after a stop.
_FLUSH_TIMEOUT_SEC = 5.0


class DictationClip:
    """TASK-3252: the dictated audio, re-read as it arrives (TASK-4151)."""

    def __init__(self) -> None:
        self.kept = stt_final_pass.configured()
        self.parts: list[np.ndarray] = []
        self.samples = 0
        # When each live word was said; the STT gets the same audio, so its
        # clock is the clip's.
        self.word_secs: list[float] = []
        self.ahead = stt_final_pass.ReadAhead(self.audio_between, 0.0)

    @property
    def seconds(self) -> float:
        return self.samples / SAMPLE_RATE

    def add(self, pcm: np.ndarray) -> None:
        if not self.kept:
            return
        self.parts.append(pcm)
        self.samples += pcm.size
        self.ahead.advance(self.seconds, self.word_secs)

    def audio_between(self, start_sec: float, end_sec: float) -> np.ndarray:
        if len(self.parts) > 1:
            self.parts = [np.concatenate(self.parts)]
        if not self.parts:
            return np.zeros(0, np.float32)
        return self.parts[0][
            round(start_sec * SAMPLE_RATE) : round(end_sec * SAMPLE_RATE)
        ]


async def _forward_words(
    websocket: WebSocket,
    stt: SpeechToText,
    flushed: asyncio.Event,
    heard: list[str],
    clip: DictationClip,
) -> None:
    async for message in stt:
        if isinstance(message, STTMarkerMessage):
            if message.id == _FLUSH_MARKER_ID:
                flushed.set()
                return
            continue
        if isinstance(message, STTPartialMessage):
            # TASK-3527: the live guess; the client shows it until replaced.
            await websocket.send_text(
                json.dumps({"type": "partial", "text": message.text})
            )
            continue
        # Moshi emits an empty first word; it carries no text.
        if message.text:
            heard.append(message.text.strip())
            clip.word_secs.append(message.start_time)
            await websocket.send_text(
                json.dumps({"type": "word", "text": message.text})
            )


async def _flush(stt: SpeechToText) -> None:
    silence = np.zeros(SAMPLES_PER_FRAME, dtype=np.float32)
    for _ in range(math.ceil(STT_LAST_WORD_SEC / FRAME_TIME_SEC)):
        await stt.send_audio(silence)
    # The marker is echoed only once STT has consumed `delay_sec` of audio
    # *after* it, so silence must follow the marker too.
    await stt.send_marker(_FLUSH_MARKER_ID)
    frames = int(math.ceil(stt.delay_sec / FRAME_TIME_SEC)) + 2
    for _ in range(frames):
        await stt.send_audio(silence)


async def final_text(
    raw: str, clip: DictationClip, context: ChatContext = _NO_CHAT
) -> str | None:
    """The wording for ``done``: re-read (TASK-3252), then cleaned (TASK-3031).

    TASK-3800: both know the chat being written to, as they do in a call.
    """
    clip.ahead.last_reply = context.last_reply
    text = (
        await stt_final_pass.reread(
            clip.ahead,
            raw,
            source="dictation",
            end_sec=clip.seconds,
            word_secs=clip.word_secs,
            timeout_sec=stt_final_pass.DICTATION_TIMEOUT_SEC,
        )
        or raw
    )
    # The words stay in the composer for the caller to check, so a "drop"
    # verdict never removes them here. Cleanup fixes wording, so it may not
    # lose a vocabulary name ("I'll Scout" isn't "I'll see").
    cleaned = await clean_transcript(text, context.recent, context.bot_id)
    names = (await stt_final_pass.settings()).words
    if not cleaned.drop and not stt_final_pass.drops_name(text, cleaned.text, names):
        text = cleaned.text
    return text if text != raw else None


async def _receive_audio(
    websocket: WebSocket,
    stt: SpeechToText,
    *,
    pcm16: bool = False,
    clip: DictationClip | None = None,
) -> None:
    """Pump mic audio into STT until the client asks to stop."""
    opus_input = None if pcm16 else OpusInput()
    while True:
        message = await websocket.receive()
        if message["type"] == "websocket.disconnect":
            raise WebSocketDisconnect(message.get("code", 1000))
        data = message.get("bytes")
        if data is not None:
            pcm = (
                pcm16_to_float32(data)
                if opus_input is None
                else await opus_input.decode(data)
            )
            if pcm is not None and pcm.size:
                await stt.send_audio(pcm)
                if clip is not None:
                    clip.add(pcm)
            continue
        text = message.get("text")
        if text and json.loads(text).get("type") == "stop":
            await _flush(stt)
            return


@router.websocket("/v1/stt/dictate")
async def dictate(websocket: WebSocket) -> None:
    try:
        connection_id = voice_sessions.connect(asyncio.current_task())  # type: ignore[arg-type]
    except AdmissionDenied:
        await websocket.close(
            code=status.WS_1013_TRY_AGAIN_LATER,
            reason="Voice is parked for GPU handoff",
        )
        return
    await websocket.accept()
    stt: SpeechToText | None = None
    try:
        try:
            # Same discovery + retry path the voice call uses (handler.start_up_stt).
            stt = await connect_stt()
        except (
            AdmissionDenied,
            MissingServiceAtCapacity,
            MissingServiceTimeout,
        ) as exc:
            await _send_error(websocket, f"Speech-to-text is unavailable: {exc!r}")
            return
        await websocket.send_text(json.dumps({"type": "ready"}))
        logger.info("Dictation session %s started (%d Hz)", connection_id, SAMPLE_RATE)

        flushed = asyncio.Event()
        heard: list[str] = []
        clip = DictationClip()
        words = asyncio.create_task(
            _forward_words(websocket, stt, flushed, heard, clip)
        )
        # TASK-3800: read the chat while the caller talks, so stopping never waits.
        query = websocket.query_params
        context = asyncio.create_task(
            dictation_context.load(
                query.get("bot"), query.get("user"), query.get("session")
            )
        )
        try:
            # TASK-3255: native apps send raw PCM16 instead of Ogg/opus.
            pcm16 = websocket.query_params.get("format") == "pcm16"
            await _receive_audio(websocket, stt, pcm16=pcm16, clip=clip)
            await asyncio.wait_for(flushed.wait(), _FLUSH_TIMEOUT_SEC)
            done: dict[str, str] = {"type": "done"}
            raw = " ".join(w for w in heard if w)
            if raw:
                final = await final_text(raw, clip, await context)
                if final is not None:
                    done["text"] = final
            await websocket.send_text(json.dumps(done))
            await websocket.close()
        except asyncio.TimeoutError:
            await _send_error(websocket, "Speech-to-text did not finish in time")
        finally:
            words.cancel()
            clip.ahead.close()
            context.cancel()
            await asyncio.gather(words, context, return_exceptions=True)
    except WebSocketDisconnect:
        logger.info("Dictation session %s: client disconnected", connection_id)
    except Exception:
        logger.exception("Dictation session %s failed", connection_id)
        await _send_error(websocket, "Internal server error")
    finally:
        voice_sessions.disconnect(connection_id)
        if stt is not None:
            try:
                await stt.shutdown()
            except Exception:
                logger.warning("Dictation STT shutdown failed", exc_info=True)


async def _send_error(websocket: WebSocket, message: str) -> None:
    try:
        await websocket.send_text(json.dumps({"type": "error", "message": message}))
        await websocket.close(code=status.WS_1011_INTERNAL_ERROR, reason=message[:120])
    except (RuntimeError, WebSocketDisconnect):
        pass
