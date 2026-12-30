"""BawtHub's own default voices, BawtHub Female and BawtHub Male (TASK-3563).

Each ships as a reference recording in ``house_voices/``. Whenever Pocket can
clone (at startup, and when cloning is switched on), any of them missing from
the catalog is cloned into Pocket under its own ID, then the voice-cloning
state topic is marked so the setup wizard's picker refetches.

Sources: VCTK speakers (CC-BY 4.0, CSTR, University of Edinburgh) and Kyutai's
published ``unmute-prod-website/developer-1`` recording, blended with Moshi
and read aloud to make these references.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from pathlib import Path
from typing import Any

log = logging.getLogger(__name__)

HOUSE_DIR = Path(__file__).with_name("house_voices")


@dataclass(frozen=True)
class HouseVoice:
    voice_id: str
    name: str
    gender: str

    @property
    def catalog_id(self) -> str:
        return f"pocket:{self.voice_id}"

    def reference(self) -> bytes:
        return (HOUSE_DIR / f"{self.voice_id}.wav").read_bytes()


HOUSE_VOICES = (
    HouseVoice("bawthub-female", "BawtHub Female", "female"),
    HouseVoice("bawthub-male", "BawtHub Male", "male"),
)

# Gender by voice ID, for the voice menus' Female and Male headings: the male
# mix blends in an untagged and a female recording, so its sources can't say.
HOUSE_GENDERS = {v.voice_id: v.gender for v in HOUSE_VOICES}

# The voice bots speak with when the owner never picks one in Setup.
FALLBACK_DEFAULT = "pocket:bawthub-female"

# The Moshi mixes the references were read from. Seeded as curated Moshi
# rows so a GPU install speaks them natively; their Pocket clones stand in
# while Moshi sleeps (standin.py).
MOSHI_MIXES: dict[str, dict[str, Any]] = {
    "bawthub-female": {
        "name": "BawtHub Female",
        "mix": [
            {"path": "vctk/p239_023.wav", "weight": 0.3333},
            {"path": "vctk/p233_023.wav", "weight": 0.3333},
            {"path": "vctk/p303_023.wav", "weight": 0.3333},
        ],
    },
    "bawthub-male": {
        "name": "BawtHub Male",
        "mix": [
            {"path": "unmute-prod-website/developer-1.mp3", "weight": 0.6},
            {"path": "vctk/p233_023.wav", "weight": 0.4},
        ],
    },
}


def ensure_moshi_mixes(store: Any) -> list[str]:
    """Add any missing BawtHub mix row to the curated Moshi voices. Returns
    the voice IDs added; an existing row (even one the owner edited) stays."""
    from bawthub.tts.settings.models import VoiceUpsert

    added: list[str] = []
    for voice_id, spec in MOSHI_MIXES.items():
        if store.voice("moshi", voice_id) is not None:
            continue
        store.put_voice(
            "moshi",
            voice_id,
            VoiceUpsert(
                name=spec["name"],
                config={
                    "path_on_server": f"bawthub-mix/{voice_id}.wav",
                    "local": True,
                    "mix": spec["mix"],
                },
            ),
        )
        added.append(voice_id)
    if added:
        log.info("Seeded BawtHub Moshi mixes: %s", added)
    return added


async def ensure_default_voice() -> bool:
    """Set the global ``default_voice`` to BawtHub Female when it is unset,
    so a fresh install speaks before the owner picks. Never raises."""
    from bawthub.connections import service_headers
    from bawthub.llm_client import request_json

    headers = service_headers()
    try:
        saved = await request_json(
            "GET",
            "/v1/settings",
            deadline=10,
            params={"scope_type": "global", "key": "default_voice"},
            headers=headers,
        )
        for row in saved.get("settings") or []:
            value = row.get("value")
            if (
                row.get("key") == "default_voice"
                and isinstance(value, str)
                and value.strip()
            ):
                return False
        await request_json(
            "PUT",
            "/v1/settings",
            deadline=10,
            json={
                "scope_type": "global",
                "key": "default_voice",
                "value": FALLBACK_DEFAULT,
            },
            headers=headers,
        )
    except Exception:
        log.warning("Could not set the fallback default voice", exc_info=True)
        return False
    log.info("Default voice unset; set it to %s", FALLBACK_DEFAULT)
    return True


SOURCE_LABEL = "BawtHub house voice (VCTK CC-BY 4.0 + Kyutai developer-1 blend)"


def missing(present: set[str]) -> list[HouseVoice]:
    return [v for v in HOUSE_VOICES if v.catalog_id not in present]


async def ensure_registered() -> list[str]:
    """Clone any missing house voice into Pocket. Never raises; returns the
    catalog IDs registered by this call."""
    from bawthub.tts import cloning_setup, pocket_admin
    from bawthub.tts.settings.store import get_store

    status = await cloning_setup.pocket_status()
    if not status or not status.get("cloning_available") or status.get("loading"):
        return []
    voices = get_store().voices("pocket")
    fallback_present = FALLBACK_DEFAULT in {v.voice_id for v in voices}
    # A row from a preset install's bundled state (TASK-3569) is not served by
    # the cloning worker: clone it from its reference, keeping the catalog ID.
    present = {
        v.voice_id
        for v in voices
        if v.config.get("source_kind") != "bundled_preset_state"
    }
    added: list[str] = []
    for voice in missing(present):
        try:
            await pocket_admin.register_reference(
                voice.voice_id, voice.name, SOURCE_LABEL, voice.reference()
            )
            added.append(voice.catalog_id)
        except Exception:
            log.warning(
                "House voice %s registration failed", voice.voice_id, exc_info=True
            )
    if added:
        log.info("Registered house voices: %s", added)
        await cloning_setup.mark_changed()
    if fallback_present or FALLBACK_DEFAULT in added:
        await ensure_default_voice()
    return added
