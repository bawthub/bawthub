"""One-shot import of the pre-TASK-946 tts_admin_state.json into the DB.

Run once per install that still has the JSON file:

    uv run python -m bawthub.tts.settings.legacy_import [path/to/tts_admin_state.json]

Refuses to run when the TTS tables already hold data (so it can't clobber
DB edits). After a successful import the JSON + its .lock are deleted —
back the JSON up first if you want a copy. Settings the new models no
longer carry (dead knobs: `enabled`, Azure `default_voice` /
`max_buffer_words`, the OpenAI section, `service`, `version`, ...) are
dropped; values equal to the defaults are not stored.
"""

import json
import logging
import sys
from pathlib import Path
from typing import Any

from bawthub.tts.settings import moshi_toml
from bawthub.tts.settings.models import PROVIDER_SETTINGS, MoshiSettings, VoiceUpsert
from bawthub.tts.settings.store import TtsSettingsStore, get_store

logger = logging.getLogger(__name__)

DEFAULT_PATH = Path(__file__).parents[2] / "tts_admin_state.json"

# Legacy JSON section → provider key.
_SECTIONS = {"py": "moshi", "azure": "azure", "grok": "grok", "playback": "playback"}


def plan_import(
    state: dict[str, Any],
) -> tuple[dict[str, dict[str, Any]], list[tuple[str, str, VoiceUpsert]]]:
    """Map the legacy document to (settings per provider, voice upserts)."""
    settings: dict[str, dict[str, Any]] = {}
    for section, provider in _SECTIONS.items():
        data = state.get(section) or {}
        fields = PROVIDER_SETTINGS[provider].model_fields
        settings[provider] = {k: v for k, v in data.items() if k in fields}

    voices: list[tuple[str, str, VoiceUpsert]] = []
    for v in state.get("voices") or []:
        source = v.get("source") or {}
        path = source.get("path_on_server")
        if not path:
            continue  # only file-backed Moshi voices were editable
        config = {"path_on_server": path}
        if source.get("description"):
            config["description"] = source["description"]
        voices.append(
            (
                "moshi",
                v["id"],
                VoiceUpsert(
                    name=v.get("name"), enabled=bool(v.get("good", True)), config=config
                ),
            )
        )

    # azure_voices (tuning) and azure_voice_favorites (ids) described the
    # same set; union them, tuning wins.
    azure: dict[str, dict[str, Any]] = {
        fav: {} for fav in state.get("azure_voice_favorites") or []
    }
    for cfg in state.get("azure_voices") or []:
        azure[cfg["id"]] = {
            k: cfg.get(k)
            for k in ("style", "style_degree", "role")
            if cfg.get(k) is not None
        }
    voices.extend(("azure", vid, VoiceUpsert(config=cfg)) for vid, cfg in azure.items())
    voices.extend(
        ("grok", vid, VoiceUpsert()) for vid in state.get("grok_voice_favorites") or []
    )
    return settings, voices


def run(path: Path, store: TtsSettingsStore) -> None:
    if not store.is_empty():
        raise SystemExit(
            "TTS tables already contain data; refusing to import over them."
        )
    state = json.loads(path.read_text())
    settings, voices = plan_import(state)
    for provider, delta in settings.items():
        if delta:
            store.patch_settings(provider, delta)
    for provider, voice_id, body in voices:
        store.put_voice(provider, voice_id, body)
    moshi_toml.write_if_changed(store.get(MoshiSettings))
    snap = store.snapshot(fresh=True)
    print(
        f"Imported {sum(len(d) for d in settings.values())} setting values "
        f"({len(snap.voices)} voices) from {path}"
    )
    path.unlink()
    path.with_suffix(".lock").unlink(missing_ok=True)
    print(f"Deleted {path} (+ .lock)")


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    run(Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_PATH, get_store())
