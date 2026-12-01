"""Idempotent tenant-only Pocket preset seed. Run inside the voice backend.

The worker is the receipt authority; the DB is the settings/catalog authority.
Existing settings and voices are never overwritten by a bootstrap rerun.
"""

import httpx

from bawthub.constants import POCKET_PRESET_ID, POCKET_PRESET_VOICE_ID
from bawthub.tts.settings.models import PocketSettings, PocketVoiceConfig, VoiceUpsert
from bawthub.tts.settings.store import TtsSettingsStore, get_store

PRESET_KIND = "published_preset_embedding"


def seed_preset(store: TtsSettingsStore, client: httpx.Client) -> None:
    health = client.get("/health", timeout=5)
    health.raise_for_status()
    status = health.json()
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


def main() -> None:
    store = get_store()
    url = store.get(PocketSettings).service_url
    with httpx.Client(base_url=url) as client:
        seed_preset(store, client)
    print("Pocket published preset registered; existing overrides preserved")


if __name__ == "__main__":
    main()
