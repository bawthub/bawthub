"""OpenAI-compatible speech: POST /v1/audio/speech.

Lets OpenAI clients (``openai.audio.speech.create``) use BawtHub voices. The
utterance goes through the same strict ``stream_utterance`` path as the
render route, so provider routing, stand-ins and errors match. ``voice`` is
a BawtHub catalog voice id, as a string or ``{"id": ...}``; OpenAI's own
voice names are not aliased (no catalog mapping exists). ``model``,
``speed`` and ``instructions`` are accepted and ignored. Access is the backend's: the proxy-token
middleware and the signed-in ``/api/v1/*`` proxy, never an open port.
"""

from __future__ import annotations

import asyncio
import io
from typing import Annotated, Literal

import av
import numpy as np
from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, Field

from bawthub.tts.render_route import buffered_pcm, pcm_to_wav
from bawthub.tts.utterance import stream_utterance

router = APIRouter()

Format = Literal["mp3", "opus", "aac", "flac", "wav", "pcm"]

# OpenAI's raw "pcm" format: 24 kHz, signed 16-bit little-endian, mono.
PCM_RATE = 24000

# container, codec, output sample rate (None keeps the source rate)
ENCODED: dict[str, tuple[str, str, int | None]] = {
    "mp3": ("mp3", "libmp3lame", None),
    "opus": ("ogg", "libopus", 48000),
    "aac": ("adts", "aac", None),
    "flac": ("flac", "flac", None),
}

MEDIA_TYPES = {
    "mp3": "audio/mpeg",
    "opus": "audio/ogg",
    "aac": "audio/aac",
    "flac": "audio/flac",
    "wav": "audio/wav",
    "pcm": "audio/pcm",
}


VoiceId = Annotated[str, Field(min_length=1, max_length=512)]


class VoiceRef(BaseModel):
    id: VoiceId


class SpeechRequest(BaseModel):
    model: str = Field(default="", max_length=256)
    input: str = Field(min_length=1, max_length=4096)
    voice: VoiceId | VoiceRef
    response_format: Format = "mp3"
    # Accepted for client compatibility; synthesis runs at normal speed and
    # without style instructions (no engine passthrough yet).
    speed: float = Field(default=1.0, ge=0.25, le=4.0)
    instructions: str | None = Field(default=None, max_length=4096)
    stream_format: Literal["audio", "sse"] = "audio"

    def voice_id(self) -> str:
        return self.voice.id if isinstance(self.voice, VoiceRef) else self.voice


def _resample(
    audio: np.ndarray, rate: int, target: int, fmt: str, layout: str = "mono"
):
    """PyAV frames of `audio` resampled to `target` Hz and sample format `fmt`."""
    pcm16 = np.clip(np.nan_to_num(audio, nan=0.0) * 32767, -32768, 32767).astype("<i2")
    frame = av.AudioFrame.from_ndarray(
        pcm16.reshape(1, -1), format="s16", layout="mono"
    )
    frame.sample_rate = rate
    resampler = av.AudioResampler(format=fmt, layout=layout, rate=target)
    return [*resampler.resample(frame), *resampler.resample(None)]


def encode(audio: np.ndarray, rate: int, response_format: str) -> bytes:
    """Mono float PCM in [-1, 1] as the requested OpenAI response format."""
    if response_format == "wav":
        return pcm_to_wav(audio, rate)
    if response_format == "pcm":
        if rate == PCM_RATE:
            data = np.clip(np.nan_to_num(audio, nan=0.0) * 32767, -32768, 32767).astype(
                "<i2"
            )
            return data.tobytes()
        frames = _resample(audio, rate, PCM_RATE, "s16")
        return b"".join(f.to_ndarray().astype("<i2").tobytes() for f in frames)
    container_name, codec_name, out_rate = ENCODED[response_format]
    buffer = io.BytesIO()
    with av.open(buffer, "w", format=container_name) as container:
        stream = container.add_stream(codec_name, rate=out_rate or rate)
        if not isinstance(stream, av.AudioStream):
            raise RuntimeError(f"{codec_name} is not an audio codec")
        stream.layout = "mono"
        formats = stream.codec_context.codec.audio_formats
        if not formats:
            raise RuntimeError(f"{codec_name} reports no sample formats")
        target_fmt = formats[0].name
        for frame in _resample(audio, rate, out_rate or rate, target_fmt):
            frame.pts = None
            for packet in stream.encode(frame):
                container.mux(packet)
        for packet in stream.encode(None):
            container.mux(packet)
    return buffer.getvalue()


@router.post("/v1/audio/speech")
async def openai_speech(body: SpeechRequest) -> Response:
    """Speak `input` in a BawtHub voice, encoded as `response_format`."""
    voice = body.voice_id()
    if not voice.strip() or not body.input.strip():
        raise HTTPException(422, "voice and input must not be blank")
    if body.stream_format == "sse":
        raise HTTPException(400, "stream_format 'sse' is not supported; use 'audio'")
    audio, rate = await buffered_pcm(stream_utterance(voice, body.input, strict=True))
    try:
        # In a thread: minutes of audio take seconds, and live calls share this loop.
        data = await asyncio.to_thread(encode, audio, rate, body.response_format)
    except Exception as exc:
        raise HTTPException(500, f"Could not encode {body.response_format}") from exc
    return Response(data, media_type=MEDIA_TYPES[body.response_format])
