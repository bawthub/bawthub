"""Hear a voice before adding it (TASK-1797).

Auditions render through the provider that will speak the voice once added,
and fail rather than substitute another voice. Nothing here writes the
catalog: Moshi/Azure auditions name an engine voice directly, and a Pocket
audition clones the reference in memory only (the worker's /v1/preview).
"""

from __future__ import annotations

from collections import OrderedDict
from typing import Annotated, Literal

import httpx
import numpy as np
from fastapi import APIRouter, File, Form, HTTPException, Response, UploadFile
from pydantic import BaseModel, Field

from bawthub.tts.pocket_admin import pocket_client, read_reference
from bawthub.tts.registry import get_registry
from bawthub.tts.render_route import buffered_wav, pcm_to_wav
from bawthub.tts.utterance import (
    VoiceUnavailableError,
    select_voice_template,
    stream_engine_voice,
)
from bawthub.tts.voice_level import VoiceLevel, level_clip
from bawthub.tts.voice_speed import default_speed, saved_voice_config

router = APIRouter()
MAX_AUDITION_CHARS = 400
# Worker statuses whose meaning the caller can act on; anything else is ours.
POCKET_PASSTHROUGH = {422, 429, 503}


class AuditionRequest(BaseModel):
    provider: Literal["moshi", "azure", "grok"]
    # The engine's own voice value: a Moshi path_on_server, an Azure voice name.
    voice: str = Field(min_length=1, max_length=512)
    text: str = Field(min_length=1, max_length=MAX_AUDITION_CHARS)


@router.post("/v1/tts/audition")
async def audition(body: AuditionRequest) -> Response:
    if not body.voice.strip() or not body.text.strip():
        raise HTTPException(422, "voice and text must not be blank")
    template = get_registry().get_template(body.provider)
    if template is None or not await template.probe_availability():
        raise HTTPException(503, f"{body.provider} is not available right now")
    if problem := await template.voice_problem(body.voice):
        raise HTTPException(503, problem)
    wav = await buffered_wav(stream_engine_voice(template, body.voice, body.text))
    return Response(wav, media_type="audio/wav")


class PreviewRequest(BaseModel):
    # A voice as the pickers list it (the same id a bot's voice setting holds).
    voice: str = Field(min_length=1, max_length=512)
    # The Voices page's preview line; omitted, the fixed line below.
    text: str | None = Field(default=None, max_length=MAX_AUDITION_CHARS)


# TASK-2616: every voice picker can play this fixed line in a listed voice.
PREVIEW_TEXT = "Hi there. This is how I sound when I read your replies."
PREVIEW_CACHE_SIZE = 32
preview_cache: OrderedDict[str, bytes] = OrderedDict()


@router.post("/v1/tts/voice-sample")
async def voice_sample(body: PreviewRequest) -> Response:
    """A listed voice speaking the given line, or the fixed one, rendered by that voice's own provider.

    No stand-in and no fallback: a voice whose provider is down fails rather
    than previewing another voice. Rendered clips are kept (bounded) so
    replays and other devices get them without another render.
    """
    voice = body.voice.strip()
    if not voice:
        raise HTTPException(422, "voice must not be blank")
    try:
        template, engine_voice = await select_voice_template(voice, strict=True)
    except VoiceUnavailableError as exc:
        raise HTTPException(503, exc.detail) from exc
    text = (body.text or "").strip() or PREVIEW_TEXT
    # Keyed by what actually speaks, so a voice re-pointed elsewhere re-renders.
    # The site's speed, and a Moshi voice's saved speed or mix, change how the
    # same voice sounds.
    level = VoiceLevel(template.provider_name, engine_voice)
    key = f"{template.provider_name}\n{engine_voice}\n{level.gain:.2f}\n{default_speed()}\n{text}"
    if template.provider_name == "moshi":
        key += f"\n{saved_voice_config(engine_voice)}"
    cached = preview_cache.get(key)
    if cached is not None:
        preview_cache.move_to_end(key)
        return Response(cached, media_type="audio/wav")
    wav = await buffered_wav(stream_engine_voice(template, engine_voice, text))
    preview_cache[key] = wav
    while len(preview_cache) > PREVIEW_CACHE_SIZE:
        preview_cache.popitem(last=False)
    return Response(wav, media_type="audio/wav")


@router.post("/v1/tts/audition/pocket")
async def audition_pocket(
    reference: Annotated[UploadFile, File()],
    text: Annotated[str, Form(min_length=1, max_length=MAX_AUDITION_CHARS)],
) -> Response:
    if not text.strip():
        raise HTTPException(422, "text must not be blank")
    data = await read_reference(reference)
    try:
        async with pocket_client() as client:
            response = await client.post(
                "/v1/preview",
                data={"text": text},
                files={"reference": ("reference.wav", data, "audio/wav")},
                timeout=120,
            )
    except httpx.HTTPError as exc:
        raise HTTPException(
            503, "Pocket isn't reachable right now — try again in a moment."
        ) from exc
    if response.status_code != 200:
        status = response.status_code
        if status == 404:
            raise HTTPException(
                503, "Pocket previews need a service update — coming soon."
            )
        detail = "Pocket preview failed"
        try:
            detail = str(response.json().get("detail") or detail)
        except ValueError:
            pass
        raise HTTPException(status if status in POCKET_PASSTHROUGH else 502, detail)
    if (
        response.headers.get("x-audio-format") != "pcm_f32le"
        or len(response.content) % 4
    ):
        raise HTTPException(502, "Pocket returned malformed audio")
    try:
        sample_rate = int(response.headers.get("x-audio-sample-rate", ""))
    except ValueError as exc:
        raise HTTPException(502, "Pocket returned no sample rate") from exc
    audio = np.frombuffer(response.content, dtype="<f4")
    if not audio.size or not 8000 <= sample_rate <= 96000:
        raise HTTPException(502, "Pocket returned no audio")
    audio = level_clip(audio, sample_rate)
    return Response(pcm_to_wav(audio, sample_rate), media_type="audio/wav")
