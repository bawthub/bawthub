"""Provider-agnostic TTS base classes and message types.

The framework allows multiple TTS backends (Moshi, Azure, ElevenLabs, ...) to
plug into BawtHub through a uniform async streaming interface. Providers emit
`TTSMessage` values — either audio chunks or word timings — without exposing
backend-specific protocol details to the rest of the app.
"""

from __future__ import annotations

import abc
from types import TracebackType
from typing import Any, AsyncIterator, Literal, Union

from pydantic import BaseModel, Field
from typing_extensions import Annotated

# ---------------------------------------------------------------------------
# Provider-agnostic message types
# ---------------------------------------------------------------------------


class TTSProviderError(RuntimeError):
    """A sanitized, operator-actionable speech failure safe to show to users."""


class TTSAudioChunk(BaseModel):
    """A chunk of synthesized PCM audio.

    `pcm` is float32 samples in the range [-1, 1]. `sample_rate` is the rate
    those samples are intended to be played back at, *not* a target rate to
    resample to. The pipeline downstream of the provider is responsible for
    rate conversion if necessary.
    """

    type: Literal["audio_chunk"] = "audio_chunk"
    pcm: list[float]
    sample_rate: int


class TTSWordTiming(BaseModel):
    """Timing for a single word emitted by the TTS engine.

    Times are in seconds, relative to the start of the synthesized utterance
    (i.e. the first audio sample), not wall-clock time.
    """

    type: Literal["word_timing"] = "word_timing"
    text: str
    start_s: float
    stop_s: float
    #: The engine gives no word times, so these are spread by length: close
    #: enough to find a sentence, not to light a word (TASK-4196).
    estimated: bool = False


def word_fields(word: TTSWordTiming) -> dict[str, object]:
    """A word as clients get it: `at` is seconds into its audio."""
    fields: dict[str, object] = {"text": word.text, "at": round(word.start_s, 3)}
    if word.estimated:
        fields["estimated"] = True
    return fields


TTSMessage = Annotated[
    Union[TTSAudioChunk, TTSWordTiming],
    Field(discriminator="type"),
]


# ---------------------------------------------------------------------------
# Voice metadata (provider-agnostic)
# ---------------------------------------------------------------------------


class VoiceInfo(BaseModel):
    """Provider-agnostic voice descriptor used by the registry to aggregate
    voice catalogs across providers.

    `extras` carries provider-specific metadata that the rest of the app
    might want to surface in the UI — locale/gender for Azure, sample-source
    descriptions for Moshi, etc. Keep it to JSON-safe primitives so the
    field round-trips through the FastAPI response model cleanly.
    """

    id: str
    name: str | None = None
    provider: str
    description: str | None = None
    extras: dict[str, str | int | float | bool | None] = Field(default_factory=dict)


class ProviderStatus(BaseModel):
    """Snapshot of a provider's configuration + health.

    Returned by `BaseTTSProvider.describe_status()` and aggregated by the
    registry's `/v1/tts/providers` endpoint. Anything operator-facing — env
    vars, endpoints, last probe outcome — should surface here. Secrets must
    NEVER be returned in plain form: use `redacted_credential` to expose just
    a fingerprint.
    """

    name: str
    configured: bool
    healthy: bool
    voice_count: int
    detail: str | None = None
    endpoint: str | None = None
    extras: dict[str, str | int | float | bool | None] = Field(default_factory=dict)


# ---------------------------------------------------------------------------
# Shared text preprocessing
# ---------------------------------------------------------------------------


def prepare_text_for_tts(text: str) -> str:
    """Default text preprocessor shared by all providers.

    Strips characters most TTS engines mispronounce or read literally (markdown
    emphasis markers, smart quotes, etc.). Providers can override
    `BaseTTSProvider.prepare_text` to layer additional rules.
    """
    text = text.strip()

    unpronounceable_chars = "*_`"
    for char in unpronounceable_chars:
        text = text.replace(char, "")

    # Smart quotes → straight quotes
    text = text.replace("“", '"').replace("”", '"')
    text = text.replace("‘", "'").replace("’", "'")
    # Common punctuation noise
    text = text.replace(" : ", " ")

    return text


# ---------------------------------------------------------------------------
# Provider ABC
# ---------------------------------------------------------------------------


class BaseTTSProvider(abc.ABC):
    """Abstract base class for streaming TTS providers.

    Lifecycle (use as an async context manager):

        async with provider:
            await provider.send("Hello, world.")
            await provider.send_eos()
            async for message in provider:
                ...

    Subclasses MUST implement:
      - `provider_name` (class attribute or property)
      - `_connect` / `_disconnect` (lifecycle hooks invoked by the context
        manager)
      - `send` / `send_eos` (text input)
      - `__aiter__` (audio + word-timing output)
      - `available_voices` (catalog query)
      - `_probe_availability` (health check)

    Optional attributes a caller may inspect for telemetry:
      - `received_samples` — total PCM samples received from the engine
      - `received_samples_yielded` — total PCM samples actually surfaced to
        the consumer (after any pacing buffer)
    """

    # ------------------------------------------------------------------
    # Identity
    # ------------------------------------------------------------------

    @property
    @abc.abstractmethod
    def provider_name(self) -> str:
        """Stable identifier for this provider (e.g. ``"moshi"``)."""

    # Providers with identity-sensitive cloned voices must never be silently
    # substituted, or selected as an unrelated provider's automatic fallback.
    exact_voice_required: bool = False

    # What someone must add before this provider can speak ("a Moshi voice
    # server"); None reads as "<Provider> connected".
    connection_needed: str | None = None

    def owns_voice(self, voice_id: str) -> bool:
        return any(v.id == voice_id for v in self.available_voices)

    def resolve_voice(self, voice_id: str) -> str:
        """The value the engine expects for a listed voice; its id by default."""
        return voice_id

    async def voice_problem(self, engine_voice: str) -> str | None:
        """Why the engine can't speak this voice, or None if it can."""
        return None

    # ------------------------------------------------------------------
    # Health / availability
    # ------------------------------------------------------------------

    # Subclasses can flip this from `_probe_availability`. Defaults to False
    # so the system fails closed: a provider must affirmatively prove it is
    # reachable before the registry will route to it.
    _last_known_available: bool = False

    @property
    def is_available(self) -> bool:
        """Last known availability. Use `probe_availability()` to refresh."""
        return self._last_known_available

    async def probe_availability(self) -> bool:
        """Run a fresh health check. Returns the new availability state and
        updates `is_available` for cheap subsequent reads.
        """
        try:
            self._last_known_available = await self._probe_availability()
        except Exception:
            self._last_known_available = False
        return self._last_known_available

    @abc.abstractmethod
    async def _probe_availability(self) -> bool:
        """Concrete health check. Should NOT raise — return False on failure.

        Implementations are expected to be cheap (sub-second) and may cache
        their own state. The registry will call this on demand and may ignore
        any exception that escapes.
        """

    # ------------------------------------------------------------------
    # Status snapshot (admin / health endpoint)
    # ------------------------------------------------------------------

    def describe_status(self) -> "ProviderStatus":
        """Snapshot the provider's current configuration + last-known health.

        Default implementation returns a minimal status; concrete providers
        should override to surface endpoints, region/key fingerprint, SDK
        availability, etc. — anything an operator needs to debug "why isn't
        my voice working" without shelling into the box.

        MUST NOT include secrets in plain form. Use a fingerprint (last 4
        chars / SHA prefix / "set"/"unset") instead.
        """
        return ProviderStatus(
            name=self.provider_name,
            configured=True,
            healthy=self.is_available,
            voice_count=len(self.available_voices),
        )

    # ------------------------------------------------------------------
    # Voice catalog
    # ------------------------------------------------------------------

    @property
    @abc.abstractmethod
    def available_voices(self) -> list[VoiceInfo]:
        """Voices this provider currently supports in the ordinary picker."""

    @property
    def full_voice_catalog(self) -> list[VoiceInfo]:
        """Discoverable voices for `all=true`; defaults to the ordinary catalog.

        Providers with a separate upstream discovery catalog override this
        without changing the curated picker or existing saved selections.
        """
        return self.available_voices

    async def refresh_catalog(self) -> None:
        """Re-populate `available_voices` from the provider's source of truth.

        Default implementation is a no-op for providers whose catalog is
        static (set at construction time). Cloud providers that expose a
        live voice-list API should override this to fetch and cache it.

        Should NOT raise on transient failures — log and keep the previous
        catalog in place. The registry calls this best-effort during boot
        and on operator request; callers cannot assume success.
        """
        return None

    async def refresh_voice_status(self) -> None:
        """Re-check per-voice playability (TASK-1791).

        A voice that this provider lists but can't really synthesize gets
        ``extras["unavailable_reason"]`` in `available_voices`; pickers show
        it as unavailable and `only_available` listings drop it. Default:
        every listed voice is playable. Must not raise.
        """
        return None

    # ------------------------------------------------------------------
    # Session factory
    # ------------------------------------------------------------------
    #
    # Provider instances served by the registry are long-lived "templates"
    # used for catalog lookups and health probes. Each call/turn needs a
    # FRESH, unconnected session because most engines hold per-call state
    # (websocket, audio queues). `new_session` returns
    # that fresh instance — also a `BaseTTSProvider`, ready for `async with`.

    @abc.abstractmethod
    def new_session(
        self,
        *,
        voice: str | None = None,
        **kwargs: Any,
    ) -> "BaseTTSProvider":
        """Return a freshly constructed, unconnected session.

        Concrete providers accept whatever per-call config they need
        (get_time, ...) via keyword arguments and ignore the rest.
        ``speech_rate`` is the bot's own speed (1.0 = normal; None follows
        the voice), used by engines that have one. The base method is
        abstract to force each provider to be explicit about what it accepts.
        """

    # ------------------------------------------------------------------
    # Lifecycle (async context manager)
    # ------------------------------------------------------------------

    async def __aenter__(self) -> "BaseTTSProvider":
        await self._connect()
        return self

    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        tb: TracebackType | None,
    ) -> None:
        await self._disconnect()

    @abc.abstractmethod
    async def _connect(self) -> None:
        """Open whatever transport this provider uses (websocket, HTTP/2, ...)."""

    @abc.abstractmethod
    async def _disconnect(self) -> None:
        """Tear down the transport. Must be idempotent and safe to call after
        a partially-failed connect."""

    # ------------------------------------------------------------------
    # Text input
    # ------------------------------------------------------------------

    def prepare_text(self, text: str) -> str:
        """Normalize text before sending to the engine. Override per-provider
        to add rules that suit a specific synthesizer's quirks.
        """
        return prepare_text_for_tts(text)

    def follow(self, previous: BaseTTSProvider) -> None:  # noqa: B027
        """Called when this session speaks the part of a reply after ``previous``.

        A provider that can only make one session's speech at a time uses it to
        make them in order.
        """

    @abc.abstractmethod
    async def send(self, text: str) -> None:
        """Stream a text fragment (typically a single word/token) for synthesis.

        Implementations should call `self.prepare_text(text)` (or apply their
        own equivalent normalization) before forwarding. Empty strings should
        be a no-op.
        """

    @abc.abstractmethod
    async def send_eos(self) -> None:
        """Signal end of input. Engines that need an explicit "flush" message
        emit it here; engines that don't can no-op.
        """

    # ------------------------------------------------------------------
    # Output
    # ------------------------------------------------------------------

    @abc.abstractmethod
    def __aiter__(self) -> AsyncIterator[TTSMessage]:
        """Yield audio chunks + word timings as the engine produces them.

        Iteration ends when the engine signals end-of-stream or the connection
        closes. Errors should surface as exceptions so the caller can decide
        whether to abort the turn or carry on without audio.
        """


__all__ = [
    "BaseTTSProvider",
    "ProviderStatus",
    "TTSAudioChunk",
    "TTSMessage",
    "TTSProviderError",
    "TTSWordTiming",
    "VoiceInfo",
    "prepare_text_for_tts",
]
