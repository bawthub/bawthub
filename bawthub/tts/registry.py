"""Provider registry — lazy singleton that knows which TTS providers are wired
up, which are healthy, and which one should serve a given voice.

Design notes:
  - Provider selection is voice-driven. The registry inspects each provider's
    `available_voices` catalog and routes a request for `voice_id` to the
    provider that owns it.
  - Auto-discovery is conservative. Only providers that look configured (env
    vars present, dependencies importable) are constructed. Providers that
    raise during construction are dropped silently so the app can still boot
    in stripped-down environments.
  - Availability is checked lazily. Construction does NOT block on a network
    probe — that happens the first time the registry is asked for a healthy
    provider, with the result cached for `HEALTH_TTL_SEC`.
  - The whole registry can return zero providers and the app must still boot.
    `get_provider()` returning None is the cue for the handler to skip TTS.
"""

from __future__ import annotations

import asyncio
import logging
import os
import time
from typing import Any, Iterable

from bawthub.constants import POCKET_PRESET_VOICE_ID, TTS_DEFAULT_PROVIDER
from bawthub.tts.base_provider import (
    BaseTTSProvider,
    ProviderStatus,
    TTSProviderError,
    VoiceInfo,
)

logger = logging.getLogger(__name__)


HEALTH_TTL_SEC = float(os.environ.get("BAWTHUB_TTS_HEALTH_TTL_SEC", "5.0"))
STRICT_REPROBE_ATTEMPTS = 2
STRICT_REPROBE_DELAY_SEC = 1.0
# Protocol namespaces, not provider preferences. These must survive a failed
# optional-provider import so a clone ID cannot become a legacy default voice.
RESERVED_VOICE_NAMESPACES = frozenset({"pocket"})


class TTSProviderRegistry:
    """Dispatches voice IDs to TTS providers.

    Construct via `get_registry()` — this class is meant to be a process-wide
    singleton so the health-probe cache is shared across requests.
    """

    def __init__(
        self,
        providers: Iterable[BaseTTSProvider] | None = None,
        *,
        default_provider: str | None = None,
    ):
        self._providers: dict[str, BaseTTSProvider] = {}
        self._last_probe_at: dict[str, float] = {}
        self._probe_locks: dict[str, asyncio.Lock] = {}
        # `default_provider` is the operator-chosen tiebreaker when a voice
        # ID isn't in any provider's catalog (or no voice is selected).
        # `None` means "use insertion order" (Moshi-first, historically).
        self._default_provider = default_provider
        if providers is not None:
            for p in providers:
                self.register(p)

    # ------------------------------------------------------------------
    # Registration
    # ------------------------------------------------------------------

    def register(self, provider: BaseTTSProvider) -> None:
        name = provider.provider_name
        if name in self._providers:
            logger.warning("Replacing existing TTS provider %r", name)
        self._providers[name] = provider
        self._probe_locks[name] = asyncio.Lock()
        logger.info("Registered TTS provider: %s", name)

    def unregister(self, name: str) -> None:
        self._providers.pop(name, None)
        self._probe_locks.pop(name, None)
        self._last_probe_at.pop(name, None)

    @property
    def providers(self) -> list[BaseTTSProvider]:
        return list(self._providers.values())

    # ------------------------------------------------------------------
    # Health
    # ------------------------------------------------------------------

    async def _refresh_if_stale(self, provider: BaseTTSProvider) -> bool:
        """Probe a provider iff its cached health is older than HEALTH_TTL_SEC.

        Concurrent callers asking about the same provider share a single probe
        — the first one runs the network check, the rest wait on the lock and
        read the cached result.
        """
        name = provider.provider_name
        lock = self._probe_locks.setdefault(name, asyncio.Lock())
        async with lock:
            now = time.monotonic()
            last = self._last_probe_at.get(name, 0.0)
            if (now - last) < HEALTH_TTL_SEC:
                return provider.is_available
            ok = await provider.probe_availability()
            self._last_probe_at[name] = time.monotonic()
            return ok

    async def get_available_providers(self) -> list[BaseTTSProvider]:
        """Return only providers that are currently healthy.

        Probes each one in parallel; never raises — a provider whose probe
        explodes is treated as unavailable.
        """
        results = await asyncio.gather(
            *(self._refresh_if_stale(p) for p in self._providers.values()),
            return_exceptions=True,
        )
        out: list[BaseTTSProvider] = []
        for provider, ok in zip(self._providers.values(), results, strict=True):
            if isinstance(ok, Exception):
                logger.warning(
                    "Provider %s probe raised: %r", provider.provider_name, ok
                )
                continue
            if ok:
                out.append(provider)
        return out

    # ------------------------------------------------------------------
    # Voice routing
    # ------------------------------------------------------------------

    def list_all_voices(
        self,
        *,
        provider: str | None = None,
        only_available: bool = False,
        full_catalog: bool = False,
        catalog_errors: dict[str, str] | None = None,
    ) -> list[VoiceInfo]:
        """Aggregate voice catalogs across registered providers.

        Args:
            provider: If set, only return voices from this provider name.
            only_available: If True, voices from providers whose last
                health-probe was unhealthy are excluded, and so are voices
                marked ``unavailable_reason`` (see `refresh_voice_status`). Note this reads
                cached `is_available`; call `get_available_providers()`
                first if you need a fresh probe.
            full_catalog: Query each provider's discoverable catalog instead
                of its ordinary picker catalog. A provider can fail explicitly
                if upstream discovery has never succeeded.
            catalog_errors: If supplied, collect per-provider discovery failures
                while retaining other providers' voices. Without it, fail closed.
        """
        voices: list[VoiceInfo] = []
        for p in self._providers.values():
            if provider is not None and p.provider_name != provider:
                continue
            if only_available and not p.is_available:
                continue
            try:
                catalog = p.full_voice_catalog if full_catalog else p.available_voices
            except TTSProviderError as exc:
                if catalog_errors is None:
                    raise
                catalog_errors[p.provider_name] = str(exc)
                continue
            # Curated display names live in TtsVoice for every provider. Moshi
            # already overlays path-matched names; this also covers Azure and
            # Grok, whose engine catalogs otherwise keep their generic labels.
            try:
                from bawthub.tts.settings import get_store

                names = {
                    row.voice_id: row.name
                    for row in get_store().voices(p.provider_name)
                    if row.name
                }
                catalog = [
                    v.model_copy(update={"name": names[v.id]}) if v.id in names else v
                    for v in catalog
                ]
            except Exception as exc:
                logger.warning(
                    "Curated %s voice names unavailable: %r", p.provider_name, exc
                )
            voices.extend(
                v
                for v in catalog
                if not (only_available and v.extras.get("unavailable_reason"))
            )
        return voices

    async def refresh_voice_status(self) -> None:
        """Best-effort per-voice playability check across providers."""
        results = await asyncio.gather(
            *(p.refresh_voice_status() for p in self._providers.values()),
            return_exceptions=True,
        )
        for p, result in zip(self._providers.values(), results, strict=True):
            if isinstance(result, Exception):
                logger.warning(
                    "Voice status refresh failed for %s: %r", p.provider_name, result
                )

    async def refresh_all_catalogs(self) -> None:
        """Best-effort refresh of every provider's voice catalog.

        Called at registry boot and on operator demand. Failures are logged
        per provider but never raise — a provider whose refresh blows up
        keeps whatever catalog it had.
        """
        results = await asyncio.gather(
            *(p.refresh_catalog() for p in self._providers.values()),
            return_exceptions=True,
        )
        for p, result in zip(self._providers.values(), results, strict=True):
            if isinstance(result, Exception):
                logger.warning(
                    "Voice catalog refresh failed for %s: %r",
                    p.provider_name,
                    result,
                )

    def _default_or_first(self) -> BaseTTSProvider | None:
        """Pick the operator-configured default provider, falling back to the
        first registered provider (insertion order — Moshi historically)."""
        if self._default_provider:
            chosen = self._providers.get(self._default_provider)
            if chosen is not None:
                return chosen
            logger.warning(
                "BAWTHUB_TTS_DEFAULT_PROVIDER=%r not registered; falling back "
                "to insertion order",
                self._default_provider,
            )
        providers = list(self._providers.values())
        return providers[0] if providers else None

    def owns_voice(self, voice_id: str | None) -> bool:
        """Whether some registered provider's catalog owns `voice_id`."""
        return voice_id is not None and any(
            p.owns_voice(voice_id) for p in self._providers.values()
        )

    def unavailable_reason(self, voice_id: str | None) -> str:
        """Why `voice_id` can't be spoken right now, in words for the person who picked it."""
        owner = next(
            (
                p
                for p in self._providers.values()
                if voice_id is not None and p.owns_voice(voice_id)
            ),
            None,
        )
        if owner is None:
            return "This voice isn't available here"
        label = owner.provider_name.capitalize()
        if owner.describe_status().configured:
            return f"{label} isn't reachable right now"
        return f"This voice needs {owner.connection_needed or f'{label} connected'}"

    def _provider_for_voice(self, voice_id: str | None) -> BaseTTSProvider | None:
        """Static (non-health-checked) lookup of which provider owns a voice.

        Voice routing rules:
          1. If the voice ID is in a specific provider's catalog → that one.
          2. If voice_id is None or unknown → the operator-configured default
             (BAWTHUB_TTS_DEFAULT_PROVIDER), then insertion order.
        """
        if voice_id is not None:
            for provider in self._providers.values():
                if provider.owns_voice(voice_id):
                    return provider
            logger.debug(
                "Voice %r not in any catalog; using default provider", voice_id
            )

        return self._default_or_first()

    async def select_template(
        self, voice_id: str | None, *, strict: bool = False
    ) -> BaseTTSProvider | None:
        """Pick the registered template (long-lived instance) that should
        handle `voice_id` and is currently healthy. Returns None if none of
        the registered providers passes its health probe.

        With `strict=True`, only the provider whose catalog actually owns
        `voice_id` is eligible — an unknown voice ID resolves to None (no
        default-provider guess) and an unhealthy owner is NOT substituted
        with a different provider (which would speak in a completely
        different voice). Strict callers surface the failure to the user.

        Mostly an internal helper, but exposed so the handler can decide
        early — *before* setting up Quest plumbing — whether TTS is going to
        be available this turn.
        """
        namespace = voice_id.partition(":")[0] if voice_id and ":" in voice_id else None
        if namespace in RESERVED_VOICE_NAMESPACES:
            owner = self._providers.get(namespace)
            if owner is None or not any(
                v.id == voice_id for v in owner.available_voices
            ):
                return None
            return owner if await self._refresh_if_stale(owner) else None

        if strict:
            owner = None
            if voice_id is not None:
                for provider in self._providers.values():
                    if provider.owns_voice(voice_id):
                        owner = provider
                        break
            if owner is not None and await self._refresh_if_stale(owner):
                return owner
            # A just-restarted engine (or its connection status) can read
            # "unreachable" for a moment; re-probe briefly before refusing a
            # voice the owner really serves (TASK-3479).
            if owner is not None:
                for _ in range(STRICT_REPROBE_ATTEMPTS):
                    await asyncio.sleep(STRICT_REPROBE_DELAY_SEC)
                    if await owner.probe_availability():
                        self._last_probe_at[owner.provider_name] = time.monotonic()
                        return owner
            logger.warning(
                "Strict voice resolution failed: voice=%r owner=%s",
                voice_id,
                owner.provider_name if owner else "<none>",
            )
            return None

        primary = self._provider_for_voice(voice_id)
        if (
            primary is not None
            and primary.exact_voice_required
            and not any(voice.id == voice_id for voice in primary.available_voices)
        ):
            return None
        if primary is not None and await self._refresh_if_stale(primary):
            return primary

        if primary is not None and primary.exact_voice_required:
            return None

        for provider in self._providers.values():
            if provider is primary or provider.exact_voice_required:
                continue
            if await self._refresh_if_stale(provider):
                logger.info(
                    "Voice %r owner unhealthy; falling back to %s",
                    voice_id,
                    provider.provider_name,
                )
                return provider

        return None

    async def get_provider(
        self,
        voice_id: str | None,
        **session_kwargs: Any,
    ) -> BaseTTSProvider | None:
        """Return a freshly-minted, healthy provider session for `voice_id`.

        Priority order for which provider serves the voice:
          1. The provider whose catalog contains `voice_id`, if it's healthy.
          2. Any other healthy provider.
          3. None — caller should fall back to text-only.

        `session_kwargs` are forwarded to the chosen provider's
        `new_session()` (e.g. ``recorder=...``, ``get_time=...``). The
        returned session is NOT yet connected; use it as `async with`.
        """
        template = await self.select_template(voice_id)
        if template is None:
            return None
        return template.new_session(voice=voice_id, **session_kwargs)

    def get_template(self, name: str) -> BaseTTSProvider | None:
        """Direct access to a registered provider template (mostly for tests
        and admin tooling — the runtime path goes through `get_provider`)."""
        return self._providers.get(name)

    @property
    def default_provider_name(self) -> str | None:
        return self._default_provider

    def realtime_voice_id(self, voice_id: str | None) -> str | None:
        """Give an unset Pocket call the tenant preset, never another clone.

        The normal registry lookup still requires the preset to be enabled
        and healthy, just as it does for an explicit Pocket selection.
        """
        if voice_id is None and self._default_provider == "pocket":
            return POCKET_PRESET_VOICE_ID
        return voice_id

    async def default_provider_health(self) -> bool | None:
        """Health of an explicitly configured non-Moshi default provider.

        None when no such default is registered, so callers keep probing Moshi
        (TASK-2449: a Pocket-only tenant has no Moshi server to probe).
        """
        name = self._default_provider
        if not name or name == "moshi":
            return None
        provider = self._providers.get(name)
        if provider is None:
            return None
        return await self._refresh_if_stale(provider)

    # ------------------------------------------------------------------
    # Status snapshots (admin / health endpoint)
    # ------------------------------------------------------------------

    async def describe_all(
        self, *, refresh_health: bool = True
    ) -> list[ProviderStatus]:
        """Return a `ProviderStatus` per registered provider.

        When `refresh_health=True` (the default), each provider's probe is
        run before the snapshot so `healthy` reflects current state. Set
        `False` for cheap reads that should hit the cache only.
        """
        if refresh_health:
            await asyncio.gather(
                *(self._refresh_if_stale(p) for p in self._providers.values()),
                return_exceptions=True,
            )
        return [p.describe_status() for p in self._providers.values()]


# ---------------------------------------------------------------------------
# Lazy singleton
# ---------------------------------------------------------------------------


_registry: TTSProviderRegistry | None = None


def get_registry() -> TTSProviderRegistry:
    """Return the process-wide singleton, building it on first access."""
    global _registry
    if _registry is None:
        _registry = _build_default_registry()
    return _registry


def reset_registry() -> None:
    """Test hook: drop the cached singleton so the next `get_registry()` call
    rebuilds it (and re-runs auto-discovery)."""
    global _registry
    _registry = None


def _build_default_registry() -> TTSProviderRegistry:
    """Default auto-discovery. Knows about Moshi (always) + Azure and Grok
    (gated on their llm-bawt connection, or legacy env).
    Future providers (Grok, ElevenLabs, ...) plug in here.

    A provider that fails to import or construct is dropped — the app must
    still boot with zero providers.
    """
    registry = TTSProviderRegistry(default_provider=TTS_DEFAULT_PROVIDER)

    # ---- Moshi --------------------------------------------------------
    # Always attempt to register Moshi. Health is decided at probe time, so a
    # missing tts pod just means `is_available` stays False. The voice
    # catalog is loaded lazily through MoshiTTSProvider.refresh_catalog()
    # below — the provider owns its own voices.yaml awareness.
    try:
        from bawthub.tts.moshi_provider import MoshiTTSProvider

        moshi = MoshiTTSProvider()
        registry.register(moshi)
    except Exception as exc:
        logger.warning("Could not register Moshi TTS provider: %r", exc)

    # ---- Azure --------------------------------------------------------
    # Register when Azure Speech is configured: the llm-bawt
    # integration/azure-speech connection (TASK-1476), or the deprecated
    # AZURE_SPEECH_* env when llm-bawt has none. An unreadable connection
    # still registers (unavailable) so the health probe can recover it.
    # Missing SDK packages are tolerated: AzureTTSProvider's probe reports
    # unavailable in that case, so the registry won't route to it.
    try:
        from bawthub.tts.azure_provider import AzureTTSProvider

        azure = AzureTTSProvider.from_settings()
        if azure is not None:
            registry.register(azure)
        else:
            logger.info(
                "Azure TTS not configured (no azure-speech connection or env); skipping"
            )
    except Exception as exc:
        logger.warning("Could not register Azure TTS provider: %r", exc)

    # ---- Grok / xAI ---------------------------------------------------
    # Register when xAI is configured: the llm-bawt provider/xai connection
    # (TASK-1476), or the deprecated XAI_API_KEY env when llm-bawt has none.
    # The provider's own _probe re-reads the key and runs
    # against the live /v1/tts/voices endpoint, so a malformed key just
    # leaves is_available=False instead of breaking registry boot.
    try:
        from bawthub.tts.grok_provider import GrokTTSProvider

        grok = GrokTTSProvider.from_settings()
        if grok is not None:
            registry.register(grok)
        else:
            logger.info("Grok TTS not configured (no xAI connection or env); skipping")
    except Exception as exc:
        logger.warning("Could not register Grok TTS provider: %r", exc)

    # Register even while disabled: reserve clone IDs so an unavailable or
    # removed clone can never be silently reinterpreted by another engine.
    try:
        from bawthub.tts.pocket_provider import PocketTTSProvider

        registry.register(PocketTTSProvider())
    except Exception as exc:
        logger.warning("Could not register Pocket TTS provider: %r", exc)

    if not registry.providers:
        logger.warning(
            "No TTS providers registered. Voice synthesis will be disabled "
            "until at least one provider becomes available."
        )

    return registry


async def initialize_registry() -> TTSProviderRegistry:
    """Build the singleton AND prime each provider's voice catalog.

    Use this from a startup hook (FastAPI lifespan, etc.) when you want
    voice lists ready before the first request. `get_registry()` is the
    sync entry point that lazy-builds without refreshing — fine for paths
    that don't care about catalog completeness.
    """
    # Building reads provider credentials from llm-bawt over sync HTTP
    # (TASK-1476); keep that off the event loop.
    registry = await asyncio.to_thread(get_registry)
    await registry.refresh_all_catalogs()
    return registry


__all__ = [
    "TTSProviderRegistry",
    "get_registry",
    "initialize_registry",
    "reset_registry",
]
