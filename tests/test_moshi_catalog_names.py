"""Curated shared-path labels prefer enabled voices (TASK-1780)."""

import pytest

from bawthub.tts import pocket_provider, settings
from bawthub.tts.base_provider import VoiceInfo
from bawthub.tts.house_voices import MOSHI_MIXES
from bawthub.tts.moshi_provider import MoshiTTSProvider
from bawthub.tts.registry import TTSProviderRegistry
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


def test_curated_id_sharing_a_seed_file_is_owned(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """TASK-3297: the catalog keeps the seed id for a shared file, but the
    curated id (a saved default voice) must still resolve to Moshi."""
    path = "vctk/p303_023.wav"
    repo = MemoryRepository()
    repo.upsert_voice(
        TtsVoice(
            provider="moshi",
            voice_id="saved-default",
            name="Saved",
            enabled=True,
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
                name="Seed",
                provider="moshi",
                extras={"source_type": "file", "path_on_server": path},
            )
        ]
    )

    assert [v.id for v in provider.available_voices] == ["seed-id"]
    assert provider.owns_voice("seed-id")
    assert provider.owns_voice("saved-default")
    assert not provider.owns_voice("never-saved")


def test_curated_mix_path_is_owned(monkeypatch: pytest.MonkeyPatch) -> None:
    """TASK-3570: the call picker sends a voice's file path. A curated-only
    mix (empty seed catalog) must still be claimed by Moshi by its path, or
    a Pocket-default tenant hands it to Pocket and the call goes silent."""
    path = "bawthub-mix/sample-mix.wav"
    repo = MemoryRepository()
    repo.upsert_voice(
        TtsVoice(
            provider="moshi",
            voice_id="sample-mix",
            name="Sample Mix",
            enabled=True,
            config={"path_on_server": path},
        )
    )
    store = TtsSettingsStore(repo)
    monkeypatch.setattr(settings, "get_store", lambda: store)
    monkeypatch.setattr(
        MoshiTTSProvider, "_with_embedding_status", lambda _self, voice: voice
    )
    provider = MoshiTTSProvider(voice_catalog=[])

    assert provider.owns_voice("sample-mix")
    assert provider.owns_voice(path)
    assert not provider.owns_voice("bawthub-mix/other.wav")


def test_mix_gender_comes_from_its_sources_and_house_voices_state_theirs(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """TASK-4666: the voice menus split on this; a mix of differing voices
    stays untagged instead of guessed."""
    women = ["vctk/p303_023.wav", "vctk/p239_023.wav"]
    man = "vctk/p245_023.wav"
    house = MOSHI_MIXES["bawthub-male"]["mix"]
    mixes = {
        "two-women": [{"path": p, "weight": 0.5} for p in women],
        "both": [{"path": p, "weight": 0.5} for p in (women[0], man)],
        "bawthub-male": house,
    }
    repo = MemoryRepository()
    for voice_id, mix in mixes.items():
        repo.upsert_voice(
            TtsVoice(
                provider="moshi",
                voice_id=voice_id,
                name=voice_id,
                config={"path_on_server": f"bawthub-mix/{voice_id}.wav", "mix": mix},
            )
        )
    for voice_id in ("pocket:bawthub-male", "pocket:clone"):
        repo.upsert_voice(TtsVoice(provider="pocket", voice_id=voice_id, name="v"))
    store = TtsSettingsStore(repo)
    monkeypatch.setattr(settings, "get_store", lambda: store)
    monkeypatch.setattr(pocket_provider, "get_store", lambda: store)
    monkeypatch.setattr(
        MoshiTTSProvider, "_with_embedding_status", lambda _self, voice: voice
    )

    listed = [
        *MoshiTTSProvider(voice_catalog=[]).available_voices,
        *pocket_provider.PocketTTSProvider().available_voices,
    ]

    assert {v.id: v.extras.get("gender") for v in listed} == {
        "two-women": "female",
        "both": None,
        "bawthub-male": "male",
        "pocket:bawthub-male": "male",
        "pocket:clone": None,
    }


def test_a_saved_voices_own_gender_wins_and_an_unknown_one_is_not_guessed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """TASK-4742: Narrator's word for a bot comes from here, by voice id or file."""
    repo = MemoryRepository()
    genders = {"labelled": "male", "plain": None}
    for name, gender in genders.items():
        repo.upsert_voice(
            TtsVoice(
                provider="moshi",
                voice_id=name,
                name=name,
                enabled=True,
                config={"path_on_server": f"voices/{name}.wav"}
                | ({"gender": gender} if gender else {}),
            )
        )
    store = TtsSettingsStore(repo)
    monkeypatch.setattr(settings, "get_store", lambda: store)
    monkeypatch.setattr(
        MoshiTTSProvider, "_with_embedding_status", lambda _self, voice: voice
    )
    monkeypatch.setattr(
        "bawthub.tts.moshi_voice_pins.voice_tag_extras",
        lambda path: {"gender": "female"} if "labelled" in path else {},
    )
    registry = TTSProviderRegistry([MoshiTTSProvider(voice_catalog=[])])

    for name, gender in genders.items():
        assert registry.voice_gender(name) == gender
        assert registry.voice_gender(f"voices/{name}.wav") == gender
    assert registry.voice_gender("nobody") is None
    assert registry.voice_gender(None) is None
