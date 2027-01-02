"""Multi-provider voice catalog endpoint and the curated picker filter."""

import logging
from typing import Any, cast

from fastapi import APIRouter, HTTPException

from bawthub.tts import VoiceInfo, get_registry
from bawthub.tts.base_provider import TTSProviderError
from bawthub.tts.settings import get_store
from bawthub.tts.utterance import VoiceUnavailableError, select_voice_template

router = APIRouter()
logger = logging.getLogger(__name__)


def _curated_key(provider: str, voice_id: str, extras: dict | None) -> str:
    # Moshi voices match on path_on_server: catalog ids drift (voices.yaml
    # `vctk-p233-mira` vs curated `vctk-p233`) while file paths are stable.
    if provider == "moshi":
        return str((extras or {}).get("path_on_server") or voice_id)
    return voice_id


def _is_curated(voice: VoiceInfo) -> bool:
    curated = get_store().voices(voice.provider)
    if not curated:
        return True
    key = _curated_key(
        voice.provider,
        voice.id,
        voice.extras,
    )
    return any(
        c.enabled and _curated_key(c.provider, c.voice_id, c.config) == key
        for c in curated
    )


@router.get("/v1/tts/voices")
async def tts_voices(
    provider: str | None = None,
    only_available: bool = True,
    refresh: bool = False,
    all: bool = False,
):
    """Multi-provider voice catalog (TASK-173).

    By default returns the admin-curated set: for each provider that has
    curated voices (TtsVoice rows), only its enabled ones; providers with
    nothing curated show their full catalog.
    The picker calls this without arguments. Set `all=true` to bypass the
    favorites filter (used by the admin voice browser).

    Query params:
        provider: limit results to a single provider (e.g. "azure").
        only_available: hide voices whose owning provider is unhealthy
            (default true — frontends should not show voices that won't
            synthesize).
        refresh: when true, re-run health probes AND refresh provider voice
            catalogs (e.g. force a re-fetch of Azure /voices/list) before
            building the response. Use sparingly — Azure rate-limits the
            list endpoint.
        all: when true, skip the curated filter and return the registry's
            full catalog. The admin browser uses this to pick voices to curate.
    """
    registry = get_registry()
    if refresh:
        if provider is None:
            await registry.refresh_all_catalogs()
        else:
            selected = registry.get_template(provider)
            if selected is not None:
                try:
                    await selected.refresh_catalog()
                except Exception as exc:
                    logger.warning(
                        "Voice catalog refresh failed for %s: %r", provider, exc
                    )
    # Probe so `only_available` reflects current health. `is_available`
    # defaults to False for newly-registered providers (Azure especially),
    # so without a probe the picker silently drops Azure favorites until
    # something else triggers a probe. The probe respects HEALTH_TTL_SEC
    # so back-to-back picker fetches are cheap (cache hit).
    if only_available:
        await registry.get_available_providers()
    # Marks voices a healthy provider still can't play (TASK-1791).
    await registry.refresh_voice_status()
    # A multi-provider browser can show the healthy catalogs even if one
    # provider's discovery fails. A scoped request must still fail visibly.
    catalog_errors: dict[str, str] = {}
    try:
        voices = registry.list_all_voices(
            provider=provider,
            only_available=only_available,
            full_catalog=all,
            catalog_errors=catalog_errors if all and provider is None else None,
        )
    except TTSProviderError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc

    if not all:
        voices = [v for v in voices if _is_curated(v)]

    response: dict[str, object] = {"voices": [v.model_dump() for v in voices]}
    if catalog_errors:
        response["catalog_errors"] = catalog_errors
    return response


@router.get("/v1/tts/voices/check")
async def check_voice(voice: str) -> dict[str, object]:
    """Whether `voice` can be spoken right now, and why not (TASK-5156).

    The same strict choice every spoken line makes, without rendering anything,
    so a voice that passes here is one the next reply can use.
    """
    try:
        await select_voice_template(voice)
    except VoiceUnavailableError as exc:
        return {"ok": False, "reason": exc.detail}
    return {"ok": True, "reason": None}


@router.get("/v1/voices")
async def legacy_voices(all: bool = False):
    """Deprecated Moshi-only list in the old `{id, name, good, source}` shape.

    Kept only for Home Assistant `bawthub_tts` installs older than 0.2.0,
    which read `/v1/tts/voices`; delete once those are updated (TASK-1766).
    Curated rows are projected directly so saved voice IDs and `good`
    flags stay exactly as before; with nothing curated it falls back to
    the `/v1/tts/voices` Moshi catalog.
    """
    curated = get_store().voices("moshi")
    if curated:
        return [
            {
                "id": v.voice_id,
                "name": v.name,
                "good": v.enabled,
                "source": {"source_type": "file", **v.config},
            }
            for v in curated
            if all or v.enabled
        ]
    data = await tts_voices(provider="moshi", only_available=False, all=all)
    return [
        {
            "id": v["id"],
            "name": v["name"],
            "good": True,
            "source": {
                "source_type": "file",
                "path_on_server": (v.get("extras") or {}).get("path_on_server"),
            },
        }
        for v in cast(list[dict[str, Any]], data["voices"])
    ]
