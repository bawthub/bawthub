"""/v1/tts/admin settings + voice endpoints (TASK-946).

Granular by design: each provider section saves only the fields that
changed, each voice is its own resource. No whole-document writes, so there
is nothing to merge or conflict on.
"""

import logging
from typing import Any, cast

from fastapi import APIRouter, HTTPException, Response
from pydantic import ValidationError
from starlette.concurrency import run_in_threadpool

from bawthub.tts.cloning_setup import router as cloning_router
from bawthub.tts.moshi_embeddings import (
    MOSHI_EMBEDDING_SUFFIX,
    EmbeddingStatus,
    get_embedding_index,
    missing_reason,
    snapshot_repo,
)
from bawthub.tts.pocket_admin import delete_recording
from bawthub.tts.pocket_admin import router as pocket_router
from bawthub.tts.settings import moshi_toml
from bawthub.tts.settings.models import (
    PROVIDER_SETTINGS,
    VOICE_CONFIG,
    MoshiSettings,
    TtsVoice,
    VoiceUpsert,
    moshi_field_metadata,
)
from bawthub.tts.settings.store import UnknownProvider, get_store

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/v1/tts/admin")
router.include_router(pocket_router)
router.include_router(cloning_router)


def _voice_dict(v: TtsVoice, unavailable_reason: str | None = None) -> dict[str, Any]:
    d: dict[str, Any] = {
        "id": v.voice_id,
        "name": v.name,
        "enabled": v.enabled,
        "config": v.config,
    }
    if unavailable_reason:
        d["unavailable_reason"] = unavailable_reason
    return d


def _moshi_path(config: dict[str, Any]) -> str:
    path = config.get("path_on_server")
    return path.strip() if isinstance(path, str) else ""


async def _moshi_missing(voice_folder: str, voices: list[TtsVoice]) -> dict[str, str]:
    """voice id → reason, for curated Moshi rows with no embedding (TASK-1791)."""
    paths = {v.voice_id: _moshi_path(v.config) for v in voices}
    statuses = await get_embedding_index().statuses(
        voice_folder, [p for p in paths.values() if p]
    )
    return {
        vid: missing_reason(p)
        for vid, p in paths.items()
        if p and statuses.get(p) is EmbeddingStatus.MISSING
    }


def _load_snapshot():
    try:
        return get_store().snapshot(fresh=True)
    except Exception as exc:
        logger.exception("TTS settings store unavailable")
        raise HTTPException(
            status_code=503, detail=f"TTS settings store unavailable: {exc}"
        ) from exc


@router.get("/config")
async def get_config():
    snap = await run_in_threadpool(_load_snapshot)
    moshi_missing = await _moshi_missing(
        cast(MoshiSettings, snap.settings["moshi"]).voice_folder,
        snap.voices_for("moshi"),
    )
    providers: dict[str, Any] = {}
    for provider in PROVIDER_SETTINGS:
        section: dict[str, Any] = {
            "settings": snap.settings[provider].model_dump(mode="json"),
            # The UI's "reset to default" reads these — defaults live only in models.py.
            "defaults": PROVIDER_SETTINGS[provider]().model_dump(mode="json"),
        }
        if provider in VOICE_CONFIG:
            section["voices"] = [
                _voice_dict(
                    v, moshi_missing.get(v.voice_id) if provider == "moshi" else None
                )
                for v in snap.voices_for(provider)
            ]
        providers[provider] = section
    return {
        "providers": providers,
        "moshi_fields": [m.model_dump() for m in moshi_field_metadata()],
        "moshi_embedding_suffix": MOSHI_EMBEDDING_SUFFIX,
    }


@router.patch("/settings/{provider}")
def patch_settings(provider: str, delta: dict[str, Any]):
    try:
        settings, changed = get_store().patch_settings(provider, delta)
    except UnknownProvider as exc:
        raise HTTPException(
            status_code=404, detail=f"Unknown TTS provider: {exc}"
        ) from exc
    except (ValidationError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("Failed to save %s TTS settings", provider)
        raise HTTPException(
            status_code=500, detail="Failed to save TTS settings"
        ) from exc

    restart_required = False
    if changed and isinstance(settings, MoshiSettings):
        try:
            restart_required = moshi_toml.write_if_changed(settings)
        except Exception as exc:
            logger.exception("Saved Moshi settings but could not render tts.toml")
            raise HTTPException(
                status_code=500,
                detail=f"Saved, but rendering tts.toml failed: {exc}",
            ) from exc
    return {
        "settings": settings.model_dump(mode="json"),
        "changed": changed,
        "restart_required": restart_required,
    }


async def _require_new_moshi_embedding(voice_id: str, body: VoiceUpsert) -> None:
    """A new or re-pointed Moshi voice must have an embedding (TASK-1791).

    Renaming or toggling an existing row keeps working, so a broken row can
    still be disabled or removed. Unverifiable (HF unreachable) fails closed:
    an add can simply be retried. A voice_folder that isn't an HF snapshot
    can't be asked at all, so the add proceeds with a warning instead.
    """
    path = _moshi_path(body.config)
    if not path:
        return  # MoshiVoiceConfig validation reports it
    if body.config.get("mix"):
        # TASK-3472: a mix has no file of its own; it is blended per request
        # from its sources, which moshi_mix checks when it blends them.
        return
    store = get_store()
    existing = await run_in_threadpool(store.voice, "moshi", voice_id)
    if existing is not None and _moshi_path(existing.config) == path:
        return
    folder = store.get(MoshiSettings).voice_folder
    if snapshot_repo(folder) is None:
        logger.warning(
            "Moshi voice_folder %r is not an hf-snapshot; cannot verify an "
            "embedding for %s",
            folder,
            path,
        )
        return
    status = await get_embedding_index().status(folder, path)
    if status is EmbeddingStatus.MISSING:
        raise HTTPException(status_code=400, detail=missing_reason(path))
    if status is EmbeddingStatus.UNKNOWN:
        raise HTTPException(
            status_code=503,
            detail=f"Could not verify a Moshi embedding for {path}; try again.",
        )


@router.put("/voices/{provider}/{voice_id}")
async def put_voice(provider: str, voice_id: str, body: VoiceUpsert):
    if provider == "moshi":
        await _require_new_moshi_embedding(voice_id.strip(), body)
    try:
        voice = await run_in_threadpool(get_store().put_voice, provider, voice_id, body)
        return _voice_dict(voice)
    except UnknownProvider as exc:
        raise HTTPException(
            status_code=404, detail=f"Provider has no voice list: {exc}"
        ) from exc
    except (ValidationError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.delete("/voices/{provider}/{voice_id}", status_code=204)
async def delete_voice(provider: str, voice_id: str):
    if provider == "pocket":
        await delete_recording(voice_id)
    try:
        deleted = await run_in_threadpool(get_store().delete_voice, provider, voice_id)
    except UnknownProvider as exc:
        raise HTTPException(
            status_code=404, detail=f"Provider has no voice list: {exc}"
        ) from exc
    if not deleted:
        raise HTTPException(status_code=404, detail="Voice not found")
    return Response(status_code=204)
