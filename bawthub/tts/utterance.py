"""Single-utterance TTS synthesis — the shared path for every "turn this
text into speech" caller that isn't a live voice call.

One utterance = one provider session = one connection to the engine. The
full text is sent up front followed by EOS, so the engine has everything it
needs before synthesis starts — audio can never stall mid-utterance waiting
for more text. Connections to moshi-server are cheap (~2-30ms to Ready,
measured), so per-utterance sessions cost nothing; moshi-server itself is
the hot process holding the model.

Callers:
  - ws /v1/tts/chat   — chat streaming voice (sentence-at-a-time)
  - POST /v1/tts/preview — voice picker preview clips
  - (phase 3) the realtime voice handler, once it moves to sentence units
"""

from __future__ import annotations

import logging
from typing import AsyncGenerator, AsyncIterator

from bawthub.tts.base_provider import BaseTTSProvider, TTSMessage
from bawthub.tts.registry import TTSProviderRegistry, get_registry

logger = logging.getLogger(__name__)


class VoiceUnavailableError(Exception):
    """The requested voice can't be served right now.

    Strict resolution refuses to substitute a different provider/voice —
    callers surface this to the user instead of speaking in the wrong voice.
    """

    def __init__(self, voice_id: str | None, detail: str, *, retryable: bool = False):
        self.voice_id = voice_id
        self.detail = detail
        # True when a provider owns the voice but is unhealthy right now: the
        # client should reconnect later rather than give up (TASK-3479).
        self.retryable = retryable
        super().__init__(f"voice {voice_id!r} unavailable: {detail}")


def resolve_engine_voice(template: BaseTTSProvider, voice_id: str) -> str:
    """Map a catalog voice ID to what the engine actually expects.

    moshi-server wants the voice *file path* (``vctk/p233_023.wav``), not the
    catalog ID (``vctk-p233-mira``). The admin catalog is the source of truth
    (it can carry voices beyond voices.yaml); the provider's own catalog
    extras are the fallback. Cloud providers use the ID as-is.
    """
    if template.provider_name != "moshi":
        return voice_id

    from bawthub.tts.settings import get_store

    curated = get_store().voice("moshi", voice_id)
    path = curated.config.get("path_on_server") if curated else None
    if path:
        return path

    for info in template.available_voices:
        if info.id == voice_id:
            path = info.extras.get("path_on_server")
            if isinstance(path, str) and path:
                return path
            break

    # Unknown ID — assume the caller already passed an engine-native value
    # (the frontend's voice picker historically sends path_on_server).
    return voice_id


async def select_voice_template(
    voice_id: str,
    *,
    registry: TTSProviderRegistry | None = None,
    strict: bool = True,
) -> tuple[BaseTTSProvider, str]:
    """Resolve `voice_id` to a healthy provider template + engine voice value.

    Raises VoiceUnavailableError instead of falling back when strict — the
    one behavior that guarantees a bot never switches voices mid-session.
    """
    registry = registry or get_registry()
    template = await registry.select_template(voice_id, strict=strict)

    if template is None and strict:
        # The registry catalog only carries curated voices.yaml entries; the
        # admin catalog can know additional moshi voices. If admin resolves
        # the ID to a server path, the moshi provider can serve it — strict
        # still holds (right engine, right voice file).
        moshi = registry.get_template("moshi")
        if moshi is not None:
            engine_voice = resolve_engine_voice(moshi, voice_id)
            if engine_voice != voice_id and await moshi.probe_availability():
                await require_moshi_embedding(voice_id, engine_voice)
                return moshi, engine_voice

    if template is None:
        raise VoiceUnavailableError(
            voice_id,
            "no healthy provider owns this voice"
            if strict
            else "no healthy TTS provider registered",
            retryable=registry.owns_voice(voice_id),
        )
    engine_voice = resolve_engine_voice(template, voice_id)
    if template.provider_name == "moshi":
        await require_moshi_embedding(voice_id, engine_voice)
    return template, engine_voice


async def require_moshi_embedding(voice_id: str, engine_voice: str) -> None:
    """Refuse a Moshi voice with no embedding (TASK-1791).

    moshi-server would otherwise speak its default voice without a word. An
    unanswerable check (HF unreachable) proceeds with a warning: the voice
    may well be fine, and refusing every Moshi voice during an HF outage
    would be worse than the case this guards.
    """
    from bawthub.tts.moshi_embeddings import (
        SYNTHESIS_CHECK_WAIT_SEC,
        EmbeddingStatus,
        get_embedding_index,
        missing_reason,
    )
    from bawthub.tts.settings import MoshiSettings, get_store

    folder = get_store().get(MoshiSettings).voice_folder
    status = await get_embedding_index().status(
        folder, engine_voice, wait=SYNTHESIS_CHECK_WAIT_SEC
    )
    if status is EmbeddingStatus.MISSING:
        raise VoiceUnavailableError(voice_id, missing_reason(engine_voice))
    if status is EmbeddingStatus.UNKNOWN:
        logger.warning(
            "Could not verify a Moshi embedding for %s (%s); synthesizing anyway",
            engine_voice,
            voice_id,
        )


async def stream_utterance(
    voice_id: str,
    text: str,
    *,
    registry: TTSProviderRegistry | None = None,
    strict: bool = True,
    session_kwargs: dict | None = None,
    allow_standin: bool = True,
) -> AsyncIterator[TTSMessage]:
    """Synthesize one complete utterance, yielding TTSMessage values
    (audio chunks + word timings) as fast as the engine produces them.

    The session is unpaced: no realtime throttling, the consumer buffers.
    Timeout policy belongs to the caller — wrap in `asyncio.timeout()`.
    While Moshi TTS sleeps, its registered Pocket stand-in speaks the
    utterance unless ``allow_standin`` is False (TASK-1678).
    """
    template, engine_voice = await select_voice_template(
        voice_id, registry=registry, strict=strict
    )
    if allow_standin:
        from bawthub.tts.standin import reply_voice

        template, engine_voice = await reply_voice(template, engine_voice)
    async for message in stream_engine_voice(
        template, engine_voice, text, session_kwargs=session_kwargs
    ):
        yield message


async def stream_engine_voice(
    template: BaseTTSProvider,
    engine_voice: str,
    text: str,
    *,
    session_kwargs: dict | None = None,
) -> AsyncGenerator[TTSMessage, None]:
    """Speak `text` with an already-resolved provider and engine voice.

    The one session path behind stream_utterance; auditioning a voice that is
    not in the catalog yet (TASK-1797) enters here with its engine value.
    """
    kwargs = dict(session_kwargs or {})
    kwargs["voice"] = engine_voice
    kwargs.setdefault("paced", False)
    session = template.new_session(**kwargs)

    async with session as tts:
        await tts.send(text)
        await tts.send_eos()
        async for message in tts:
            yield message


__all__ = [
    "VoiceUnavailableError",
    "resolve_engine_voice",
    "select_voice_template",
    "stream_engine_voice",
    "stream_utterance",
]
