"""Azure Cognitive Services TTS provider.

Wraps Microsoft Azure's Speech SDK behind the `BaseTTSProvider` interface.
Audio is requested in raw 24 kHz 16-bit mono PCM to match BawtHub's pipeline
sample rate (`SAMPLE_RATE` in `bawthub.constants`); int16 → float32 happens
on the way to `TTSAudioChunk`.

Streaming model
---------------

Uses Azure's bidirectional text-stream synthesis API (websocket v2 endpoint:
`wss://{region}.tts.speech.microsoft.com/cognitiveservices/websocket/v2`).
Text fragments are pushed into a `SpeechSynthesisRequest` with
`TextStream` input type as they arrive from the LLM, and audio +
word_boundary events stream back as the engine produces them. No sentence
batching, no per-sentence startup cost, no pysbd dependency.

Word timings come from the `synthesis_word_boundary` event. Because there's
exactly one synthesis call per session, audio_offset values are absolute to
the start of the session's audio (no cumulative bookkeeping needed).

Real-time pacing is still done via a heap-keyed RealtimeQueue so the
consumer pipeline sees audio + word events at playback pace — the streaming
SDK can deliver a burst of audio faster than 1× real time, and we don't
want word_boundary subtitles flooding ahead of the audio they describe.

Optional dependencies
---------------------

`azure-cognitiveservices-speech` is imported lazily so the registry can
boot in environments where it isn't installed (e.g. CI, GPU-only setups).
`is_available` returns False in that case rather than raising — the
framework falls back to whatever other provider is healthy.
"""

from __future__ import annotations

import asyncio
import heapq
import logging
import os
import time
from dataclasses import dataclass
from typing import Any, AsyncIterator, Callable

import numpy as np

from bawthub.connections import (
    Connection,
    ConnectionSource,
    ConnectionUnavailable,
    boot_credentials,
    note_legacy_env,
    optional_field,
    refresh_credentials,
    require_field,
    resolve,
)
from bawthub.constants import FRAME_TIME_SEC, SAMPLE_RATE
from bawthub.timer import Stopwatch
from bawthub.tts.base_provider import (
    BaseTTSProvider,
    ProviderStatus,
    TTSAudioChunk,
    TTSMessage,
    TTSProviderError,
    TTSWordTiming,
    VoiceInfo,
)
from bawthub.tts.realtime_queue import RealtimeQueue

# TASK-176: per-voice + global SSML knobs (style, rate, pitch, etc.). The
# provider falls back to the streaming text fast-path when no overrides are
# active; SSML mode buffers tokens and submits one speak_ssml_async call per
# turn (Azure's TextStream input doesn't accept SSML).
from bawthub.tts.settings import AzureSettings, AzureVoiceConfig, get_store

logger = logging.getLogger(__name__)


# Azure default sample rate for `Raw24Khz16BitMonoPcm`; we assert this
# matches the pipeline's SAMPLE_RATE so a future change forces a review here.
_AZURE_SAMPLE_RATE = 24000
assert SAMPLE_RATE == _AZURE_SAMPLE_RATE, (
    f"AzureTTSProvider assumes pipeline SAMPLE_RATE={_AZURE_SAMPLE_RATE}, "
    f"got {SAMPLE_RATE}"
)

# 100-ns tick → seconds (Azure's "ticks" unit).
_TICKS_PER_SEC = 10_000_000

# Sentinel used to signal end-of-stream through the synth pipeline.
_EOS = object()


# Conservative starter catalog so the provider has something to advertise
# until TASK-173 plumbs in Azure's voice-list API. Voices here are widely
# available across Azure regions.
_DEFAULT_VOICE_CATALOG: list[VoiceInfo] = [
    VoiceInfo(
        id="en-US-JennyNeural",
        name="Jenny (US, female)",
        provider="azure",
        description="US English neural voice",
    ),
    VoiceInfo(
        id="en-US-GuyNeural",
        name="Guy (US, male)",
        provider="azure",
        description="US English neural voice",
    ),
    VoiceInfo(
        id="en-US-AriaNeural",
        name="Aria (US, female)",
        provider="azure",
        description="US English neural voice",
    ),
    VoiceInfo(
        id="en-GB-SoniaNeural",
        name="Sonia (UK, female)",
        provider="azure",
        description="British English neural voice",
    ),
    VoiceInfo(
        id="en-GB-RyanNeural",
        name="Ryan (UK, male)",
        provider="azure",
        description="British English neural voice",
    ),
]

DEFAULT_AZURE_VOICE = "en-US-Ava:DragonHDLatestNeural"

# Real-time pacing buffer (matches MoshiTTSProvider's AUDIO_BUFFER_SEC). Audio
# chunks are released this far ahead of "now" so WebRTC has a small jitter
# margin while still tracking real time. Without this, Azure dumps an entire
# sentence's worth of PCM at once and the consumer plays it back-to-back —
# which sounds like fast-forwarding because word_boundary events flood the
# transcript before the audio reaches the listener.
_AUDIO_BUFFER_SEC = FRAME_TIME_SEC * 4

# Voice catalog is fully data-driven (TASK-174 followup): the registry
# exposes the complete Azure /voices/list result and the admin layer chooses
# which voices appear in the picker, mirroring the voices.yaml/admin pattern
# Moshi already uses. No hardcoded "curated" list lives in this provider.

# Voice list TTL — Azure's catalog changes only when Microsoft adds voices,
# so a long cache is fine. 24h means an admin who sees a missing voice in
# the picker gets a fix on the next day's restart, which is acceptable.
_VOICE_LIST_TTL_SEC = 24 * 60 * 60

# TASK-3669: the token-endpoint probe is a billed Azure call. The registry
# re-probes every few seconds on any health read (the system-health timer
# alone is once a minute), which drained a free-tier quota with no speech at
# all. Reuse a probe result for hours per key+region instead.
_PROBE_TTL_SEC = float(os.environ.get("BAWTHUB_AZURE_PROBE_TTL_SEC", str(6 * 60 * 60)))
_FAILED_PROBE_TTL_SEC = 15 * 60

# Module-level cache so all sessions across the process share the result —
# Azure rate-limits the /voices/list endpoint and we don't want to hit it
# once per session-startup.
_voice_list_cache: dict[str, tuple[float, list[VoiceInfo]]] = {}
_voice_list_lock = asyncio.Lock()


@dataclass(frozen=True)
class AzureCredentials:
    """Azure Speech credentials: a key plus a region and/or a custom endpoint."""

    key: str
    region: str | None
    endpoint: str | None

    def __repr__(self) -> str:  # never print the key
        return f"AzureCredentials(region={self.region!r}, endpoint={self.endpoint!r})"


def _redact_key(key: str | None) -> str:
    """Render a credential as a status-safe fingerprint.

    Avoids leaking the full key into admin endpoints or logs while still
    giving operators enough to confirm WHICH key is loaded ("…ab1c" vs the
    expected "…f3d2"). Keys shorter than 8 chars are treated as malformed
    and shown only as their length.
    """
    if not key:
        return "<unset>"
    if len(key) < 8:
        return f"<len={len(key)}>"
    return f"…{key[-4:]}"


def _have_sdk() -> bool:
    """Cheap check that the Azure Speech SDK is importable."""
    try:
        import azure.cognitiveservices.speech as speechsdk

        return speechsdk is not None
    except Exception:
        return False


# ---------------------------------------------------------------------------
# SSML construction (TASK-176)
# ---------------------------------------------------------------------------

# Voices that publish RolePlayList in /voices/list — we surface this as
# extras["supports_role"] so the admin UI can disable the role dropdown for
# voices that ignore it. (Hardcoding falls back to "off" — set in extras
# from refresh_catalog.)

_SSML_NS = "http://www.w3.org/2001/10/synthesis"
_MSTTS_NS = "https://www.w3.org/2001/mstts"


def _xml_escape(text: str) -> str:
    """XML-escape user content for safe interpolation into SSML."""
    return (
        text.replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
        .replace("'", "&apos;")
    )


def _has_voice_override(cfg: "AzureVoiceConfig | None") -> bool:
    if cfg is None:
        return False
    return bool(cfg.style or cfg.role or cfg.style_degree is not None)


def speech_rate_attr(rate: float | None) -> str | None:
    """Azure relative rate for a speed multiplier: 1.15 -> "+15%"; 1.0 -> None."""
    if rate is None:
        return None
    percent = round((float(rate) - 1.0) * 100)
    return f"{percent:+d}%" if percent else None


def _has_global_override(settings: "AzureSettings | None") -> bool:
    if settings is None:
        return False
    return bool(
        settings.default_rate
        or settings.default_pitch
        or settings.default_volume
        or settings.default_range
        or settings.silence_leading_ms
        or settings.silence_tailing_ms
        or settings.silence_sentence_boundary_ms
        or settings.break_strength
        or settings.effect
    )


def _build_ssml(
    text: str,
    voice_name: str,
    voice_config: "AzureVoiceConfig | None",
    settings: "AzureSettings | None",
    *,
    locale: str = "en-US",
) -> str:
    """Wrap ``text`` in an SSML envelope reflecting the active overrides.

    The output is valid against Azure's SSML schema and contains ONLY the
    elements that have non-default values, so the SDK has the smallest
    possible parse surface and no surprises from empty attributes.
    """
    body = _xml_escape(text)

    # <prosody> wrapper if any global prosody knob is set.
    prosody_attrs: list[str] = []
    if settings is not None:
        if settings.default_rate:
            prosody_attrs.append(f'rate="{_xml_escape(settings.default_rate)}"')
        if settings.default_pitch:
            prosody_attrs.append(f'pitch="{_xml_escape(settings.default_pitch)}"')
        if settings.default_volume:
            prosody_attrs.append(f'volume="{_xml_escape(settings.default_volume)}"')
        if settings.default_range:
            prosody_attrs.append(f'range="{_xml_escape(settings.default_range)}"')
    if prosody_attrs:
        body = f"<prosody {' '.join(prosody_attrs)}>{body}</prosody>"

    # <mstts:express-as> wrapper for style / role.
    if voice_config is not None and (
        voice_config.style or voice_config.role or voice_config.style_degree is not None
    ):
        express_attrs: list[str] = []
        if voice_config.style:
            express_attrs.append(f'style="{_xml_escape(voice_config.style)}"')
        if voice_config.style_degree is not None:
            # Clamp to Azure's documented range.
            sd = max(0.01, min(2.0, float(voice_config.style_degree)))
            express_attrs.append(f'styledegree="{sd}"')
        if voice_config.role:
            express_attrs.append(f'role="{_xml_escape(voice_config.role)}"')
        body = f"<mstts:express-as {' '.join(express_attrs)}>{body}</mstts:express-as>"

    # <mstts:silence> elements. These go INSIDE the voice tag, before the
    # body (Azure applies them to the rest of the voice's input).
    silence_tags: list[str] = []
    if settings is not None:
        if settings.silence_leading_ms:
            silence_tags.append(
                f'<mstts:silence type="Leading-exact" '
                f'value="{int(settings.silence_leading_ms)}ms"/>'
            )
        if settings.silence_sentence_boundary_ms:
            silence_tags.append(
                f'<mstts:silence type="Sentenceboundary-exact" '
                f'value="{int(settings.silence_sentence_boundary_ms)}ms"/>'
            )
        if settings.silence_tailing_ms:
            silence_tags.append(
                f'<mstts:silence type="Tailing-exact" '
                f'value="{int(settings.silence_tailing_ms)}ms"/>'
            )
    silence_block = "".join(silence_tags)

    # <voice> attributes — name + optional effect.
    voice_attrs = [f'name="{_xml_escape(voice_name)}"']
    if settings is not None and settings.effect and settings.effect != "none":
        voice_attrs.append(f'effect="{_xml_escape(settings.effect)}"')

    return (
        f'<speak version="1.0" xmlns="{_SSML_NS}" xmlns:mstts="{_MSTTS_NS}" '
        f'xml:lang="{_xml_escape(locale)}">'
        f"<voice {' '.join(voice_attrs)}>"
        f"{silence_block}{body}"
        f"</voice></speak>"
    )


class AzureTTSProvider(BaseTTSProvider):
    """Azure Cognitive Services Speech implementation of `BaseTTSProvider`.

    Construct via `AzureTTSProvider.from_settings()` for the registry path, or
    directly with explicit `speech_key` / `speech_region` for tests.
    """

    def __init__(
        self,
        *,
        speech_key: str | None = None,
        speech_region: str | None = None,
        speech_endpoint: str | None = None,
        voice: str | None = None,
        voice_catalog: list[VoiceInfo] | None = None,
        get_time: Callable[[], float] | None = None,
        # paced=False drains the heap as fast as audio arrives (buffered
        # render/utterance consumers); True releases at wall-clock pace.
        paced: bool = True,
        # TASK-176: per-voice + global overrides for SSML synthesis. When
        # both are None / empty the provider takes the streaming text fast
        # path. When either has any non-default field the session switches
        # to the buffered-SSML path. Templates are constructed without
        # these (registry path); session instances inherit from the
        # template OR receive explicit overrides via new_session for
        # preview-with-overrides flows.
        voice_config: "AzureVoiceConfig | None" = None,
        provider_settings: "AzureSettings | None" = None,
        # TASK-1476: re-reads credentials from llm-bawt on each health probe
        # so a rotated, revoked or late-arriving connection takes effect.
        # None for session instances and tests (credentials are fixed).
        credentials: "Callable[[], AzureCredentials | None] | None" = None,
        # TASK-2788: the caller's speed choice (1.0 = normal). It wins over
        # the stored default rate and works on both streaming and SSML paths.
        speech_rate: float | None = None,
    ):
        self._credentials = credentials
        self._speech_rate = speech_rate
        self.speech_key = speech_key
        self.speech_region = speech_region
        self.speech_endpoint = speech_endpoint
        self.voice = voice or DEFAULT_AZURE_VOICE
        self._voice_catalog = (
            voice_catalog if voice_catalog is not None else list(_DEFAULT_VOICE_CATALOG)
        )
        # Lazily resolved at session-connect time so admin-state edits made
        # AFTER the registry was built still apply on the next turn.
        self._voice_config = voice_config
        self._provider_settings = provider_settings
        # TASK-3669: set by the probe when Azure rejects the key for quota.
        self._quota_paused = False
        # TASK-3669: last billed probe: ((key, region), monotonic time, result).
        self._probe_cache: tuple[tuple[str, str], float, bool] | None = None

        # Lazily-bound SDK handles (populated in _connect).
        self._sdk: Any = None
        self._synthesizer: Any = None
        # Held reference to the warm Connection so it doesn't get GC'd. The
        # SDK closes the underlying websocket when the Connection object is
        # collected, which would defeat the pre-connect optimization.
        self._connection: Any = None
        # The streaming request — text fragments go into its input_stream.
        self._request: Any = None
        # speak_async returns a future-like result; we drive it to completion
        # in a background asyncio task so we know when to signal EOS to
        # __aiter__ without blocking the send/aiter coroutines.
        self._speak_drain_task: asyncio.Task[None] | None = None
        self._loop: asyncio.AbstractEventLoop | None = None

        # Real-time pacing queue. SDK callbacks (background threads) bounce
        # through `_enqueue_paced` on the event loop and land in this heap
        # keyed by audio time. `__aiter__` drains it at real-time pace so
        # the consumer never outruns playback. Audio chunks release
        # `_AUDIO_BUFFER_SEC` ahead of "now" for jitter margin; word
        # boundaries release at their exact audio time so subtitles sync to
        # the played audio.
        self._get_time = get_time
        self.paced = paced
        self._paced_queue: RealtimeQueue[TTSMessage] = RealtimeQueue(get_time=get_time)
        # Edge-triggered wake-up for __aiter__: cleared before each wait,
        # set on each enqueue / EOS. Avoids the stale-wake bug a Queue would
        # introduce.
        self._notify: asyncio.Event = asyncio.Event()
        self._eos_signaled: bool = False
        # Set when synthesis fails; __aiter__ raises it after draining so
        # an engine failure never ends the stream as silent success.
        self._error: str | None = None

        # Telemetry counters mirroring MoshiTTSProvider so the handler's
        # debug dashboard works without provider-specific branches.
        self.received_samples = 0
        self.received_samples_yielded = 0
        self.time_since_first_text_sent = Stopwatch(autostart=False)
        self.waiting_first_audio = True
        # Thread-safe wall-clock anchor for first-text-sent. Stopwatch's
        # time() uses asyncio.get_event_loop().time() which raises when
        # read from the SDK background thread; this lets us compute TTFT
        # in `_on_synthesizing` without bouncing through call_soon.
        self._first_text_sent_monotonic: float | None = None

        # SSML buffered-mode state (TASK-176). Populated only when
        # `_use_ssml=True` at session start; harmless otherwise.
        self._use_ssml = False
        self._ssml_text_buffer: list[str] = []

        self._closed = False

    # ------------------------------------------------------------------
    # Identity / catalog
    # ------------------------------------------------------------------

    supports_speech_rate = True

    @property
    def provider_name(self) -> str:
        return "azure"

    @property
    def available_voices(self) -> list[VoiceInfo]:
        return list(self._voice_catalog)

    def set_voice_catalog(self, voices: list[VoiceInfo]) -> None:
        self._voice_catalog = list(voices)

    async def refresh_catalog(self) -> None:
        """Fetch the live Azure voice list, falling back to the static
        starter catalog on failure.

        Caches per-region for `_VOICE_LIST_TTL_SEC` (24h by default) so a
        process restart is the only routine source of repeat fetches.
        Best-effort: if the API call fails, the existing catalog is kept.
        """
        cache_key = self.speech_region or self.speech_endpoint or "<none>"
        async with _voice_list_lock:
            entry = _voice_list_cache.get(cache_key)
            if entry is not None:
                cached_at, voices = entry
                if (time.monotonic() - cached_at) < _VOICE_LIST_TTL_SEC:
                    self._voice_catalog = list(voices)
                    return

            voices = await self._fetch_voice_list()
            if voices is None:
                # Keep whatever we already have. The starter catalog from
                # __init__ remains in place if this is the first attempt.
                logger.debug("Azure /voices/list fetch failed; keeping starter catalog")
                return

            _voice_list_cache[cache_key] = (time.monotonic(), voices)
            self._voice_catalog = list(voices)
            logger.info(
                "Azure catalog: %d voices loaded for region %s", len(voices), cache_key
            )

    async def _fetch_voice_list(self) -> list[VoiceInfo] | None:
        """Hit Azure's voice-list endpoint and shape the result into VoiceInfo.

        Returns None on failure so the caller can preserve any existing
        catalog. Endpoint:
          GET https://{region}.tts.speech.microsoft.com/cognitiveservices/voices/list
        """
        if not self.speech_key:
            return None
        if not self.speech_region and not self.speech_endpoint:
            return None
        try:
            import httpx
        except ImportError:
            return None

        if self.speech_endpoint:
            base = self.speech_endpoint.rstrip("/")
        else:
            base = f"https://{self.speech_region}.tts.speech.microsoft.com"
        url = f"{base}/cognitiveservices/voices/list"

        try:
            async with asyncio.timeout(5.0):
                async with httpx.AsyncClient() as client:
                    r = await client.get(
                        url,
                        headers={"Ocp-Apim-Subscription-Key": self.speech_key},
                    )
                    if r.status_code != 200:
                        logger.warning(
                            "Azure voices/list returned %d: %s",
                            r.status_code,
                            r.text[:200],
                        )
                        return None
                    raw = r.json()
        except (TimeoutError, httpx.HTTPError, OSError) as exc:
            logger.warning("Azure voices/list fetch failed: %r", exc)
            return None

        out: list[VoiceInfo] = []
        for entry in raw:
            if not isinstance(entry, dict):
                continue
            short_name = entry.get("ShortName")
            if not short_name:
                continue
            voice_id = str(short_name)
            role_play_list = entry.get("RolePlayList") or []
            out.append(
                VoiceInfo(
                    id=voice_id,
                    name=str(entry.get("DisplayName") or short_name),
                    provider="azure",
                    description=str(entry.get("LocalName") or ""),
                    extras={
                        "locale": str(entry.get("Locale", "")),
                        "gender": str(entry.get("Gender", "")),
                        "voice_type": str(entry.get("VoiceType", "")),
                        "sample_rate_hertz": int(entry.get("SampleRateHertz") or 0),
                        "style_list": ",".join(
                            str(s) for s in (entry.get("StyleList") or [])
                        ),
                        # TASK-176: list of role names this voice accepts on
                        # mstts:express-as. Empty for voices that ignore it.
                        # Frontend uses presence of this list to enable the
                        # role dropdown in the per-voice config card.
                        "role_list": ",".join(str(r) for r in role_play_list),
                        "supports_role": bool(role_play_list),
                        "status": str(entry.get("Status", "")),
                    },
                )
            )
        return out

    # ------------------------------------------------------------------
    # Status snapshot
    # ------------------------------------------------------------------

    def describe_status(self) -> ProviderStatus:
        configured = bool(self.speech_key) and bool(
            self.speech_region or self.speech_endpoint
        )
        sdk_ok = _have_sdk()

        if not configured:
            detail = "Connect Azure Speech in llm-bawt (key plus region or endpoint)"
        elif not sdk_ok:
            detail = "azure-cognitiveservices-speech is not installed"
        elif not self.is_available and self._quota_paused:
            detail = "Paused: Azure Speech call quota exhausted; retries automatically"
        elif not self.is_available:
            detail = "Last health probe failed (key rejected? region unreachable?)"
        else:
            detail = None

        return ProviderStatus(
            name=self.provider_name,
            configured=configured,
            healthy=self.is_available,
            voice_count=len(self._voice_catalog),
            endpoint=self.speech_endpoint
            or (
                f"https://{self.speech_region}.tts.speech.microsoft.com"
                if self.speech_region
                else None
            ),
            detail=detail,
            extras={
                "region": self.speech_region or "<unset>",
                "default_voice": self.voice,
                "key": _redact_key(self.speech_key),
                "sdk_installed": sdk_ok,
                "streaming_mode": "text-stream-v2",
                "paused": bool(self._quota_paused and not self.is_available),
            },
        )

    # ------------------------------------------------------------------
    # Construction helpers
    # ------------------------------------------------------------------

    @classmethod
    def from_settings(
        cls, client: ConnectionSource | None = None
    ) -> "AzureTTSProvider | None":
        """Build the registry template, or return None when Azure Speech is
        not configured anywhere.

        Credentials come from llm-bawt's ``integration/azure-speech``
        connection (TASK-1476): ``secret.key`` plus ``meta.region`` and/or
        ``meta.endpoint``. ``AZURE_SPEECH_KEY`` with ``AZURE_SPEECH_REGION``
        or ``AZURE_SPEECH_ENDPOINT`` is a deprecated fallback used only when
        llm-bawt has no such connection. A connection that exists but cannot
        be read registers the provider unavailable; the health probe retries.

        SDK availability is *not* checked here — that's a runtime concern
        surfaced via `is_available`/`_probe_availability`. The registry calls
        this at boot and we want a missing SDK to result in
        `is_available=False`, not a refusal to register.
        """
        key_name = "integration/azure-speech"

        def from_connection(conn: Connection) -> AzureCredentials:
            creds = AzureCredentials(
                key=require_field(key_name, conn, "secret", "key"),
                region=optional_field(conn, "meta", "region"),
                endpoint=optional_field(conn, "meta", "endpoint"),
            )
            if not creds.region and not creds.endpoint:
                raise ConnectionUnavailable(key_name, "malformed")
            return creds

        def legacy_env() -> AzureCredentials | None:
            note_legacy_env(
                key_name,
                ["AZURE_SPEECH_KEY", "AZURE_SPEECH_REGION", "AZURE_SPEECH_ENDPOINT"],
            )
            key = (os.environ.get("AZURE_SPEECH_KEY") or "").strip()
            region = (os.environ.get("AZURE_SPEECH_REGION") or "").strip() or None
            endpoint = (os.environ.get("AZURE_SPEECH_ENDPOINT") or "").strip() or None
            if not key or (not region and not endpoint):
                return None
            return AzureCredentials(key=key, region=region, endpoint=endpoint)

        def credentials() -> AzureCredentials | None:
            return resolve(
                key_name,
                client=client,
                from_connection=from_connection,
                from_env=legacy_env,
            )

        configured, creds = boot_credentials(credentials)
        if not configured:
            return None
        provider = cls(credentials=credentials)
        provider._apply_credentials(creds)
        return provider

    def _apply_credentials(self, creds: "AzureCredentials | None") -> None:
        self.speech_key = creds.key if creds else None
        self.speech_region = creds.region if creds else None
        self.speech_endpoint = creds.endpoint if creds else None

    # ------------------------------------------------------------------
    # Health
    # ------------------------------------------------------------------

    async def _probe_availability(self) -> bool:
        if self._credentials is not None:
            self._apply_credentials(await refresh_credentials(self._credentials))
        if not self.speech_key:
            return False
        if not self.speech_region and not self.speech_endpoint:
            return False
        if not _have_sdk():
            logger.debug("Azure provider: SDK not installed; reporting unavailable")
            return False
        # Cheap REST check against the token endpoint — verifies key + region
        # without spinning up a websocket. If a custom endpoint is set we
        # skip the REST check (we don't know the auth scheme) and trust that
        # configured endpoints are reachable.
        if self.speech_endpoint and not self.speech_region:
            return True
        ident = (self.speech_key, self.speech_region or "")
        cached = self._probe_cache
        if (
            cached is not None
            and cached[0] == ident
            and time.monotonic() - cached[1] < self._probe_ttl(cached[2])
        ):
            return cached[2]
        ok = await self._probe_token_endpoint(self.speech_key)
        self._probe_cache = (ident, time.monotonic(), ok)
        return ok

    def _probe_ttl(self, ok: bool) -> float:
        # A plain failure (network blip, bad key) is re-checked sooner so a
        # fixed key or a passing outage doesn't sit out of routing for hours.
        if ok or self._quota_paused:
            return _PROBE_TTL_SEC
        return min(_PROBE_TTL_SEC, _FAILED_PROBE_TTL_SEC)

    async def _probe_token_endpoint(self, key: str) -> bool:
        """One billed issueToken call; sets `_quota_paused` on a quota 403."""
        self._quota_paused = False
        try:
            import httpx  # already a transitive dep via fastapi
        except ImportError:
            return True  # don't fail just because we can't deep-check
        url = f"https://{self.speech_region}.api.cognitive.microsoft.com/sts/v1.0/issueToken"
        try:
            async with asyncio.timeout(2.0):
                async with httpx.AsyncClient() as client:
                    r = await client.post(
                        url,
                        headers={"Ocp-Apim-Subscription-Key": key},
                    )
                    # TASK-3669: an exhausted free-tier quota is an external
                    # billing pause, not an outage; remember it so health
                    # reports the provider paused instead of degraded.
                    self._quota_paused = (
                        r.status_code == 403 and "quota" in r.text.lower()
                    )
                    return r.status_code == 200
        except (TimeoutError, httpx.HTTPError, OSError) as exc:
            logger.debug("Azure token probe failed: %r", exc)
            return False
        except Exception as exc:  # pragma: no cover - defensive
            logger.warning("Unexpected Azure probe error: %r", exc)
            return False

    # ------------------------------------------------------------------
    # Session factory
    # ------------------------------------------------------------------

    def new_session(
        self,
        *,
        voice: str | None = None,
        recorder: Any = None,  # noqa: ARG002 - unused; here to match registry contract
        get_time: Callable[[], float] | None = None,
        # TASK-176: optional per-call overrides. The /v1/tts/preview endpoint
        # passes these to preview a tweak without saving it; runtime synth
        # leaves them None and the session reads stored settings at _connect.
        voice_config: "AzureVoiceConfig | None" = None,
        provider_settings: "AzureSettings | None" = None,
        paced: bool = True,
        speech_rate: float | None = None,
        **_unused: Any,
    ) -> "AzureTTSProvider":
        return AzureTTSProvider(
            speech_key=self.speech_key,
            speech_region=self.speech_region,
            speech_endpoint=self.speech_endpoint,
            voice=voice if voice is not None else self.voice,
            voice_catalog=self._voice_catalog,
            get_time=get_time,
            paced=paced,
            voice_config=voice_config,
            provider_settings=provider_settings,
            speech_rate=speech_rate,
        )

    # ------------------------------------------------------------------
    # SSML override resolution
    # ------------------------------------------------------------------

    def _resolve_overrides(
        self,
    ) -> tuple["AzureVoiceConfig | None", "AzureSettings | None"]:
        """Resolve effective voice + provider overrides for this session.

        Explicit constructor args win — that's how preview-with-overrides
        works. Otherwise the stored per-voice config (TtsVoice row) and the
        global AzureSettings apply; with no overrides set the session takes
        the streaming fast path.
        """
        cfg = self._voice_config
        settings = self._provider_settings
        store = get_store()  # cached snapshot; never a DB hit per synth
        if cfg is None:
            curated = store.voice("azure", self.voice)
            cfg = AzureVoiceConfig.model_validate(curated.config) if curated else None
        if settings is None:
            settings = store.get(AzureSettings)
        return cfg, settings

    # ------------------------------------------------------------------
    # Lifecycle
    # ------------------------------------------------------------------

    async def _connect(self) -> None:
        if not _have_sdk():
            raise RuntimeError(
                "azure-cognitiveservices-speech is not installed; cannot start "
                "AzureTTSProvider"
            )

        import azure.cognitiveservices.speech as speechsdk  # type: ignore

        self._sdk = speechsdk

        # Decide path: streaming text (fast) vs buffered SSML (overrides).
        voice_cfg, settings = self._resolve_overrides()
        self._voice_config = voice_cfg
        self._provider_settings = settings
        self._use_ssml = _has_voice_override(voice_cfg) or _has_global_override(
            settings
        )
        # TASK-2788: the caller's speed rides the streaming request's rate,
        # so it never forces the slower buffered SSML path on its own.
        rate = speech_rate_attr(self._speech_rate)
        if rate is not None:
            logger.info("Azure speech rate %s for voice=%s", rate, self.voice)
            if self._use_ssml:
                self._provider_settings = (settings or AzureSettings()).model_copy(
                    update={"default_rate": rate}
                )

        # Endpoint selection — the websocket v2 path is required for the
        # TextStream input type, but it doesn't fire synthesis_completed
        # events for speak_ssml_async calls. SSML mode uses the legacy
        # wss endpoint so completion events flow correctly.
        if self.speech_endpoint:
            endpoint = self.speech_endpoint
        elif self._use_ssml:
            endpoint = (
                f"wss://{self.speech_region}.tts.speech.microsoft.com"
                "/cognitiveservices/websocket/v1"
            )
        else:
            endpoint = (
                f"wss://{self.speech_region}.tts.speech.microsoft.com"
                "/cognitiveservices/websocket/v2"
            )

        if self._use_ssml:
            # SpeechConfig built from a region (vs endpoint) gets cleaner
            # default routing for non-streaming SSML calls — the SDK picks
            # the right endpoint internally.
            config = (
                speechsdk.SpeechConfig(
                    subscription=self.speech_key, region=self.speech_region
                )
                if self.speech_region
                else speechsdk.SpeechConfig(
                    subscription=self.speech_key, endpoint=endpoint
                )
            )
        else:
            config = speechsdk.SpeechConfig(
                subscription=self.speech_key, endpoint=endpoint
            )
        config.set_speech_synthesis_output_format(
            speechsdk.SpeechSynthesisOutputFormat.Raw24Khz16BitMonoPcm
        )
        config.speech_synthesis_voice_name = self.voice

        # Bump the SDK's frame timeout + RTF threshold so we don't get
        # cancelled if the upstream LLM stalls between tokens. Values from
        # the official text-stream sample.
        config.set_property(
            speechsdk.PropertyId.SpeechSynthesis_FrameTimeoutInterval,
            "100000000",
        )
        config.set_property(
            speechsdk.PropertyId.SpeechSynthesis_RtfTimeoutThreshold,
            "10",
        )

        # `audio_config=None` keeps audio in-process: we receive bytes via
        # the synthesizing event instead of the SDK trying to play through a
        # speaker.
        self._synthesizer = speechsdk.SpeechSynthesizer(
            speech_config=config, audio_config=None
        )

        self._loop = asyncio.get_running_loop()

        self._synthesizer.synthesizing.connect(self._on_synthesizing)
        self._synthesizer.synthesis_word_boundary.connect(self._on_word_boundary)
        # synthesis_completed fires once the SDK has flushed the final audio
        # chunk. We use it as the authoritative EOS in SSML mode because
        # speak_ssml_async's future on the websocket-v2 endpoint sometimes
        # blocks forever on .get() — relying on the event sidesteps that.
        self._synthesizer.synthesis_completed.connect(self._on_synthesis_completed)
        self._synthesizer.synthesis_canceled.connect(self._on_synthesis_canceled)

        # Pre-connect the websocket so the TLS + protocol-upgrade handshake
        # finishes BEFORE the first text token arrives from the LLM. Without
        # this the handshake is racing against the LLM's first-token time
        # and shows up as ~100-200ms of perceived startup latency. The
        # Connection object's lifetime needs to outlive the synthesizer for
        # the warm connection to stick, so we keep a reference.
        self._connection = speechsdk.Connection.from_speech_synthesizer(
            self._synthesizer
        )
        try:
            self._connection.open(True)
        except Exception:
            logger.exception("Azure pre-connect failed; falling back to lazy connect")

        if self._use_ssml:
            # SSML mode: defer speak_ssml_async until send_eos. We can't
            # stream tokens into an SSML synthesis call (Azure doesn't
            # support that input type), so we buffer everything and send
            # one shot at EOS. TTFT is necessarily worse here, but the
            # operator chose to set overrides — that tradeoff is on them.
            logger.info(
                "Azure SSML mode active for voice=%s (overrides: voice=%s, global=%s)",
                self.voice,
                _has_voice_override(voice_cfg),
                _has_global_override(settings),
            )
        else:
            # Streaming text mode (fast path). Open the streaming request
            # and kick off speak_async right away. Audio + word_boundary
            # events start flowing as soon as the first write() lands in
            # the input_stream.
            self._request = speechsdk.SpeechSynthesisRequest(
                input_type=speechsdk.SpeechSynthesisRequestInputType.TextStream
            )
            if rate is not None:
                self._request.rate = rate
            speak_future = self._synthesizer.speak_async(self._request)
            self._speak_drain_task = asyncio.create_task(
                self._drain_speak(speak_future), name="azure-tts-speak-drain"
            )

    async def _drain_speak(self, speak_future: Any) -> None:
        """Await the SDK's speak_async/speak_ssml_async future and signal EOS.

        Shared by both streaming and SSML modes — they only differ in WHO
        kicks off the synth call. When the future resolves (either after
        ``input_stream.close()`` for streaming, or naturally for SSML),
        we set ``_eos_signaled`` so ``__aiter__`` drains and returns.
        """
        try:
            result = await asyncio.to_thread(speak_future.get)
            completed = self._sdk.ResultReason.SynthesizingAudioCompleted
            if result.reason != completed:
                details = getattr(result, "cancellation_details", None)
                logger.error(
                    "Azure synth ended reason=%s details=%s",
                    result.reason,
                    getattr(details, "error_details", details),
                )
                self._fail("Azure speech synthesis did not complete.")
        except Exception:
            logger.exception("Azure synth task failed")
            self._fail("Azure speech synthesis failed.")
        finally:
            self._eos_signaled = True
            self._notify.set()

    async def _disconnect(self) -> None:
        if self._closed:
            return
        self._closed = True
        # Streaming mode: close the input_stream if it's still open. SSML
        # mode has no input_stream — the speak_ssml_async future drives
        # itself to completion once the SSML payload has been spoken.
        if self._request is not None:
            try:
                self._request.input_stream.close()
            except Exception:
                logger.debug(
                    "Azure input_stream.close() raised on shutdown", exc_info=True
                )
        if self._speak_drain_task is not None:
            try:
                async with asyncio.timeout(5.0):
                    await self._speak_drain_task
            except (TimeoutError, asyncio.CancelledError):
                self._speak_drain_task.cancel()
        self._speak_drain_task = None
        # Drop SDK refs and let GC tear down handles. SpeechSynthesizer has
        # no public close. Closing the Connection explicitly is polite even
        # though dropping the ref would also tear it down.
        if self._connection is not None:
            try:
                self._connection.close()
            except Exception:
                logger.debug("Azure connection.close raised", exc_info=True)
        self._connection = None
        self._synthesizer = None
        self._request = None

    # ------------------------------------------------------------------
    # Text input — push directly into the streaming request's input stream.
    # ------------------------------------------------------------------

    async def send(self, text: str) -> None:
        if self._closed:
            return
        prepared = self.prepare_text(text)
        if not prepared.strip():
            return
        self.time_since_first_text_sent.start_if_not_started()
        if self._first_text_sent_monotonic is None:
            self._first_text_sent_monotonic = time.monotonic()

        if self._use_ssml:
            # Buffer for the single SSML synth call we'll fire at EOS.
            self._ssml_text_buffer.append(prepared)
            return

        if self._request is None:
            return
        # Append a trailing space so consecutive token writes don't run
        # together word-boundary-wise. SDK handles whitespace cleanup.
        try:
            self._request.input_stream.write(prepared + " ")
        except Exception:
            logger.exception("Azure input_stream.write failed")
            self._fail("Azure speech input failed.")
            self._signal_eos()

    async def send_eos(self) -> None:
        if self._closed:
            return

        if self._use_ssml:
            # Build SSML from the buffer, fire one speak_ssml_async, then
            # let the drain task signal EOS to __aiter__ as in streaming.
            if self._synthesizer is None or self._sdk is None:
                return
            full_text = " ".join(t.strip() for t in self._ssml_text_buffer if t.strip())
            self._ssml_text_buffer.clear()
            if not full_text:
                # Nothing to synthesize — just signal EOS so __aiter__
                # exits cleanly.
                self._eos_signaled = True
                self._notify.set()
                return
            ssml = _build_ssml(
                full_text,
                voice_name=self.voice,
                voice_config=self._voice_config,
                settings=self._provider_settings,
            )
            logger.debug("Azure SSML payload (%d chars): %s", len(ssml), ssml[:300])
            try:
                speak_future = self._synthesizer.speak_ssml_async(ssml)
            except Exception:
                logger.exception("Azure speak_ssml_async failed")
                self._fail("Azure speech synthesis failed to start.")
                self._eos_signaled = True
                self._notify.set()
                return
            self._speak_drain_task = asyncio.create_task(
                self._drain_speak(speak_future), name="azure-tts-speak-ssml-drain"
            )
            return

        if self._request is None:
            return
        # Streaming mode: closing the input_stream tells the SDK "no more
        # text" — it finishes synthesizing whatever's in flight and
        # resolves the speak_async future, which our drain task awaits.
        try:
            self._request.input_stream.close()
        except Exception:
            logger.exception("Azure input_stream.close failed")
            self._fail("Azure speech input failed.")
            self._signal_eos()

    # ------------------------------------------------------------------
    # Azure SDK event handlers (run on SDK background threads)
    # ------------------------------------------------------------------

    def _on_synthesizing(self, evt: Any) -> None:
        # `evt.result.audio_data` is the bytes produced in *this* event, not
        # cumulative. Empty buffers happen at boundary events; ignore them.
        try:
            data = evt.result.audio_data
        except Exception:
            return
        if not data:
            return

        # int16 little-endian → float32 in [-1, 1]
        arr = np.frombuffer(data, dtype=np.int16).astype(np.float32) / 32768.0
        n = arr.shape[0]
        if n == 0:
            return

        # Audio-time release point: cumulative samples-so-far / SR - jitter
        # buffer. Streaming SDK delivers chunks faster than 1× when the GPU
        # has headroom, so the heap drainer paces them back to playback rate.
        release_time_s = self.received_samples / SAMPLE_RATE - _AUDIO_BUFFER_SEC

        self.received_samples += n
        if self.waiting_first_audio and self._first_text_sent_monotonic is not None:
            self.waiting_first_audio = False
            ttft = time.monotonic() - self._first_text_sent_monotonic
            logger.info("Azure TTFT %.1f ms (voice=%s)", ttft * 1000, self.voice)

        chunk = TTSAudioChunk(pcm=arr.tolist(), sample_rate=SAMPLE_RATE)
        loop = self._loop
        if loop is not None:
            loop.call_soon_threadsafe(self._enqueue_paced, chunk, release_time_s)

    def _on_synthesis_completed(self, evt: Any) -> None:
        """SDK callback fired after the final audio chunk has been emitted.

        Used as the EOS signal in SSML mode. In streaming-text mode we
        already get EOS via the speak_async future resolving when
        ``input_stream.close()`` finishes the synthesizer — this handler
        is a redundant secondary signal there (harmless: setting an event
        twice is a no-op).
        """
        loop = self._loop
        if loop is None:
            return
        loop.call_soon_threadsafe(self._signal_eos)

    def _on_synthesis_canceled(self, evt: Any) -> None:
        """SDK callback fired on synthesis cancellation (e.g. auth failure).

        Logs the cancellation reason and signals EOS so the consumer
        unblocks instead of hitting the 30 s preview timeout.
        """
        try:
            details = getattr(evt.result, "cancellation_details", None)
            reason = details.reason if details else "<unknown>"
            error_details = details.error_details if details else "<none>"
            logger.error(
                "Azure synthesis canceled: reason=%s details=%s",
                reason,
                error_details,
            )
        except Exception:
            logger.exception("Azure synthesis canceled (failed to read details)")
        loop = self._loop
        if loop is None:
            return
        loop.call_soon_threadsafe(self._fail_and_signal_eos)

    def _fail(self, message: str) -> None:
        # A teardown-initiated cancel (our own _disconnect) is not a failure.
        if self._error is None and not self._closed:
            self._error = message

    def _fail_and_signal_eos(self) -> None:
        self._fail("Azure speech synthesis was canceled.")
        self._signal_eos()

    def _signal_eos(self) -> None:
        """Edge-triggered EOS — runs on the event-loop thread."""
        if self._eos_signaled:
            return
        self._eos_signaled = True
        self._notify.set()

    def _on_word_boundary(self, evt: Any) -> None:
        # `evt.audio_offset` is in 100-ns ticks. With the streaming API
        # there's only one synthesis call per session, so the offset is
        # absolute from session start — no per-sentence accumulation needed.
        try:
            ticks = int(evt.audio_offset)
            duration_s = evt.duration.total_seconds()
            text = str(evt.text)
        except Exception as exc:
            logger.debug("Could not parse word_boundary event: %r", exc)
            return
        start_s = ticks / _TICKS_PER_SEC
        stop_s = start_s + duration_s
        timing = TTSWordTiming(text=text, start_s=start_s, stop_s=stop_s)
        loop = self._loop
        if loop is not None:
            # Release word timings at their natural audio time so the
            # transcript syncs to playback (no jitter offset — text doesn't
            # need a head-start the way audio does).
            loop.call_soon_threadsafe(self._enqueue_paced, timing, start_s)

    def _enqueue_paced(self, item: TTSMessage, release_time_s: float) -> None:
        """Push an item into the heap and wake `__aiter__`.

        Runs on the event-loop thread (via `call_soon_threadsafe`). The
        first call kicks the paced queue's clock so subsequent items are
        gated relative to wall-clock start, not relative to the moment the
        SDK happened to deliver them.
        """
        self._paced_queue.start_if_not_started()
        self._paced_queue.put(item, release_time_s)
        self._notify.set()

    # ------------------------------------------------------------------
    # Output
    # ------------------------------------------------------------------

    def _drain_due(self) -> list[TTSMessage]:
        """Pop items due for release: past-due ones when paced, all when not."""
        if self.paced:
            return [msg for _, msg in self._paced_queue.get_nowait()]
        queue = self._paced_queue.queue
        return [heapq.heappop(queue).item for _ in range(len(queue))]

    async def __aiter__(self) -> AsyncIterator[TTSMessage]:
        """Yield audio + word_boundary events at real-time pace.

        SDK background threads dump events into `_paced_queue` (a heap keyed
        by audio time) as fast as Azure delivers them — a single sentence's
        worth of PCM can arrive in tens of milliseconds. This loop releases
        them gated by wall-clock so the consumer (handler → fastrtc →
        browser) plays audio at real time and the chat transcript stays in
        sync.

        Strategy:
          1. Drain everything past-due via `get_nowait`.
          2. If EOS has been signalled and the heap is empty, return.
          3. Otherwise wait on `_notify` with a timeout equal to the
             time-until-next-due. Either path (new arrival / due time
             reached) loops back to step 1.

        Why an Event instead of a sentinel queue: stale wake sentinels from
        already-yielded items could pile up in a Queue and cause `__aiter__`
        to loop hot, never sleeping. An Event is edge-triggered: clearing it
        before each wait, then setting it on each enqueue, gives us exactly
        one wake per "something changed" without leftover wakes.
        """
        while True:
            # 1. Drain past-due items in heap order.
            for msg in self._drain_due():
                if isinstance(msg, TTSAudioChunk):
                    self.received_samples_yielded += len(msg.pcm)
                yield msg

            # 2. Termination condition.
            if self._eos_signaled and self._paced_queue.empty():
                if self._error is not None:
                    raise TTSProviderError(self._error)
                return

            # 3. Wait for the next event — either a fresh arrival from the
            #    SDK callbacks (sets `_notify`) or wall-clock catching up to
            #    the next due item.
            self._notify.clear()
            if not self._paced_queue.empty():
                start = self._paced_queue.start_time
                assert start is not None  # set by start_if_not_started
                next_release = self._paced_queue.queue[0].time
                now = self._paced_queue.get_time() - start
                wait_s = max(0.0, next_release - now)
                try:
                    await asyncio.wait_for(self._notify.wait(), timeout=wait_s)
                except asyncio.TimeoutError:
                    pass
            else:
                # Heap empty, no EOS — block until something arrives.
                await self._notify.wait()


__all__ = [
    "AzureTTSProvider",
    "DEFAULT_AZURE_VOICE",
]
