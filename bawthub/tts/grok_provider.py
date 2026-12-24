"""xAI / Grok TTS provider.

Wraps xAI's bidirectional WebSocket TTS endpoint behind the
`BaseTTSProvider` interface. Audio is requested as raw 24 kHz / 16-bit /
mono PCM to match the rest of the BawtHub pipeline (`SAMPLE_RATE` in
`bawthub.constants`); int16 → float32 conversion happens on the way to
`TTSAudioChunk`.

Streaming model
---------------

Endpoint: ``wss://api.x.ai/v1/tts?language=...&voice=...&codec=pcm&sample_rate=24000``.
Single websocket per session (``new_session()`` → ``__aenter__``). Text
fragments arriving from the LLM are forwarded immediately as
``{"type": "text.delta", "delta": "..."}`` frames — no sentence batching.
Audio frames arrive as base64-encoded PCM in ``{"type": "audio.delta",
"delta": "..."}`` and are decoded straight into the paced output heap.

Word timing (estimated)
-----------------------

xAI's TTS API does not emit word-boundary events. We estimate them on the
fly using a self-calibrating characters-per-second model:

  - On each audio chunk we update ``received_samples`` (cumulative).
  - Pending words are released into the paced queue when the running rate
    estimate suggests their start time has been reached.
  - The rate estimate floats between bounded ratios of
    ``chars_already_committed_to_audio / audio_seconds_received``, with a
    sane default (14 cps ≈ 165 wpm) used until enough audio has accumulated
    to calibrate.
  - On EOS / ``audio.done``, any words still pending are emitted with their
    times stretched/compressed to fit the actual total audio duration.

Pacing
------

Both audio chunks and word timings ride the same ``RealtimeQueue`` heap
that `AzureTTSProvider` uses, so the consumer sees them at wall-clock
playback rate even when xAI bursts a large chunk of PCM at once. Audio is
buffered ``_AUDIO_BUFFER_SEC`` ahead of "now" for jitter margin; word
events release with the audio they are estimated to belong to.

Optional dependencies
---------------------

Only ``websockets`` is needed (already a transitive dep). The key comes
from llm-bawt's ``provider/xai`` connection (legacy ``XAI_API_KEY`` env
only when llm-bawt has none) and is required to register the provider. A missing/invalid key results in
``is_available`` returning False, not a registry-time crash.
"""

from __future__ import annotations

import asyncio
import base64
import heapq
import json
import logging
import os
import time
from collections import deque
from typing import Any, AsyncIterator, Callable

import numpy as np
import websockets

from bawthub.connections import (
    ConnectionSource,
    boot_credentials,
    note_legacy_env,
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

logger = logging.getLogger(__name__)


# xAI default streaming rate; we always request 24kHz so PCM samples land
# directly into the pipeline without resampling.
_GROK_SAMPLE_RATE = 24000
assert SAMPLE_RATE == _GROK_SAMPLE_RATE, (
    f"GrokTTSProvider assumes pipeline SAMPLE_RATE={_GROK_SAMPLE_RATE}, "
    f"got {SAMPLE_RATE}"
)

_GROK_WS_URL = "wss://api.x.ai/v1/tts"
_GROK_VOICES_URL = "https://api.x.ai/v1/tts/voices"

# Real-time pacing buffer (matches AzureTTSProvider). Audio chunks are
# released this far ahead of "now" so WebRTC has a small jitter margin
# while still tracking real time. xAI delivers chunks bursty; without
# pacing the audio plays back-to-back and the transcript outruns playback.
_AUDIO_BUFFER_SEC = FRAME_TIME_SEC * 4

# Default conservative speech rate used until audio has flowed long enough
# to calibrate. ~165 wpm × ~5 chars/word ÷ 60 = ~13.7 cps. We use 14 cps
# as a baseline that's slightly faster than typical so word timings emit
# *just* before audio rather than well after — RealtimeQueue will hold
# them at the right release time anyway.
_DEFAULT_CHARS_PER_SEC = 14.0

# Lookahead for emitting word timings: a word may be enqueued this many
# seconds before its estimated audio time. The paced queue still releases
# it at the right moment; this just lets us feed the heap eagerly so a
# rate adjustment does not strand words.
_WORD_LOOKAHEAD_SEC = 0.5

# Sanity bounds on the calibrated rate so a transient burst doesn't push
# the estimate to absurd values (1 char/sec or 100 chars/sec).
_RATE_MIN_CPS = 8.0
_RATE_MAX_CPS = 30.0

# Threshold of audio time before we trust the live rate estimate.
_RATE_CALIBRATION_MIN_SEC = 0.6

# Voice list TTL — xAI's catalog rarely changes; cache the result so the
# admin UI doesn't hammer the endpoint.
_VOICE_LIST_TTL_SEC = 24 * 60 * 60

# Module-level cache shared across sessions (one entry per API key).
_voice_list_cache: dict[str, tuple[float, list[VoiceInfo]]] = {}
_voice_list_lock = asyncio.Lock()

# Operator-curated default voice catalog. xAI exposes 20+ voices (see
# /v1/tts/voices); we ship Eve, Ara, and Carina as the "good" voices
# BawtHub advertises. Other voices remain usable if an operator pastes a
# voice ID directly, but they don't appear in the picker by default.
# Override via GrokTTSProvider(voice_catalog=...) if needed.
DEFAULT_GROK_VOICE = "eve"

_DEFAULT_VOICE_CATALOG: list[VoiceInfo] = [
    VoiceInfo(
        id="eve",
        name="Eve",
        provider="grok",
        description="Energetic, upbeat — xAI default",
        extras={
            "voice_name": "eve",
            "language": "multilingual",
            "gender": "female",
        },
    ),
    VoiceInfo(
        id="ara",
        name="Ara",
        provider="grok",
        description="Warm, friendly — conversational",
        extras={
            "voice_name": "ara",
            "language": "multilingual",
            "gender": "female",
        },
    ),
    VoiceInfo(
        id="carina",
        name="Carina",
        provider="grok",
        description="Female, multilingual — xAI voice",
        extras={
            "voice_name": "carina",
            "language": "multilingual",
            "gender": "female",
        },
    ),
]


def _redact_key(key: str | None) -> str:
    """Render a credential as a status-safe fingerprint."""
    if not key:
        return "<unset>"
    if len(key) < 8:
        return f"<len={len(key)}>"
    return f"…{key[-4:]}"


class GrokTTSProvider(BaseTTSProvider):
    """xAI Grok TTS implementation of `BaseTTSProvider`.

    Construct via `GrokTTSProvider.from_settings()` for the registry path, or
    directly with explicit `api_key` for tests.
    """

    def __init__(
        self,
        *,
        api_key: str | None = None,
        ws_url: str = _GROK_WS_URL,
        voice: str | None = None,
        language: str = "en",
        voice_catalog: list[VoiceInfo] | None = None,
        get_time: Callable[[], float] | None = None,
        # paced=False drains the heap as fast as audio arrives (buffered
        # render/utterance consumers); True releases at wall-clock pace.
        paced: bool = True,
        # latency_mode: 0 = quality (clean first chunk, ~310ms speech onset),
        # 1 = low latency (~250ms onset but the first ~20ms chunk is shipped
        # before xAI's decoder finishes smoothing — audible as crackle/static
        # at the very start of speech). Default = 0 (quality); the 60ms
        # speech-onset gain isn't worth the artifact.
        latency_mode: int = 0,
        # text_normalization: when True, xAI normalizes numbers, dates, and
        # abbreviations before synthesis ("$5" → "five dollars"). Off by
        # default since the LLM has usually already done the heavy lifting.
        text_normalization: bool = False,
        # TASK-1476: re-reads the key from llm-bawt on each health probe so a
        # rotated, revoked or late-arriving connection takes effect. None for
        # session instances and tests (the key is fixed).
        credentials: Callable[[], str | None] | None = None,
    ):
        self.api_key = api_key
        self._credentials = credentials
        # (api_key, monotonic checked_at, ok) of the last upstream probe.
        self._probe_cache: tuple[str, float, bool] | None = None
        self.ws_url = ws_url
        self.voice = voice or DEFAULT_GROK_VOICE
        self.language = language

        # Stored settings (TASK-946) override the env-driven ctor defaults so
        # an operator can flip latency/normalization without a restart. The
        # cached read degrades to defaults (None = keep ctor args) on DB errors.
        from bawthub.tts.settings import GrokSettings, get_store

        grok_settings = get_store().get(GrokSettings)
        if grok_settings.latency_mode is not None:
            latency_mode = grok_settings.latency_mode
        if grok_settings.text_normalization is not None:
            text_normalization = grok_settings.text_normalization

        self.latency_mode = 0 if latency_mode not in (0, 1) else latency_mode
        self.text_normalization = bool(text_normalization)
        self._voice_catalog = (
            voice_catalog if voice_catalog is not None else list(_DEFAULT_VOICE_CATALOG)
        )

        # Lifecycle state
        self._ws: websockets.ClientConnection | None = None
        self._receiver_task: asyncio.Task[None] | None = None
        self._loop: asyncio.AbstractEventLoop | None = None
        self._closed = False

        # Word-timing estimation state. Each entry is (text, char_count)
        # — we don't need cumulative positions because timings are emitted
        # in send-order with each word's start_s equal to the previous
        # word's stop_s. That makes start_s strictly monotonic regardless
        # of mid-stream rate adjustments (the heap order downstream then
        # matches the original word order).
        self._pending_words: deque[tuple[str, int]] = deque()
        self._chars_sent_total: int = 0
        # Audio time of the next word's start (in seconds). Advances by
        # word_chars/rate as each word is emitted.
        self._next_word_start_s: float = 0.0

        # Real-time pacing — same pattern as Azure. SDK callbacks (here the
        # WS receiver task) push items into the heap; __aiter__ drains it
        # at wall-clock pace.
        self._get_time = get_time
        self.paced = paced
        self._paced_queue: RealtimeQueue[TTSMessage] = RealtimeQueue(get_time=get_time)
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
        # Wall-clock anchor (monotonic) for thread-safe TTFT computation.
        self._first_text_sent_monotonic: float | None = None

    # ------------------------------------------------------------------
    # Identity / catalog
    # ------------------------------------------------------------------

    @property
    def provider_name(self) -> str:
        return "grok"

    @property
    def available_voices(self) -> list[VoiceInfo]:
        return list(self._voice_catalog)

    @property
    def full_voice_catalog(self) -> list[VoiceInfo]:
        """xAI's discovered catalog, scoped to the current credential.

        Never substitute the three curated defaults: `all=true` must report
        when upstream discovery is unavailable, not pretend the list is full.
        """
        entry = _voice_list_cache.get(self.api_key or "")
        if entry is None or not entry[1]:
            raise TTSProviderError(
                "Full Grok voice catalog unavailable; retry xAI discovery"
            )
        return list(entry[1])

    def owns_voice(self, voice_id: str) -> bool:
        """Recognize discovered and saved voices even when discovery is offline."""
        entry = _voice_list_cache.get(self.api_key or "")
        if super().owns_voice(voice_id) or (
            entry and any(voice.id == voice_id for voice in entry[1])
        ):
            return True
        # Saved voices are already approved for this provider; a failed
        # startup fetch or rotated credential must not route them elsewhere.
        from bawthub.tts.settings import get_store

        try:
            return any(
                row.enabled and row.voice_id == voice_id
                for row in get_store().voices(self.provider_name)
            )
        except Exception as exc:
            logger.warning("Saved Grok voice lookup unavailable: %r", exc)
            return False

    def set_voice_catalog(self, voices: list[VoiceInfo]) -> None:
        self._voice_catalog = list(voices)

    async def refresh_catalog(self) -> None:
        """Refresh the voice catalog from xAI's /v1/tts/voices endpoint.

        Keep the operator-curated picker unchanged. The separate full
        catalog is discoverable through the provider contract after a
        successful xAI fetch, refreshed per credential after 24h. A failed
        refresh retains the last successful snapshot; if none has succeeded,
        the picker still works but `all=true` reports unavailable.
        """
        if not self.api_key:
            return
        cache_key = self.api_key
        async with _voice_list_lock:
            entry = _voice_list_cache.get(cache_key)
            if entry is not None:
                cached_at, _voices = entry
                if (time.monotonic() - cached_at) < _VOICE_LIST_TTL_SEC:
                    return

            voices = await self._fetch_voice_list()
            if not voices:
                logger.warning(
                    "Grok /v1/tts/voices discovery unavailable; curated picker retained"
                )
                return

            _voice_list_cache[cache_key] = (time.monotonic(), voices)
            logger.info(
                "Grok full catalog: %d voices reported by xAI; curated picker retained",
                len(voices),
            )

    async def _fetch_voice_list(self) -> list[VoiceInfo] | None:
        """Hit xAI's /v1/tts/voices and shape the result into VoiceInfo.

        Returns None on failure so the caller can preserve any existing
        discovered catalog. The displayed picker stays operator-curated.
        """
        if not self.api_key:
            return None
        try:
            import httpx
        except ImportError:
            return None
        try:
            async with asyncio.timeout(5.0):
                async with httpx.AsyncClient() as client:
                    r = await client.get(
                        _GROK_VOICES_URL,
                        headers={"Authorization": f"Bearer {self.api_key}"},
                    )
                    if r.status_code != 200:
                        logger.warning(
                            "Grok voices/list returned %d: %s",
                            r.status_code,
                            r.text[:200],
                        )
                        return None
                    raw = r.json()
        except (TimeoutError, OSError) as exc:
            logger.warning("Grok voices/list fetch failed: %r", exc)
            return None
        except Exception as exc:  # pragma: no cover - defensive
            logger.warning("Unexpected Grok voices/list error: %r", exc)
            return None

        out: list[VoiceInfo] = []
        for entry in raw.get("voices", []):
            if not isinstance(entry, dict):
                continue
            vid = entry.get("voice_id")
            if not vid:
                continue
            out.append(
                VoiceInfo(
                    id=str(vid),
                    name=str(entry.get("name") or vid),
                    provider="grok",
                    description=None,
                    extras={
                        "voice_name": str(vid),
                        "language": str(entry.get("language", "")),
                    },
                )
            )
        return out

    # ------------------------------------------------------------------
    # Status snapshot
    # ------------------------------------------------------------------

    def describe_status(self) -> ProviderStatus:
        configured = bool(self.api_key)
        if not configured:
            detail = "Connect xAI in llm-bawt to enable Grok TTS"
        elif not self.is_available:
            detail = "Last health probe failed (key rejected? service down?)"
        else:
            detail = None

        return ProviderStatus(
            name=self.provider_name,
            configured=configured,
            healthy=self.is_available,
            voice_count=len(self._voice_catalog),
            endpoint=self.ws_url,
            detail=detail,
            extras={
                "default_voice": self.voice,
                "language": self.language,
                "latency_mode": self.latency_mode,
                "text_normalization": self.text_normalization,
                "key": _redact_key(self.api_key),
                "streaming_mode": "websocket-bidi",
            },
        )

    # ------------------------------------------------------------------
    # Construction helpers
    # ------------------------------------------------------------------

    @classmethod
    def from_settings(
        cls, client: ConnectionSource | None = None
    ) -> "GrokTTSProvider | None":
        """Build the registry template, or return None when xAI is not
        configured anywhere.

        The key comes from llm-bawt's ``provider/xai`` connection (TASK-1476);
        ``XAI_API_KEY`` is a deprecated fallback used only when llm-bawt has
        no such connection. A connection that exists but cannot be read
        registers the provider unavailable; the health probe retries it.

        Optional env (non-secret tuning):
          ``GROK_TTS_LANGUAGE``           (default ``en``)
          ``GROK_TTS_DEFAULT_VOICE``      (default ``eve``)
          ``GROK_TTS_LATENCY_MODE``       (``0``=quality default, ``1``=low latency
                                           — has audible crackle on first chunk)
          ``GROK_TTS_TEXT_NORMALIZATION`` (``true``/``false`` — default false)
        """

        def legacy_key() -> str | None:
            note_legacy_env("provider/xai", ["XAI_API_KEY"])
            return (os.environ.get("XAI_API_KEY") or "").strip() or None

        def credentials() -> str | None:
            return resolve(
                "provider/xai",
                client=client,
                from_connection=lambda c: require_field(
                    "provider/xai", c, "secret", "api_key"
                ),
                from_env=legacy_key,
            )

        configured, key = boot_credentials(credentials)
        if not configured:
            return None
        language = os.environ.get("GROK_TTS_LANGUAGE", "en")
        voice = os.environ.get("GROK_TTS_DEFAULT_VOICE", DEFAULT_GROK_VOICE)
        try:
            latency_mode = int(os.environ.get("GROK_TTS_LATENCY_MODE", "0"))
        except ValueError:
            latency_mode = 0
        text_norm = os.environ.get("GROK_TTS_TEXT_NORMALIZATION", "false").lower() in (
            "1",
            "true",
            "yes",
            "on",
        )
        return cls(
            api_key=key,
            language=language,
            voice=voice,
            latency_mode=latency_mode,
            text_normalization=text_norm,
            credentials=credentials,
        )

    # ------------------------------------------------------------------
    # Health
    # ------------------------------------------------------------------

    async def _probe_availability(self) -> bool:
        if self._credentials is not None:
            self.api_key = await refresh_credentials(self._credentials)
        if not self.api_key:
            return False
        # TASK-1728: /v1/tts/providers and voice listing poll this; reuse a recent result for the
        # same key (success for probe_ttl_s, failure for probe_failure_ttl_s).
        from bawthub.tts.settings import GrokSettings, get_store

        settings = get_store().get(GrokSettings)
        now = time.monotonic()
        cached = self._probe_cache
        if cached is not None and cached[0] == self.api_key:
            ttl = settings.probe_ttl_s if cached[2] else settings.probe_failure_ttl_s
            if now - cached[1] < ttl:
                return cached[2]
        key = self.api_key
        ok = await self._probe_upstream()
        # Stamp after the (up to 3s) request so a short failure TTL still holds.
        self._probe_cache = (key, time.monotonic(), ok)
        return ok

    async def _probe_upstream(self) -> bool:
        try:
            import httpx
        except ImportError:
            return False
        try:
            async with asyncio.timeout(3.0):
                async with httpx.AsyncClient() as client:
                    r = await client.get(
                        _GROK_VOICES_URL,
                        headers={"Authorization": f"Bearer {self.api_key}"},
                    )
                    return r.status_code == 200
        except (TimeoutError, OSError) as exc:
            logger.debug("Grok health probe failed: %r", exc)
            return False
        except Exception as exc:  # pragma: no cover - defensive
            logger.warning("Unexpected Grok probe error: %r", exc)
            return False

    # ------------------------------------------------------------------
    # Session factory
    # ------------------------------------------------------------------

    def new_session(
        self,
        *,
        voice: str | None = None,
        recorder: Any = None,  # noqa: ARG002 - registry contract
        get_time: Callable[[], float] | None = None,
        paced: bool = True,
        **_unused: Any,
    ) -> "GrokTTSProvider":
        return GrokTTSProvider(
            api_key=self.api_key,
            ws_url=self.ws_url,
            voice=voice if voice is not None else self.voice,
            language=self.language,
            voice_catalog=self._voice_catalog,
            get_time=get_time,
            paced=paced,
            latency_mode=self.latency_mode,
            text_normalization=self.text_normalization,
        )

    # ------------------------------------------------------------------
    # Lifecycle
    # ------------------------------------------------------------------

    def _build_ws_url(self) -> str:
        # PCM at 24kHz keeps us in the pipeline's native format.
        # optimize_streaming_latency: 0 = quality (default); 1 = low
        # latency, but ships a tiny first chunk before xAI's decoder
        # finishes smoothing — audible as crackle. text_normalization
        # off by default; the LLM has usually already normalized
        # numbers/dates/abbreviations.
        from urllib.parse import urlencode

        params = {
            "language": self.language,
            "voice": self.voice,
            "codec": "pcm",
            "sample_rate": str(_GROK_SAMPLE_RATE),
            "optimize_streaming_latency": str(self.latency_mode),
            "text_normalization": "true" if self.text_normalization else "false",
        }
        return f"{self.ws_url}?{urlencode(params)}"

    async def _connect(self) -> None:
        if not self.api_key:
            raise RuntimeError("xAI key is not available; cannot start GrokTTSProvider")
        url = self._build_ws_url()
        headers = {"Authorization": f"Bearer {self.api_key}"}

        try:
            self._ws = await websockets.connect(
                url,
                additional_headers=headers,
                # Keep the websocket open even when the LLM stalls between
                # tokens. xAI's server doesn't impose a strict idle timeout
                # on the streaming endpoint, but we set a healthy ping
                # interval so a wedged connection drops within ~30s.
                ping_interval=20,
                ping_timeout=10,
                # Unbounded message size — audio payloads are JSON+base64
                # which can be hundreds of KB per chunk.
                max_size=None,
            )
        except Exception as exc:
            logger.exception("Grok TTS websocket connect failed: %r", exc)
            self._ws = None
            raise

        self._loop = asyncio.get_running_loop()
        self._receiver_task = asyncio.create_task(
            self._receive_loop(), name="grok-tts-recv"
        )

        # Mark availability live — a successful connect is a strong signal
        # the key + endpoint work, even if the next probe hasn't fired.
        self._last_known_available = True

    async def _disconnect(self) -> None:
        if self._closed:
            return
        self._closed = True

        # If the user never sent EOS, do it now so xAI flushes whatever's
        # in flight and closes politely.
        if self._ws is not None and self._ws.state == websockets.protocol.State.OPEN:
            try:
                await self._ws.send(json.dumps({"type": "text.done"}))
            except Exception:
                logger.debug(
                    "Grok TTS: best-effort text.done on shutdown failed",
                    exc_info=True,
                )

        if self._receiver_task is not None:
            try:
                async with asyncio.timeout(5.0):
                    await self._receiver_task
            except (TimeoutError, asyncio.CancelledError):
                self._receiver_task.cancel()
        self._receiver_task = None

        if self._ws is not None:
            try:
                await self._ws.close()
            except Exception:
                logger.debug("Grok TTS ws.close raised", exc_info=True)
        self._ws = None

    # ------------------------------------------------------------------
    # Text input — push directly into the websocket as text.delta frames.
    # ------------------------------------------------------------------

    async def send(self, text: str) -> None:
        if self._closed or self._ws is None:
            return
        prepared = self.prepare_text(text)
        if not prepared.strip():
            return

        self.time_since_first_text_sent.start_if_not_started()
        if self._first_text_sent_monotonic is None:
            self._first_text_sent_monotonic = time.monotonic()

        # Always append a trailing space so consecutive token writes don't
        # merge mid-word ("hello" + "world" → "helloworld"). Matches how
        # AzureTTSProvider feeds its input stream.
        delta = prepared + " "

        # Track each whitespace-split word for timing estimation. The
        # char count (word + trailing-space) is the duration weight at
        # the current rate; positions don't matter because we accumulate
        # durations in send-order via _next_word_start_s.
        for word in prepared.split():
            self._pending_words.append((word, len(word) + 1))
            self._chars_sent_total += len(word) + 1

        try:
            await self._ws.send(json.dumps({"type": "text.delta", "delta": delta}))
        except Exception:
            logger.exception("Grok TTS: text.delta send failed")
            self._fail("Grok speech input failed.")

    async def send_eos(self) -> None:
        if self._closed or self._ws is None:
            return
        try:
            await self._ws.send(json.dumps({"type": "text.done"}))
        except Exception:
            logger.exception("Grok TTS: text.done send failed")
            self._fail("Grok speech input failed.")

    # ------------------------------------------------------------------
    # Receiver — drains the websocket and decodes audio.delta frames.
    # ------------------------------------------------------------------

    async def _receive_loop(self) -> None:
        assert self._ws is not None
        try:
            async for raw in self._ws:
                if isinstance(raw, bytes):
                    # Per xAI docs all server frames are JSON text. If we
                    # ever see a binary frame, log + ignore rather than
                    # crash the session.
                    logger.warning(
                        "Grok TTS: unexpected binary frame (%d bytes); ignoring",
                        len(raw),
                    )
                    continue
                try:
                    event = json.loads(raw)
                except json.JSONDecodeError:
                    logger.warning("Grok TTS: non-JSON frame %r", raw[:120])
                    continue

                etype = event.get("type")
                if etype == "audio.delta":
                    self._handle_audio_delta(event)
                elif etype == "audio.done":
                    self._handle_audio_done(event)
                    break
                elif etype == "error":
                    logger.error("Grok TTS error: %s", event.get("message") or event)
                    self._fail("Grok speech synthesis failed.")
                    break
                else:
                    logger.debug("Grok TTS: unknown event type %r", etype)
        except websockets.ConnectionClosedOK:
            pass
        except websockets.ConnectionClosedError as exc:
            if not self._closed:
                logger.warning("Grok TTS websocket closed unexpectedly: %r", exc)
                self._fail("Grok speech connection closed unexpectedly.")
        except Exception:
            logger.exception("Grok TTS receiver loop crashed")
            self._fail("Grok speech synthesis failed.")
        finally:
            # Final word-timing reconciliation — emit anything still pending
            # using the precise char/audio ratio we now have.
            self._flush_pending_words(final=True)
            self._eos_signaled = True
            self._notify.set()

    def _fail(self, message: str) -> None:
        if self._error is None and not self._closed:
            self._error = message
        self._eos_signaled = True
        self._notify.set()

    def _handle_audio_delta(self, event: dict[str, Any]) -> None:
        b64 = event.get("delta")
        if not b64:
            return
        try:
            data = base64.b64decode(b64)
        except Exception:
            logger.warning("Grok TTS: bad base64 in audio.delta; skipping")
            return
        if not data:
            return

        # 16-bit little-endian PCM → float32 in [-1, 1]
        arr = np.frombuffer(data, dtype=np.int16).astype(np.float32) / 32768.0
        n = arr.shape[0]
        if n == 0:
            return

        # Belt-and-suspenders: apply a 5ms cosine fade-in on the very first
        # chunk. The PCM xAI returns is already silent for ~250ms before
        # speech (verified at quality mode), but a fade-in eliminates any
        # encoder pop when the downstream Opus encoder transitions from
        # "no output" to "outputting silence" — that boundary is the most
        # likely source of the click the user reports.
        if self.received_samples == 0:
            fade_n = min(n, 120)  # 120 samples @ 24kHz = 5ms
            # Half-cosine ramp: smooth, no DC offset, no first-derivative
            # discontinuity (a linear ramp creates a kink that *can* alias).
            ramp = 0.5 - 0.5 * np.cos(np.linspace(0.0, np.pi, fade_n, dtype=np.float32))
            arr[:fade_n] *= ramp

        # Audio-time release point: cumulative samples-so-far / SR - jitter
        # buffer. xAI delivers chunks faster than 1× when its scheduler
        # has headroom; the heap drainer paces them back to playback rate.
        release_time_s = self.received_samples / SAMPLE_RATE - _AUDIO_BUFFER_SEC
        self.received_samples += n

        if self.waiting_first_audio and self._first_text_sent_monotonic is not None:
            self.waiting_first_audio = False
            ttft = time.monotonic() - self._first_text_sent_monotonic
            logger.info("Grok TTFT %.1f ms (voice=%s)", ttft * 1000, self.voice)

        chunk = TTSAudioChunk(pcm=arr.tolist(), sample_rate=SAMPLE_RATE)
        self._enqueue_paced(chunk, release_time_s)

        # Each new audio chunk is a chance to flush more word timings.
        self._flush_pending_words(final=False)

    def _handle_audio_done(self, event: dict[str, Any]) -> None:
        # Final reconciliation: emit any pending words with timings
        # stretched/compressed to match the exact total audio duration.
        self._flush_pending_words(final=True)
        trace_id = event.get("trace_id")
        if trace_id:
            logger.debug("Grok TTS audio.done trace_id=%s", trace_id)

    # ------------------------------------------------------------------
    # Word-timing emission
    # ------------------------------------------------------------------

    def _seconds_per_char(self, *, final: bool) -> float:
        """How many seconds each character of input should take.

        Live phase: a fixed default (~14 cps). Trying to infer the engine's
        rate mid-stream is unreliable because ``chars_sent_total`` runs
        ahead of ``chars_actually_spoken`` while xAI buffers input — any
        ratio computed from those two ends up overestimating speed,
        making the transcript outrun the audio.

        Final phase (audio.done): distribute the remaining unaccounted
        audio time across the remaining pending words. This pins the last
        word's ``stop_s`` to the actual end of audio, so the trailing
        transcript lines up with the trailing playback.
        """
        if not final:
            return 1.0 / _DEFAULT_CHARS_PER_SEC

        audio_secs = self.received_samples / SAMPLE_RATE
        remaining_audio = max(0.0, audio_secs - self._next_word_start_s)
        remaining_chars = sum(w for _, w in self._pending_words)
        if remaining_chars <= 0 or remaining_audio <= 0:
            return 1.0 / _DEFAULT_CHARS_PER_SEC
        # Bound the per-char duration to a sane speech-rate window so a
        # weird tail (e.g. silence padding) doesn't stretch one final word
        # absurdly long or compress it to nothing.
        sec_per_char = remaining_audio / remaining_chars
        return max(1.0 / _RATE_MAX_CPS, min(1.0 / _RATE_MIN_CPS, sec_per_char))

    def _flush_pending_words(self, *, final: bool) -> None:
        """Release any words whose estimated start time has been reached.

        Each word's ``start_s`` equals the previous word's ``stop_s`` so
        the sequence is strictly monotonic. The rate is fixed during the
        live phase (default speech rate) so per-word durations don't
        oscillate as audio chunks arrive at different speeds. The final
        flush at audio.done switches to a per-pending-word rate that
        distributes the residual audio time, anchoring the last word to
        the true end-of-audio.
        """
        if not self._pending_words:
            return
        sec_per_char = self._seconds_per_char(final=final)
        audio_secs = self.received_samples / SAMPLE_RATE

        while self._pending_words:
            word, weight = self._pending_words[0]
            duration = weight * sec_per_char
            est_start = self._next_word_start_s
            est_stop = est_start + duration
            # Live gate: only release a word once enough audio has
            # actually streamed in to support its estimated stop time.
            # Without this we'd dump the whole transcript ahead of
            # playback the moment the WS connects.
            if not final and est_stop > audio_secs + _WORD_LOOKAHEAD_SEC:
                break
            self._pending_words.popleft()
            self._next_word_start_s = est_stop
            timing = TTSWordTiming(text=word, start_s=est_start, stop_s=est_stop)
            # With its own audio, so a network stall can't part them (TASK-3870).
            self._enqueue_paced(timing, est_start - _AUDIO_BUFFER_SEC)

    def _enqueue_paced(self, item: TTSMessage, release_time_s: float) -> None:
        """Push an item into the heap and wake `__aiter__`."""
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
        """Yield audio + estimated word_timing events at real-time pace.

        Same drain pattern as `AzureTTSProvider.__aiter__` — see that
        method for the rationale (Event-based wake-up, heap-keyed by audio
        time, terminate when EOS-signalled and heap empty).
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

            # 3. Wait for the next event — fresh arrival or wall-clock
            #    catching up to next due item.
            self._notify.clear()
            if not self._paced_queue.empty():
                start = self._paced_queue.start_time
                assert start is not None
                next_release = self._paced_queue.queue[0].time
                now = self._paced_queue.get_time() - start
                wait_s = max(0.0, next_release - now)
                try:
                    await asyncio.wait_for(self._notify.wait(), timeout=wait_s)
                except asyncio.TimeoutError:
                    pass
            else:
                await self._notify.wait()


__all__ = [
    "GrokTTSProvider",
    "DEFAULT_GROK_VOICE",
]
