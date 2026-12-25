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

import asyncio
from typing import AsyncGenerator, AsyncIterator, Callable

from bawthub.tts.base_provider import BaseTTSProvider, TTSMessage
from bawthub.tts.registry import TTSProviderRegistry, get_registry
from bawthub.tts.stream_line import open_stream
from bawthub.tts.voice_level import VoiceLevel

# Longest one utterance waits in line for a free speech stream.
STREAM_WAIT_S = 60.0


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


async def select_voice_template(
    voice_id: str,
    *,
    registry: TTSProviderRegistry | None = None,
    strict: bool = True,
) -> tuple[BaseTTSProvider, str]:
    """Resolve `voice_id` to a healthy provider template + engine voice value.

    Raises VoiceUnavailableError rather than speak in another voice. When not
    strict, a voice no catalog knows is tried on the default provider.
    """
    registry = registry or get_registry()
    template = await registry.select_template(voice_id, strict=strict)

    if template is None:
        raise VoiceUnavailableError(
            voice_id,
            registry.unavailable_reason(voice_id),
            retryable=registry.owns_voice(voice_id),
        )
    engine_voice = template.resolve_voice(voice_id)
    if problem := await template.voice_problem(engine_voice):
        raise VoiceUnavailableError(voice_id, problem)
    return template, engine_voice


async def stream_utterance(
    voice_id: str,
    text: str,
    *,
    registry: TTSProviderRegistry | None = None,
    strict: bool = True,
    session_kwargs: dict | None = None,
    allow_standin: bool = True,
    on_open: Callable[[], None] | None = None,
) -> AsyncIterator[TTSMessage]:
    """Synthesize one complete utterance, yielding TTSMessage values
    (audio chunks + word timings) as fast as the engine produces them.

    The session is unpaced: no realtime throttling, the consumer buffers.
    Timeout policy belongs to the caller — wrap in `asyncio.timeout()`, and
    use ``on_open`` to start a clock that shouldn't count the wait in line.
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
        template, engine_voice, text, session_kwargs=session_kwargs, on_open=on_open
    ):
        yield message


async def stream_engine_voice(
    template: BaseTTSProvider,
    engine_voice: str,
    text: str,
    *,
    session_kwargs: dict | None = None,
    on_open: Callable[[], None] | None = None,
) -> AsyncGenerator[TTSMessage, None]:
    """Speak `text` with an already-resolved provider and engine voice.

    The one session path behind stream_utterance; auditioning a voice that is
    not in the catalog yet (TASK-1797) enters here with its engine value.
    While the speech server is full it waits in line with the spoken replies,
    for at most ``STREAM_WAIT_S``.
    """
    # A preview of unsaved changes sounds unlike the saved voice: its level
    # neither fits nor should learn from it. The caller levels the clip.
    changed = set(session_kwargs or ()) - {"paced", "speed", "speech_rate"}
    provider = None if changed else getattr(template, "provider_name", None)
    level = VoiceLevel(provider, engine_voice)
    kwargs = dict(session_kwargs or {})
    kwargs["voice"] = engine_voice
    kwargs.setdefault("paced", False)
    limit = asyncio.timeout(STREAM_WAIT_S)
    try:
        async with limit:
            session, tts = await open_stream(
                template,
                lambda: template.new_session(**kwargs),
                server_down_s=0,
            )
    except TimeoutError as exc:
        if not limit.expired():
            raise
        raise VoiceUnavailableError(
            engine_voice, "Other speech is still playing. Try again.", retryable=True
        ) from exc

    try:
        if on_open is not None:
            on_open()
        await tts.send(text)
        await tts.send_eos()
        async for message in level.through(aiter(tts)):
            yield message
    finally:
        await session.__aexit__(None, None, None)


__all__ = [
    "VoiceUnavailableError",
    "select_voice_template",
    "stream_engine_voice",
    "stream_utterance",
]
