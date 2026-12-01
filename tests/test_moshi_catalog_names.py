"""Curated shared-path labels prefer enabled voices (TASK-1780)."""

import pytest

from bawthub.tts import settings
from bawthub.tts.base_provider import VoiceInfo
from bawthub.tts.moshi_provider import MoshiTTSProvider
from bawthub.tts.settings.models import TtsVoice
from bawthub.tts.settings.store import MemoryRepository, TtsSettingsStore


@pytest.mark.parametrize("seeded", [True, False], ids=["seeded", "curated-only"])
@pytest.mark.parametrize(
    ("rows", "expected"),
    [
        ([(False, "Retired"), (True, "Current")], "Current"),
        ([(True, "Current"), (False, "Retired")], "Current"),
        ([(False, "Retired"), (False, "Older")], "Retired"),
        ([(True, "Current"), (True, "Alternate")], "Current"),
        ([], "Seed name"),
    ],
    ids=[
        "disabled-before-enabled",
        "enabled-before-disabled",
        "disabled-only-fallback",
        "first-enabled-wins",
        "no-curated-fallback",
    ],
)
def test_shared_path_name_prefers_enabled_row(
    monkeypatch: pytest.MonkeyPatch,
    rows: list[tuple[bool, str]],
    expected: str,
    seeded: bool,
) -> None:
    path = "voices/shared.wav"
    repo = MemoryRepository()
    for index, (enabled, name) in enumerate(rows):
        repo.upsert_voice(
            TtsVoice(
                provider="moshi",
                voice_id=f"saved-{index}",
                name=name,
                enabled=enabled,
                config={"path_on_server": path},
            )
        )
    store = TtsSettingsStore(repo)
    monkeypatch.setattr(settings, "get_store", lambda: store)
    monkeypatch.setattr(
        MoshiTTSProvider, "_with_embedding_status", lambda _self, voice: voice
    )
    provider = MoshiTTSProvider(
        voice_catalog=[
            VoiceInfo(
                id="seed-id",
                name="Seed name",
                provider="moshi",
                extras={"source_type": "file", "path_on_server": path},
            )
        ]
        if seeded
        else []
    )

    voices = provider.available_voices

    if not rows and not seeded:
        assert voices == []
        return
    expected_id = (
        "seed-id"
        if seeded
        else f"saved-{next(i for i, (_, name) in enumerate(rows) if name == expected)}"
    )
    assert [(voice.id, voice.name) for voice in voices] == [(expected_id, expected)]
    assert voices[0].extras["path_on_server"] == path
