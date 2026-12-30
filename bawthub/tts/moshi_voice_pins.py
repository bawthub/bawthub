"""The kyutai/tts-voices revision Moshi loads voices from (TASK-2600).

services/moshi-server/tts_voices_manifest.json pins one repo revision and the
SHA-256 and size of every embedding and reference recording in it. The Moshi
worker fetches its embeddings from that list; the voice backend answers
embedding checks from it without asking HuggingFace and verifies stand-in
reference recordings against it. The image copies the manifest beside this
module; a source checkout reads it from services/moshi-server.
"""

from __future__ import annotations

import json
import urllib.parse
from collections.abc import Iterable
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

MANIFEST_NAME = "tts_voices_manifest.json"
_CANDIDATES = (
    Path(__file__).with_name(MANIFEST_NAME),
    Path(__file__).resolve().parents[2] / "services" / "moshi-server" / MANIFEST_NAME,
)


@dataclass(frozen=True)
class VoicePins:
    repo: str
    revision: str
    files: dict[str, tuple[str, int]]  # path -> (sha256, size)

    def url(self, path: str) -> str:
        return (
            f"https://huggingface.co/{self.repo}/resolve/{self.revision}/"
            f"{urllib.parse.quote(path)}"
        )


TAGS_NAME = "tts_voices_tags.json"


@lru_cache(maxsize=1)
def voice_tags() -> dict[str, dict]:
    """TASK-2988: per-voice gender and same-speaker group, keyed by repo path.

    Written offline by services/moshi-server/scan_voice_tags.py; empty when
    the file isn't present, so voices simply show untagged.
    """
    for candidate in (
        Path(__file__).with_name(TAGS_NAME),
        _CANDIDATES[1].with_name(TAGS_NAME),
    ):
        if candidate.is_file():
            return dict(json.loads(candidate.read_text()).get("voices") or {})
    return {}


def voice_tag_extras(path: str | None) -> dict:
    """Catalog extras for one voice path: gender, speaker, speaker_size."""
    tag = voice_tags().get(path or "")
    if not tag:
        return {}
    return {k: tag[k] for k in ("gender", "speaker", "speaker_size") if k in tag}


def mix_gender(sources: Iterable[str]) -> str | None:
    """A mix's gender when every voice blended into it is tagged the same
    (TASK-4666); None when they differ or one is untagged."""
    genders = {voice_tag_extras(path).get("gender") for path in sources}
    gender = genders.pop() if len(genders) == 1 else None
    return gender if gender in ("female", "male") else None


@lru_cache(maxsize=1)
def voice_pins() -> VoicePins | None:
    """The pinned voices manifest, or None when neither location has it."""
    for candidate in _CANDIDATES:
        if candidate.is_file():
            data = json.loads(candidate.read_text())
            return VoicePins(
                repo=data["repo"],
                revision=data["revision"],
                files={p: (sha, size) for p, (sha, size) in data["files"].items()},
            )
    return None
