"""Strict, buffered speech rendering for stored clips and home announcements."""

from __future__ import annotations

import asyncio
import io
import wave
from collections.abc import AsyncIterator

import numpy as np
from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, Field

from bawthub.tts.base_provider import TTSAudioChunk, TTSMessage
from bawthub.tts.utterance import VoiceUnavailableError, stream_utterance

router = APIRouter()


class SpeechRenderRequest(BaseModel):
    voice: str = Field(min_length=1, max_length=512)
    text: str = Field(min_length=1, max_length=4000)


def pcm_to_wav(audio: np.ndarray, sample_rate: int) -> bytes:
    """Mono float PCM in [-1, 1] as 16-bit WAV bytes."""
    pcm16 = np.clip(np.nan_to_num(audio, nan=0.0) * 32767, -32768, 32767).astype("<i2")
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(sample_rate)
        wav.writeframes(pcm16.tobytes())
    return buffer.getvalue()


async def buffered_wav(messages: AsyncIterator[TTSMessage]) -> bytes:
    """Buffer one strict utterance into WAV, or raise the HTTP error it earned."""
    return pcm_to_wav(*await buffered_pcm(messages))


async def buffered_pcm(messages: AsyncIterator[TTSMessage]) -> tuple[np.ndarray, int]:
    """Buffer one strict utterance as mono float PCM and its sample rate,
    or raise the HTTP error it earned."""
    chunks: list[np.ndarray] = []
    samples = 0
    sample_rate = None
    try:
        async with asyncio.timeout(180):
            async for message in messages:
                if isinstance(message, TTSAudioChunk):
                    if not 8000 <= message.sample_rate <= 96000:
                        raise HTTPException(502, "Invalid provider sample rate")
                    if sample_rate is not None and sample_rate != message.sample_rate:
                        raise HTTPException(
                            502, "Provider changed sample rate mid-utterance"
                        )
                    sample_rate = message.sample_rate
                    pcm = np.asarray(message.pcm, dtype=np.float32)
                    samples += pcm.size
                    if samples > sample_rate * 300:
                        raise HTTPException(413, "Rendered speech exceeds five minutes")
                    chunks.append(pcm)
    except VoiceUnavailableError as exc:
        raise HTTPException(503, exc.detail) from exc
    except TimeoutError as exc:
        raise HTTPException(504, "Speech rendering timed out") from exc
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(502, "Speech provider failed") from exc
    if not samples or sample_rate is None:
        raise HTTPException(502, "Speech provider returned no audio")
    return np.concatenate(chunks), sample_rate


@router.post("/v1/tts/render")
async def render_speech(body: SpeechRenderRequest) -> Response:
    """Render the requested voice or fail; never substitute another voice."""
    if not body.voice.strip() or not body.text.strip():
        raise HTTPException(422, "voice and text must not be blank")
    wav = await buffered_wav(stream_utterance(body.voice, body.text, strict=True))
    return Response(wav, media_type="audio/wav")
