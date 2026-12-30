"""Clone registration through the existing TTS admin surface.

The CPU worker owns immutable audio/state artifacts; TtsVoice owns selection,
labels and provenance. The owner's HF token transits only the cloning setup
route (cloning_setup.py) once, straight to Pocket; it is never stored here.
"""

import hashlib
import re
from typing import Annotated

import httpx
from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field, ValidationError

from bawthub.constants import POCKET_PRESET_ID
from bawthub.tts.reference_trim import trim_leading_silence
from bawthub.tts.settings.models import PocketSettings, PocketVoiceConfig, VoiceUpsert
from bawthub.tts.settings.store import get_store

router = APIRouter(prefix="/pocket")
MAX_REFERENCE_BYTES = 10 * 1024 * 1024


def pocket_client() -> httpx.AsyncClient:
    settings = get_store().get(PocketSettings)
    return httpx.AsyncClient(base_url=settings.service_url, timeout=60)


async def read_reference(reference: UploadFile) -> bytes:
    """Bounded read of a clone reference with its leading silence trimmed.

    Preview and registration both go through here, so what was heard is what
    gets stored (TASK-1797).
    """
    try:
        data = await reference.read(MAX_REFERENCE_BYTES + 1)
    finally:
        await reference.close()
    if not data or len(data) > MAX_REFERENCE_BYTES:
        raise HTTPException(400, "Reference WAV must be nonempty and at most 10 MiB")
    return trim_leading_silence(data)


@router.get("/voices")
async def worker_voices():
    """Show worker compatibility without claiming every stored voice is ready."""
    try:
        async with pocket_client() as client:
            response = await client.get("/v1/voices", timeout=5)
            response.raise_for_status()
            return response.json()
    except (httpx.HTTPError, ValueError) as exc:
        raise HTTPException(503, "Pocket worker voice catalog unavailable") from exc


async def refresh_receipts(client: httpx.AsyncClient) -> dict[str, list[str]]:
    """Adopt the worker's current receipts for the stored Pocket voices.

    A cloning-mode switch makes the worker re-issue receipts (Alba moves from
    the published preset embedding to the pinned reference clone, under a new
    model revision); without this every reply fails its receipt check
    (TASK-2894). Match on the worker voice ID only; the worker owns integrity.
    Voices the worker doesn't serve in its current mode keep their receipt and
    are reported as ``unavailable``. Raises httpx/ValueError if the worker
    catalog can't be read.
    """
    response = await client.get("/v1/voices", timeout=5)
    response.raise_for_status()
    payload = response.json()
    rows = payload.get("voices", []) if isinstance(payload, dict) else payload
    served = {
        row["voice_id"]: row
        for row in rows
        if isinstance(row, dict) and row.get("available") is True
    }
    result: dict[str, list[str]] = {"updated": [], "unavailable": []}
    store = get_store()
    for voice in store.voices("pocket"):
        current = voice.config
        receipt = served.get(str(current.get("voice_id", "")))
        if receipt is None:
            result["unavailable"].append(voice.voice_id)
            continue
        try:
            config = PocketVoiceConfig.model_validate(
                {key: receipt.get(key) for key in PocketVoiceConfig.model_fields}
                | {"gender": current.get("gender")}
            ).model_dump(mode="json", exclude_none=True)
        except ValidationError:
            result["unavailable"].append(voice.voice_id)
            continue
        if config == current:
            continue
        await run_in_threadpool(
            store.put_voice,
            "pocket",
            voice.voice_id,
            VoiceUpsert(name=voice.name, enabled=voice.enabled, config=config),
        )
        result["updated"].append(voice.voice_id)
    return result


async def delete_recording(catalog_id: str) -> None:
    """Delete a saved voice's recording and voice data from the worker.

    Kept while another saved voice speaks from the same worker voice, and for
    Alba, the engine's own default. Raises unless the worker confirms, so the
    caller keeps the catalog row and the delete can be retried.
    """
    snapshot = await run_in_threadpool(lambda: get_store().snapshot(fresh=True))
    rows = snapshot.voices_for("pocket")
    worker_id = next(
        (v.config.get("voice_id") for v in rows if v.voice_id == catalog_id), None
    )
    if not worker_id or worker_id == POCKET_PRESET_ID:
        return
    if any(
        v.voice_id != catalog_id and v.config.get("voice_id") == worker_id for v in rows
    ):
        return
    try:
        async with pocket_client() as client:
            response = await client.delete(f"/v1/voices/{worker_id}")
            response.raise_for_status()
            if response.json().get("deleted") is not True:
                raise ValueError("worker did not confirm the delete")
    except (httpx.HTTPError, ValueError, AttributeError) as exc:
        raise HTTPException(
            503,
            "Couldn't delete this voice's recording, so the voice was kept. "
            "Check that Pocket is running, then try again.",
        ) from exc


class StandinRequest(BaseModel):
    moshi_voice_ids: list[str] = Field(min_length=1, max_length=32)


@router.post("/standins")
async def register_standins(body: StandinRequest):
    """Clone catalog Moshi voices' own reference WAVs into Pocket so they can
    speak while Moshi TTS sleeps (TASK-1678). Per-voice results; one voice
    failing doesn't stop the rest. Re-running is idempotent."""
    from bawthub.tts.standin import register_standin

    results = []
    for moshi_voice_id in dict.fromkeys(body.moshi_voice_ids):
        try:
            receipt = await register_standin(moshi_voice_id)
            results.append({"ok": True, **receipt})
        except HTTPException as exc:
            results.append(
                {"ok": False, "moshi_voice": moshi_voice_id, "error": exc.detail}
            )
        except (httpx.HTTPError, ValueError) as exc:
            results.append(
                {"ok": False, "moshi_voice": moshi_voice_id, "error": str(exc)}
            )
    return {"results": results}


@router.post("/voices")
async def register_voice(
    voice_id: Annotated[str, Form()],
    name: Annotated[str, Form()],
    source_label: Annotated[str, Form()],
    consent_attested: Annotated[bool, Form()],
    reference: Annotated[UploadFile, File()],
):
    if not consent_attested:
        raise HTTPException(400, "Confirm permission to clone this voice")
    if not re.fullmatch(r"[a-z][a-z0-9_-]{0,63}", voice_id):
        raise HTTPException(
            400,
            "Voice ID must start with a lowercase letter and contain 1–64 lowercase letters, digits, underscores or hyphens",
        )
    if (
        not name.strip()
        or len(name) > 128
        or not source_label.strip()
        or len(source_label) > 256
    ):
        raise HTTPException(400, "Provide a voice name and reference source label")
    data = await read_reference(reference)
    return await register_reference(voice_id, name.strip(), source_label.strip(), data)


async def register_reference(
    voice_id: str, name: str, source_label: str, data: bytes
) -> dict:
    """Clone ``data`` on the worker and record it in the catalog.

    Shared by the admin form and Moshi stand-in registration (TASK-1678).
    Idempotent for the same ID and reference."""
    digest = hashlib.sha256(data).hexdigest()
    catalog_id = f"pocket:{voice_id}"
    try:
        async with pocket_client() as client:
            response = await client.post(
                "/v1/voices",
                data={
                    "voice_id": voice_id,
                    "source_label": source_label,
                    "consent_attested": "true",
                },
                files={"reference": ("reference.wav", data, "audio/wav")},
            )
            if response.status_code == 409:
                # A previous attempt may have stored the worker artifact before
                # its DB write failed. Reconcile only the identical reference.
                existing = await client.get("/v1/voices")
                existing.raise_for_status()
                payload = existing.json()
                rows = (
                    payload.get("voices", []) if isinstance(payload, dict) else payload
                )
                receipt = next(
                    (
                        row
                        for row in rows
                        if row.get("voice_id") == voice_id
                        and row.get("source_sha256") == digest
                    ),
                    None,
                )
                if receipt is None:
                    raise HTTPException(
                        409,
                        "That voice ID already belongs to another reference; choose a new ID",
                    )
            elif response.status_code != 200 and response.status_code != 201:
                raise HTTPException(
                    response.status_code
                    if response.status_code in {400, 409, 413, 422, 429, 503}
                    else 502,
                    "Pocket registration failed; check the reference and worker readiness",
                )
            else:
                receipt = response.json()
        if receipt.get("available") is not True:
            raise HTTPException(
                409,
                "Worker voice state is unavailable or incompatible; register a new voice ID",
            )
        config = PocketVoiceConfig.model_validate(
            {key: receipt.get(key) for key in PocketVoiceConfig.model_fields}
        )
        if config.voice_id != voice_id or config.source_sha256 != digest:
            raise HTTPException(
                502, "Pocket registration receipt does not match the supplied reference"
            )
    except (httpx.HTTPError, ValidationError, ValueError, TypeError) as exc:
        raise HTTPException(
            503, "Pocket registration unavailable or returned an invalid receipt"
        ) from exc
    try:
        # The write and its cache reload are blocking DB work: keep them off
        # the event loop.
        row = await run_in_threadpool(
            get_store().put_voice,
            "pocket",
            catalog_id,
            VoiceUpsert(
                name=name,
                config=config.model_dump(),
                enabled=True,
            ),
        )
    except Exception as exc:
        raise HTTPException(
            503,
            "Voice artifact saved, but catalog persistence failed; retry the same reference and ID",
        ) from exc
    return {
        "id": row.voice_id,
        "name": row.name,
        "enabled": row.enabled,
        "config": row.config,
    }
