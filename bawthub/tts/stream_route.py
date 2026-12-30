"""ws /v1/tts/stream — one utterance in, one Ogg-Opus stream out.

The wire shape of moshi-server's ``/api/tts_streaming`` as Home Assistant's
TTS component speaks it, so that component can point at the voice backend
instead of at Moshi directly (TASK-1678 slice 4). Going through the backend
means HA speech wakes a sleeping Moshi TTS, or is spoken by the voice's
Pocket stand-in while it wakes, like every other caller.

  query:   ?voice=<catalog voice ID | Moshi path_on_server>
           (other parameters, e.g. Moshi's cfg_alpha, are ignored: the
           backend's TTS settings own them)
  client:  text frames  — the utterance text, in any number of pieces
           binary 0x00  — end of text
  server:  binary frames — one Ogg-Opus stream at 24 kHz
           normal close (1000) when the utterance is finished;
           close 1011 with a short reason when the voice can't be served
           or synthesis fails, so the client never mistakes it for success.

Resolution is strict: the requested voice or its own stand-in, never a
different voice.
"""

from __future__ import annotations

import asyncio
import logging

import numpy as np
from fastapi import APIRouter, WebSocket, WebSocketDisconnect, status

from bawthub.constants import SAMPLE_RATE, SAMPLES_PER_FRAME
from bawthub.tts.base_provider import TTSAudioChunk
from bawthub.tts.opus_output import OpusOutput
from bawthub.tts.utterance import VoiceUnavailableError, stream_utterance

logger = logging.getLogger(__name__)

router = APIRouter()

EOS = b"\x00"
MAX_TEXT_CHARS = 4000
# Waiting for the client's text; HA sends it all before reading audio.
TEXT_TIMEOUT_S = 30.0
# Covers a Moshi wake when the voice has no stand-in (slice 1 wakes in
# well under this); long utterances stream far faster than realtime.
UTTERANCE_TIMEOUT_S = 180.0


def request_voice(voice: str) -> str:
    """Catalog ID for ``voice``. A Moshi ``path_on_server`` (what the HA
    component resolved its aliases to) maps back to its catalog voice, so
    the stand-in and embedding checks see the same voice as every other
    caller. Anything else passes through for strict resolution."""
    if "/" not in voice and not voice.endswith(".wav"):
        return voice
    try:
        from bawthub.tts.settings import get_store

        for row in get_store().voices("moshi"):
            if row.config.get("path_on_server") == voice:
                return row.voice_id
    except Exception as exc:  # pragma: no cover - DB unreachable
        logger.warning("tts_stream: catalog lookup for %s failed (%r)", voice, exc)
    return voice


async def receive_text(websocket: WebSocket) -> str:
    """Collect text frames until the EOS byte; bounded in size."""
    parts: list[str] = []
    size = 0
    while True:
        message = await websocket.receive()
        if message["type"] == "websocket.disconnect":
            raise WebSocketDisconnect(message.get("code", 1000))
        if message.get("bytes") is not None:
            if message["bytes"] == EOS:
                return " ".join(parts).strip()
            continue
        piece = (message.get("text") or "").strip()
        if piece:
            size += len(piece) + 1
            if size > MAX_TEXT_CHARS:
                raise ValueError("text too long")
            parts.append(piece)


async def _close(websocket: WebSocket, code: int, reason: str) -> None:
    try:
        await websocket.close(code=code, reason=reason[:120])
    except Exception:  # already gone
        pass


@router.websocket("/v1/tts/stream")
async def tts_stream_route(websocket: WebSocket) -> None:
    await websocket.accept()
    voice = websocket.query_params.get("voice", "").strip()
    if not voice:
        await _close(websocket, status.WS_1008_POLICY_VIOLATION, "voice required")
        return

    try:
        async with asyncio.timeout(TEXT_TIMEOUT_S):
            text = await receive_text(websocket)
    except WebSocketDisconnect:
        return
    except TimeoutError:
        await _close(websocket, status.WS_1008_POLICY_VIOLATION, "no end of text")
        return
    except ValueError as exc:
        await _close(websocket, status.WS_1009_MESSAGE_TOO_BIG, str(exc))
        return
    if not text:
        await _close(websocket, status.WS_1008_POLICY_VIOLATION, "no text")
        return

    voice_id = request_voice(voice)
    writer = OpusOutput()
    got_pcm = False
    try:
        async with asyncio.timeout(UTTERANCE_TIMEOUT_S):
            async for message in stream_utterance(voice_id, text, strict=True):
                if not isinstance(message, TTSAudioChunk):
                    continue
                if message.sample_rate != SAMPLE_RATE:
                    raise RuntimeError(f"unexpected sample rate {message.sample_rate}")
                pcm = np.asarray(message.pcm, dtype=np.float32)
                if not pcm.size:
                    continue  # Not even Ogg headers before real speech.
                got_pcm = True
                encoded = writer.append_pcm(pcm)
                if encoded:
                    await websocket.send_bytes(encoded)
        # A provider that finished without speech is a failure, not a clip
        # of the flush silence below (Codex, TASK-1678 slice 4).
        if not got_pcm:
            await _close(websocket, status.WS_1011_INTERNAL_ERROR, "no audio")
            return
        # One frame of silence flushes the encoder's lookahead so the last
        # word isn't cut off.
        encoded = writer.append_pcm(np.zeros(SAMPLES_PER_FRAME, dtype=np.float32))
        if encoded:
            await websocket.send_bytes(encoded)
    except WebSocketDisconnect:
        return
    except VoiceUnavailableError as exc:
        logger.info("tts_stream: voice %s unavailable: %s", voice_id, exc.detail)
        await _close(websocket, status.WS_1011_INTERNAL_ERROR, exc.detail)
        return
    except TimeoutError:
        logger.warning("tts_stream: utterance timed out (voice=%s)", voice_id)
        await _close(websocket, status.WS_1011_INTERNAL_ERROR, "speech timed out")
        return
    except Exception as exc:
        logger.warning("tts_stream: synthesis failed (voice=%s): %r", voice_id, exc)
        await _close(websocket, status.WS_1011_INTERNAL_ERROR, "speech failed")
        return

    await _close(websocket, status.WS_1000_NORMAL_CLOSURE, "")


__all__ = ["router", "request_voice", "receive_text"]
