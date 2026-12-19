"""Idempotent tenant-only Pocket preset seed. Run inside the voice backend.

The worker is the receipt authority; the DB is the settings/catalog authority.
Existing settings and voices are never overwritten by a bootstrap rerun.
"""

import httpx

from bawthub.constants import POCKET_PRESET_ID, POCKET_PRESET_VOICE_ID
from bawthub.tts.settings.models import PocketSettings, PocketVoiceConfig, VoiceUpsert
from bawthub.tts.settings.store import TtsSettingsStore, get_store

PRESET_KIND = "published_preset_embedding"
BUNDLED_KIND = "bundled_preset_state"
# Exit status when Pocket runs in cloning mode and there is nothing to seed.
NOT_APPLICABLE_EXIT = 10


def cloning_ready(status: dict) -> bool:
    """Pocket is up in cloning mode, where the published preset does not apply."""
    return (
        status.get("mode") == "cloning"
        and status.get("model_ready") is True
        and status.get("cloning_available") is True
    )


def seed_preset(store: TtsSettingsStore, client: httpx.Client) -> bool:
    """Register the published preset; False when Pocket runs in cloning mode."""
    health = client.get("/health", timeout=5)
    health.raise_for_status()
    status = health.json()
    if cloning_ready(status):
        # TASK-2916: a cloning install has no published preset to seed. Waiting
        # for one only fails the install after the retry budget.
        return False
    if not (
        status.get("mode") == "preset"
        and status.get("model_ready") is True
        and status.get("preset_available") is True
        and status.get("cloning_available") is False
    ):
        raise RuntimeError("Pocket preset model is not ready")
    response = client.get("/v1/voices", timeout=5)
    response.raise_for_status()
    rows = response.json().get("voices", [])
    matches = [row for row in rows if row.get("voice_id") == POCKET_PRESET_ID]
    if len(matches) != 1 or matches[0].get("available") is not True:
        raise RuntimeError("Published Pocket preset is missing")
    receipt = matches[0]
    if (
        receipt.get("source_kind") != PRESET_KIND
        or receipt.get("consent_attested") is not False
        or receipt.get("model_revision") != status["model_revision"]
    ):
        raise RuntimeError("Pocket preset receipt is incompatible")
    config = PocketVoiceConfig.model_validate(
        {key: receipt.get(key) for key in PocketVoiceConfig.model_fields}
    )
    if config.source_kind != PRESET_KIND:
        raise RuntimeError("Pocket preset provenance is invalid")
    existing = store.snapshot(fresh=True)
    new_tenant = not any(
        v.voice_id == POCKET_PRESET_VOICE_ID for v in existing.voices_for("pocket")
    )
    if new_tenant:
        # Once the preset has been seeded, never undo an operator disabling it.
        # The store deletes default-valued rows, so absence of an override alone
        # cannot distinguish "untouched" from "explicitly disabled" on rerun.
        if not store.has_setting_override("pocket", "enabled"):
            store.patch_settings("pocket", {"enabled": True})
        store.put_voice(
            "pocket",
            POCKET_PRESET_VOICE_ID,
            VoiceUpsert(name="Alba (published preset)", config=config.model_dump()),
        )
    seed_house_voices(store, rows, status["model_revision"])
    return True


def seed_house_voices(store: TtsSettingsStore, rows: list[dict], revision: str) -> None:
    """Catalog BawtHub Female/Male from the worker's bundled states (TASK-3569).
    BawtHub Female is the install's default voice, so it must be there."""
    from bawthub.tts.house_voices import HOUSE_VOICES

    by_id = {row.get("voice_id"): row for row in rows}
    for voice in HOUSE_VOICES:
        receipt = by_id.get(voice.voice_id) or {}
        if (
            receipt.get("available") is not True
            or receipt.get("source_kind") != BUNDLED_KIND
            or receipt.get("model_revision") != revision
        ):
            raise RuntimeError(f"Bundled Pocket voice {voice.voice_id} is missing")
        if store.voice("pocket", voice.catalog_id) is not None:
            continue
        config = PocketVoiceConfig.model_validate(
            {key: receipt.get(key) for key in PocketVoiceConfig.model_fields}
        )
        store.put_voice(
            "pocket",
            voice.catalog_id,
            VoiceUpsert(name=voice.name, config=config.model_dump()),
        )


def main() -> None:
    store = get_store()
    url = store.get(PocketSettings).service_url
    with httpx.Client(base_url=url) as client:
        seeded = seed_preset(store, client)
    if seeded:
        print("Pocket published preset registered; existing overrides preserved")
    else:
        print("Pocket runs in cloning mode; no published preset to register")
        # Distinct from success, so bootstrap never sets the preset as default.
        raise SystemExit(NOT_APPLICABLE_EXIT)


if __name__ == "__main__":
    main()
