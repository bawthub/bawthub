"""TTS settings store, tts.toml rendering and legacy import (TASK-946)."""

import json
import tomllib
from pathlib import Path
from types import SimpleNamespace
from typing import cast

import pytest

from bawthub.tts.base_provider import BaseTTSProvider, VoiceInfo
from bawthub.tts.registry import TTSProviderRegistry
from bawthub.tts.settings import legacy_import, moshi_toml
from bawthub.tts.settings.models import (
    AzureSettings,
    GrokSettings,
    MoshiSettings,
    PlaybackSettings,
    VoiceUpsert,
)
from bawthub.tts.settings.store import (
    MemoryRepository,
    TtsSettingsStore,
    UnknownProvider,
    libpq_dsn,
)


def test_libpq_dsn_strips_prisma_schema_param():
    assert (
        libpq_dsn("postgresql://u:p@h:5432/db?schema=public")
        == "postgresql://u:p@h:5432/db"
    )
    assert libpq_dsn("postgresql://u:p@h/db?schema=app&sslmode=require") == (
        "postgresql://u:p@h/db?sslmode=require&options=-csearch_path%3Dapp"
    )


class ExpirableStore(TtsSettingsStore):
    def invalidate_cache(self) -> None:
        self._invalidate()

    def expire_cache(self) -> None:
        self._loaded_at = 0


@pytest.fixture
def repo() -> MemoryRepository:
    return MemoryRepository()


@pytest.fixture
def store(repo: MemoryRepository) -> ExpirableStore:
    return ExpirableStore(repo)


def test_missing_rows_mean_defaults(store: TtsSettingsStore):
    assert store.get(MoshiSettings) == MoshiSettings()
    assert store.get(PlaybackSettings).chat_output_gain == 2.6


def test_patch_writes_only_changed_keys(
    store: TtsSettingsStore, repo: MemoryRepository
):
    settings, changed = store.patch_settings("moshi", {"temp": 0.8, "n_q": 24})
    assert changed and settings.model_dump()["temp"] == 0.8
    # n_q equals its current (default) value -> no row
    assert repo.settings == {("moshi", "temp"): 0.8}
    assert store.get(MoshiSettings).temp == 0.8


def test_patch_back_to_default_deletes_row(
    store: TtsSettingsStore, repo: MemoryRepository
):
    store.patch_settings("playback", {"chat_output_gain": 1.25})
    assert repo.settings == {("playback", "chat_output_gain"): 1.25}
    _, changed = store.patch_settings("playback", {"chat_output_gain": 2.6})
    assert changed and repo.settings == {}


def test_noop_patch_reports_unchanged(store: TtsSettingsStore, repo: MemoryRepository):
    _, changed = store.patch_settings("grok", {"latency_mode": None})
    assert not changed and repo.settings == {}


def test_providers_are_isolated(store: TtsSettingsStore):
    store.patch_settings("azure", {"default_volume": "loud"})
    store.patch_settings("grok", {"latency_mode": 1})
    assert store.get(AzureSettings).default_volume == "loud"
    assert store.get(GrokSettings).latency_mode == 1
    assert store.get(MoshiSettings) == MoshiSettings()


@pytest.mark.parametrize(
    "provider,delta",
    [
        ("moshi", {"temp": 99}),  # out of range
        ("moshi", {"cfg_coef": 2.2}),  # not an allowed step
        ("moshi", {"temp": None}),  # non-nullable
        ("azure", {"typo": 1}),  # unknown key
        ("grok", {"latency_mode": 5}),  # ge/le
        ("playback", {"chat_output_gain": 9}),
    ],
)
def test_invalid_patch_rejected_and_nothing_written(
    store: TtsSettingsStore,
    repo: MemoryRepository,
    provider: str,
    delta: dict[str, object],
):
    with pytest.raises(ValueError):
        store.patch_settings(provider, delta)
    assert repo.settings == {}


def test_unknown_provider(store: TtsSettingsStore):
    with pytest.raises(UnknownProvider):
        store.patch_settings("openai", {"default_voice": "alloy"})
    with pytest.raises(UnknownProvider):
        store.put_voice("playback", "x", VoiceUpsert())


def test_voice_upsert_validates_provider_config(store: TtsSettingsStore):
    v = store.put_voice(
        "moshi",
        " vctk-p233 ",
        VoiceUpsert(name="Mira", config={"path_on_server": "vctk/p233_023.wav"}),
    )
    assert (v.voice_id, v.name, v.enabled) == ("vctk-p233", "Mira", True)
    saved_voice = store.voice("moshi", "vctk-p233")
    assert saved_voice is not None
    assert saved_voice.config == {"path_on_server": "vctk/p233_023.wav"}
    with pytest.raises(ValueError):
        store.put_voice("moshi", "bad", VoiceUpsert(config={}))  # path required
    with pytest.raises(ValueError):
        store.put_voice(
            "azure", "en-US-AriaNeural", VoiceUpsert(config={"style_degree": 5})
        )
    with pytest.raises(ValueError):
        store.put_voice(
            "grok", "eve", VoiceUpsert(config={"style": "x"})
        )  # no tuning for grok


def test_catalog_uses_saved_names_for_cloud_voices(
    store: TtsSettingsStore, monkeypatch: pytest.MonkeyPatch
):
    import bawthub.tts.settings as settings

    monkeypatch.setattr(settings, "get_store", lambda: store)
    store.put_voice("grok", "eve", VoiceUpsert(name="My Grok voice", config={}))
    store.put_voice(
        "azure", "en-US-Test", VoiceUpsert(name="My Azure voice", config={})
    )
    providers = [
        SimpleNamespace(
            provider_name=provider,
            is_available=True,
            available_voices=[VoiceInfo(id=vid, name="Generic", provider=provider)],
        )
        for provider, vid in [("grok", "eve"), ("azure", "en-US-Test")]
    ]
    registry = TTSProviderRegistry(cast(list[BaseTTSProvider], providers))
    assert [(voice.id, voice.name) for voice in registry.list_all_voices()] == [
        ("eve", "My Grok voice"),
        ("en-US-Test", "My Azure voice"),
    ]


def test_voice_update_and_delete(store: TtsSettingsStore):
    store.put_voice("azure", "en-US-AriaNeural", VoiceUpsert())
    store.put_voice(
        "azure",
        "en-US-AriaNeural",
        VoiceUpsert(enabled=False, config={"style": "cheerful"}),
    )
    v = store.voice("azure", "en-US-AriaNeural")
    assert v is not None
    assert (
        v.name == "en-US-AriaNeural"
        and not v.enabled
        and v.config == {"style": "cheerful"}
    )
    assert store.delete_voice("azure", "en-US-AriaNeural")
    assert not store.delete_voice("azure", "en-US-AriaNeural")
    assert store.voices("azure") == []


def test_cached_reads_survive_db_failure(
    store: ExpirableStore, repo: MemoryRepository, monkeypatch: pytest.MonkeyPatch
):
    store.patch_settings("playback", {"chat_output_gain": 1.25})
    store.invalidate_cache()
    assert store.get(PlaybackSettings).chat_output_gain == 1.25

    def boom():
        raise RuntimeError("db down")

    monkeypatch.setattr(repo, "load_settings", boom)
    store.expire_cache()  # force expiry
    assert store.get(PlaybackSettings).chat_output_gain == 1.25  # last good
    with pytest.raises(RuntimeError):
        store.snapshot(fresh=True)  # admin paths surface the error


def test_defaults_when_db_down_from_start(
    repo: MemoryRepository, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr(
        repo, "load_settings", lambda: (_ for _ in ()).throw(RuntimeError("down"))
    )
    assert TtsSettingsStore(repo).get(PlaybackSettings) == PlaybackSettings()


def test_bad_stored_value_only_drops_that_field(repo: MemoryRepository):
    repo.settings = {("moshi", "temp"): 99, ("moshi", "n_q"): 16, ("moshi", "gone"): 1}
    m = TtsSettingsStore(repo).get(MoshiSettings)
    assert m.temp == MoshiSettings().temp and m.n_q == 16


def test_render_is_valid_toml_matching_settings(tmp_path: Path):
    m = MoshiSettings(temp=0.75, batch_size=4, cfg_is_no_text=False)
    data = tomllib.loads(moshi_toml.render(m))
    module = data["modules"]["tts_py"]
    assert module["type"] == "Py" and module["path"] == "/api/tts_streaming"
    assert module["batch_size"] == 4
    assert module["py"]["temp"] == 0.75 and module["py"]["cfg_is_no_text"] is False


def test_write_if_changed(tmp_path: Path):
    path = tmp_path / "tts.toml"
    assert moshi_toml.write_if_changed(MoshiSettings(), path)
    assert not moshi_toml.write_if_changed(MoshiSettings(), path)
    assert moshi_toml.write_if_changed(MoshiSettings(temp=0.7), path)
    assert list(tmp_path.iterdir()) == [path]  # no temp files left behind


def test_seed_defaults_writes_missing_config_and_never_overwrites(tmp_path: Path):
    """Standalone GPU host: the gitignored tts.toml is seeded from code defaults."""
    path = tmp_path / "configs" / "tts.toml"
    assert moshi_toml.seed_defaults_if_missing(path)
    assert path.read_text() == moshi_toml.render(MoshiSettings())
    path.write_text("# rendered from the DB\n")
    assert not moshi_toml.seed_defaults_if_missing(path)
    assert path.read_text() == "# rendered from the DB\n"


def test_defaults_render_the_previously_committed_tts_toml():
    """MoshiSettings defaults == the tts.toml that was git-tracked pre-TASK-946."""
    data = tomllib.loads(moshi_toml.render(MoshiSettings()))["modules"]["tts_py"]
    assert data["batch_size"] == 2
    assert data["py"] | {} == {
        "log_folder": "/tmp/bawthub_logs",
        "voice_folder": "hf-snapshot://kyutai/tts-voices/**/*.safetensors",
        "default_voice": "vctk/p233_023.wav",
        "temp": 0.5,
        "cfg_coef": 2.5,
        "cfg_is_no_text": True,
        "padding_between": 0,
        "padding_bonus": 0.0,
        "n_q": 24,
        "max_padding": 10,
        "initial_padding": 2,
        "final_padding": 5,
        "interleaved_text_only": 2,
    }


LEGACY = {
    "version": 1,
    "updated_at": "x",
    "service": {"module_type": "Py"},
    "py": MoshiSettings().model_dump() | {"temp": 0.6},
    "azure": {
        "enabled": True,
        "default_voice": "en-US-JennyNeural",
        "max_buffer_words": 25,
        "default_volume": "loud",
        "default_rate": None,
    },
    "grok": {"enabled": True, "latency_mode": None},
    "openai": {"enabled": True, "default_voice": "alloy"},
    "playback": {"chat_output_gain": 1.25},
    "voices": [
        {
            "id": "vctk-p233",
            "name": "Mira",
            "good": True,
            "source": {
                "source_type": "file",
                "path_on_server": "vctk/p233_023.wav",
                "description": "",
            },
        },
        {
            "id": "old",
            "name": "Old",
            "good": False,
            "source": {
                "source_type": "file",
                "path_on_server": "vctk/p1.wav",
                "description": "meh",
            },
        },
    ],
    "azure_voice_favorites": ["en-US-AriaNeural", "en-US-AshleyNeural"],
    "azure_voices": [{"id": "en-US-AshleyNeural", "style": "cheerful"}],
    "grok_voice_favorites": ["eve"],
    "openai_voice_favorites": ["alloy"],
}


def test_legacy_import(
    tmp_path: Path,
    store: TtsSettingsStore,
    repo: MemoryRepository,
    monkeypatch: pytest.MonkeyPatch,
):
    monkeypatch.setenv("BAWTHUB_TTS_CONFIG_PATH", str(tmp_path / "tts.toml"))
    path = tmp_path / "tts_admin_state.json"
    path.write_text(json.dumps(LEGACY))
    path.with_suffix(".lock").write_text("")

    legacy_import.run(path, store)

    # only non-default, still-meaningful values become rows
    assert repo.settings == {
        ("moshi", "temp"): 0.6,
        ("azure", "default_volume"): "loud",
        ("playback", "chat_output_gain"): 1.25,
    }
    voices = {
        (v.provider, v.voice_id): v
        for v in store.voices("moshi") + store.voices("azure") + store.voices("grok")
    }
    assert voices[("moshi", "vctk-p233")].config == {
        "path_on_server": "vctk/p233_023.wav"
    }
    assert voices[("moshi", "vctk-p233")].name == "Mira"
    assert not voices[("moshi", "old")].enabled
    assert voices[("moshi", "old")].config["description"] == "meh"
    assert voices[("azure", "en-US-AriaNeural")].config == {}
    assert voices[("azure", "en-US-AshleyNeural")].config == {"style": "cheerful"}
    assert ("grok", "eve") in voices
    assert (
        tomllib.loads((tmp_path / "tts.toml").read_text())["modules"]["tts_py"]["py"][
            "temp"
        ]
        == 0.6
    )
    assert not path.exists() and not path.with_suffix(".lock").exists()


def test_legacy_import_refuses_non_empty_db(tmp_path: Path, store: TtsSettingsStore):
    store.patch_settings("playback", {"chat_output_gain": 1.0})
    path = tmp_path / "s.json"
    path.write_text(json.dumps(LEGACY))
    with pytest.raises(SystemExit):
        legacy_import.run(path, store)
    assert path.exists()


def test_stale_read_refreshes_off_thread_and_serves_stale(
    store: ExpirableStore, repo: MemoryRepository, monkeypatch: pytest.MonkeyPatch
):
    import threading

    store.patch_settings("playback", {"chat_output_gain": 1.25})
    store.invalidate_cache()
    assert store.get(PlaybackSettings).chat_output_gain == 1.25
    store.patch_settings("playback", {"chat_output_gain": 1.5})  # invalidates
    assert store.get(PlaybackSettings).chat_output_gain == 1.5

    release = threading.Event()
    started = threading.Event()
    real_load = repo.load_settings
    callers: list[threading.Thread] = []

    def slow_load():
        callers.append(threading.current_thread())
        started.set()
        release.wait(5)
        return real_load()

    monkeypatch.setattr(repo, "load_settings", slow_load)
    store.expire_cache()
    # Returns immediately with the stale value despite the blocked DB read.
    assert store.get(PlaybackSettings).chat_output_gain == 1.5
    assert store.get(PlaybackSettings).chat_output_gain == 1.5
    assert started.wait(5)
    assert len(callers) == 1 and callers[0] is not threading.current_thread()
    release.set()
    callers[0].join(5)
    assert not store._refreshing  # pyright: ignore[reportPrivateUsage]


def test_reads_after_a_write_never_load_on_the_event_loop(
    store: ExpirableStore, repo: MemoryRepository, monkeypatch: pytest.MonkeyPatch
):
    """Codex F3: a write must not leave readers to load synchronously."""
    import asyncio
    import threading
    import time as _time

    store.get(PlaybackSettings)  # warm
    store.patch_settings("playback", {"chat_output_gain": 1.25})
    real_load = repo.load_settings
    loaders: list[threading.Thread] = []

    def slow_load():
        loaders.append(threading.current_thread())
        _time.sleep(0.2)
        return real_load()

    monkeypatch.setattr(repo, "load_settings", slow_load)

    async def read_on_loop() -> float:
        t0 = _time.monotonic()
        value = store.get(PlaybackSettings).chat_output_gain
        assert _time.monotonic() - t0 < 0.05
        return value

    # Post-write cached read: the write itself refreshed the snapshot.
    assert asyncio.run(read_on_loop()) == 1.25
    assert loaders == []

    # Concurrent fresh read (admin thread) must not stall cached loop readers.
    fresh = threading.Thread(target=lambda: store.snapshot(fresh=True))
    fresh.start()
    _time.sleep(0.02)
    assert asyncio.run(read_on_loop()) == 1.25
    fresh.join(5)
    assert loaders and all(t is not threading.main_thread() for t in loaders)
