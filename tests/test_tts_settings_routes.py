"""ASGI contract for the /v1/tts/admin settings API (TASK-946). No live services."""

from collections.abc import AsyncIterator, Iterator
from pathlib import Path
from typing import TYPE_CHECKING

import httpx
import pytest

from bawthub.main_websocket import app
from bawthub.tts.settings.store import MemoryRepository, TtsSettingsStore, set_store
from tests.call_reply import start_reply

if TYPE_CHECKING:
    from conftest import FakeHfEmbeddings


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture
def repo(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[MemoryRepository]:
    monkeypatch.setenv("BAWTHUB_TTS_CONFIG_PATH", str(tmp_path / "tts.toml"))
    repo = MemoryRepository()
    set_store(TtsSettingsStore(repo))
    yield repo
    set_store(None)


@pytest.fixture
async def client(repo: MemoryRepository) -> AsyncIterator[httpx.AsyncClient]:
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as c:
        yield c


@pytest.mark.anyio
async def test_config_grouped_by_provider(client: httpx.AsyncClient):
    body = (await client.get("/v1/tts/admin/config")).json()
    assert set(body["providers"]) == {"moshi", "azure", "grok", "pocket", "playback"}
    assert body["providers"]["pocket"]["settings"]["enabled"] is False
    assert "voices" not in body["providers"]["playback"]
    assert body["providers"]["moshi"]["voices"] == []
    assert body["providers"]["playback"]["settings"] == {
        "chat_output_gain": 2.6,
        "speech_speed": 1.0,
    }
    assert body["providers"]["moshi"]["defaults"]["temp"] == 0.5
    assert {f["key"] for f in body["moshi_fields"]} >= {
        "temp",
        "cfg_coef",
        "batch_size",
    }


@pytest.mark.anyio
async def test_patch_settings(
    client: httpx.AsyncClient, repo: MemoryRepository, tmp_path: Path
):
    r = await client.patch(
        "/v1/tts/admin/settings/playback", json={"chat_output_gain": 3.0}
    )
    assert r.status_code == 200
    assert r.json() == {
        "settings": {"chat_output_gain": 3.0, "speech_speed": 1.0},
        "changed": True,
        "restart_required": False,
    }
    assert repo.settings == {("playback", "chat_output_gain"): 3.0}

    r = await client.patch("/v1/tts/admin/settings/moshi", json={"temp": 0.8})
    assert r.json()["restart_required"] is True
    assert "temp = 0.8" in (tmp_path / "tts.toml").read_text()
    again = await client.patch("/v1/tts/admin/settings/moshi", json={"temp": 0.8})
    assert (
        again.json()["changed"] is False and again.json()["restart_required"] is False
    )

    assert (
        await client.patch("/v1/tts/admin/settings/moshi", json={"temp": 99})
    ).status_code == 400
    assert (
        await client.patch("/v1/tts/admin/settings/azure", json={"typo": 1})
    ).status_code == 400
    assert (
        await client.patch("/v1/tts/admin/settings/openai", json={})
    ).status_code == 404


@pytest.mark.anyio
async def test_voice_crud(client: httpx.AsyncClient):
    r = await client.put(
        "/v1/tts/admin/voices/azure/en-US-AriaNeural",
        json={"config": {"style": "cheerful"}},
    )
    assert r.status_code == 200
    assert r.json() == {
        "id": "en-US-AriaNeural",
        "name": "en-US-AriaNeural",
        "enabled": True,
        "config": {"style": "cheerful"},
    }
    config = (await client.get("/v1/tts/admin/config")).json()
    assert config["providers"]["azure"]["voices"] == [r.json()]

    bad = await client.put("/v1/tts/admin/voices/moshi/x", json={"config": {}})
    assert bad.status_code == 400
    assert (
        await client.put("/v1/tts/admin/voices/playback/x", json={})
    ).status_code == 404

    assert (
        await client.delete("/v1/tts/admin/voices/azure/en-US-AriaNeural")
    ).status_code == 204
    assert (
        await client.delete("/v1/tts/admin/voices/azure/en-US-AriaNeural")
    ).status_code == 404


@pytest.mark.anyio
async def test_legacy_voices_endpoint_uses_curated_moshi(client: httpx.AsyncClient):
    await client.put(
        "/v1/tts/admin/voices/moshi/vctk-p233",
        json={"name": "Mira", "config": {"path_on_server": "vctk/p233_023.wav"}},
    )
    await client.put(
        "/v1/tts/admin/voices/moshi/old",
        json={"enabled": False, "config": {"path_on_server": "vctk/p1.wav"}},
    )
    shown = (await client.get("/v1/voices")).json()
    assert shown == [
        {
            "id": "vctk-p233",
            "name": "Mira",
            "good": True,
            "source": {"source_type": "file", "path_on_server": "vctk/p233_023.wav"},
        }
    ]
    assert len((await client.get("/v1/voices?all=true")).json()) == 2


@pytest.mark.anyio
async def test_curated_moshi_voice_outside_seed_catalog_is_listed(
    client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
):
    """TASK-1768: a voice added from the catalog browser has a server path the
    voices.yaml seed never listed; it must still reach the picker."""
    from bawthub.tts import registry as registry_mod
    from bawthub.tts.base_provider import VoiceInfo
    from bawthub.tts.moshi_provider import MoshiTTSProvider

    moshi = MoshiTTSProvider(
        voice_catalog=[
            VoiceInfo(
                id="vctk-p233-mira",
                name="Mira",
                provider="moshi",
                extras={"source_type": "file", "path_on_server": "vctk/p233_023.wav"},
            )
        ]
    )
    reg = registry_mod.TTSProviderRegistry()
    reg.register(moshi)
    monkeypatch.setattr(registry_mod, "_registry", reg)

    await client.put(
        "/v1/tts/admin/voices/moshi/vctk-p233",
        json={"name": "Mira", "config": {"path_on_server": "vctk/p233_023.wav"}},
    )
    added = await client.put(
        "/v1/tts/admin/voices/moshi/p232_023",
        json={"config": {"path_on_server": "vctk/p232_023.wav"}},
    )
    assert added.status_code == 200
    await client.put(
        "/v1/tts/admin/voices/moshi/off",
        json={"enabled": False, "config": {"path_on_server": "vctk/p999.wav"}},
    )

    voices = (await client.get("/v1/tts/voices?only_available=false")).json()["voices"]
    ids = [v["id"] for v in voices if v["provider"] == "moshi"]
    # Seed id kept for the shared path; browser-added voice now emitted; the
    # disabled one stays hidden.
    assert ids == ["vctk-p233-mira", "p232_023"]
    assert moshi.resolve_voice("p232_023") == "vctk/p232_023.wav"


@pytest.mark.anyio
async def test_curated_moshi_names_override_seed_names(
    client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
):
    """TASK-1768 r2: a seed voice that is also saved (including the default,
    and seed rows whose ids/names describe a different saved voice) appears
    once, under its saved name, with the seed id kept."""
    from bawthub.tts import registry as registry_mod
    from bawthub.tts.base_provider import VoiceInfo
    from bawthub.tts.moshi_provider import MoshiTTSProvider

    def seed(voice_id: str, name: str, path: str) -> VoiceInfo:
        return VoiceInfo(
            id=voice_id,
            name=name,
            provider="moshi",
            extras={"source_type": "file", "path_on_server": path},
        )

    moshi = MoshiTTSProvider(
        voice_catalog=[
            seed("vctk-p303-proto", "Proto", "vctk/p303.wav"),
            seed("vctk-p239", "VCTK p239", "vctk/p239.wav"),
            seed("expresso-ex04-awe-ch2", "Expresso Awe Ch2", "expresso/ex04.wav"),
        ]
    )
    reg = registry_mod.TTSProviderRegistry()
    reg.register(moshi)
    monkeypatch.setattr(registry_mod, "_registry", reg)

    for voice_id, name, path in [
        ("vctk-p303", "Nova", "vctk/p303.wav"),
        ("vctk-p239", "Proto", "vctk/p239.wav"),
        ("expresso-ex04-awe-ch2", "mommy", "expresso/ex04.wav"),
    ]:
        r = await client.put(
            f"/v1/tts/admin/voices/moshi/{voice_id}",
            json={"name": name, "config": {"path_on_server": path}},
        )
        assert r.status_code == 200

    voices = (await client.get("/v1/tts/voices?only_available=false")).json()["voices"]
    moshi_voices = [(v["id"], v["name"]) for v in voices if v["provider"] == "moshi"]
    assert moshi_voices == [
        ("vctk-p303-proto", "Nova"),
        ("vctk-p239", "Proto"),
        ("expresso-ex04-awe-ch2", "mommy"),
    ]


@pytest.mark.anyio
async def test_curated_moshi_voice_outside_seed_catalog_previews(
    client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
):
    """TASK-1768: /v1/tts/preview synthesizes a browser-added voice on Moshi
    with its curated server path, and the status count includes it."""
    from bawthub.tts import registry as registry_mod
    from bawthub.tts.base_provider import TTSAudioChunk
    from bawthub.tts.moshi_provider import MoshiTTSProvider

    moshi = MoshiTTSProvider(voice_catalog=[])
    reg = registry_mod.TTSProviderRegistry()
    reg.register(moshi)
    monkeypatch.setattr(registry_mod, "_registry", reg)

    async def healthy() -> bool:
        return True

    monkeypatch.setattr(moshi, "probe_availability", healthy)
    monkeypatch.setattr(MoshiTTSProvider, "is_available", property(lambda _self: True))
    engine_voices: list[str] = []

    class FakeSession:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc: object) -> bool:
            return False

        async def send(self, text: str) -> None:
            pass

        async def send_eos(self) -> None:
            pass

        def __aiter__(self):
            async def gen():
                yield TTSAudioChunk(pcm=[0.1, -0.1], sample_rate=24000)

            return gen()

    def new_session(**kwargs: object) -> FakeSession:
        engine_voices.append(str(kwargs["voice"]))
        return FakeSession()

    monkeypatch.setattr(moshi, "new_session", new_session)

    await client.put(
        "/v1/tts/admin/voices/moshi/p232_023",
        json={"config": {"path_on_server": "vctk/p232_023.wav"}},
    )
    r = await client.post("/v1/tts/preview", json={"voice": "p232_023"})
    assert r.status_code == 200, r.text
    assert r.content[:4] == b"RIFF"
    assert engine_voices == ["vctk/p232_023.wav"]
    assert moshi.describe_status().voice_count == 1


# ---- TASK-1791: Moshi voices without an embedding --------------------------

ENHANCED = "vctk/p254_023_enhanced.wav"


def _moshi_registry(monkeypatch: pytest.MonkeyPatch):
    from bawthub.tts import registry as registry_mod
    from bawthub.tts.moshi_provider import MoshiTTSProvider

    moshi = MoshiTTSProvider(voice_catalog=[])
    reg = registry_mod.TTSProviderRegistry()
    reg.register(moshi)
    monkeypatch.setattr(registry_mod, "_registry", reg)

    async def healthy() -> bool:
        return True

    monkeypatch.setattr(moshi, "probe_availability", healthy)
    monkeypatch.setattr(MoshiTTSProvider, "is_available", property(lambda _self: True))
    sessions: list[object] = []
    monkeypatch.setattr(moshi, "new_session", lambda **kw: sessions.append(kw))
    return moshi, sessions


@pytest.mark.anyio
async def test_moshi_add_without_embedding_is_rejected(
    client: httpx.AsyncClient, repo: MemoryRepository, hf_embeddings: "FakeHfEmbeddings"
):
    hf_embeddings.missing.add(ENHANCED)
    r = await client.put(
        "/v1/tts/admin/voices/moshi/p254_023_enhanced",
        json={"config": {"path_on_server": ENHANCED}},
    )
    assert r.status_code == 400
    assert "no speaker embedding" in r.json()["detail"]
    assert not any(v.voice_id == "p254_023_enhanced" for v in repo.load_voices())

    hf_embeddings.down = True
    r = await client.put(
        "/v1/tts/admin/voices/moshi/p232_023",
        json={"config": {"path_on_server": "vctk/p232_023.wav"}},
    )
    assert r.status_code == 503  # unverifiable add fails closed


@pytest.mark.anyio
async def test_moshi_mix_saves_without_its_own_embedding(
    client: httpx.AsyncClient, repo: MemoryRepository, hf_embeddings: "FakeHfEmbeddings"
):
    hf_embeddings.missing.add("bawthub-mix/duo.wav")
    r = await client.put(
        "/v1/tts/admin/voices/moshi/mix-duo",
        json={
            "name": "Duo",
            "config": {
                "path_on_server": "bawthub-mix/duo.wav",
                "local": True,
                "mix": [
                    {"path": "vctk/p232_023.wav", "weight": 0.5},
                    {"path": "vctk/p233_023.wav", "weight": 0.5},
                ],
            },
        },
    )
    assert r.status_code == 200, r.text
    assert any(v.voice_id == "mix-duo" for v in repo.load_voices())


@pytest.mark.anyio
async def test_existing_broken_moshi_row_is_flagged_not_deleted(
    client: httpx.AsyncClient, repo: MemoryRepository, hf_embeddings: "FakeHfEmbeddings"
):
    from bawthub.tts.settings.models import TtsVoice

    repo.upsert_voice(
        TtsVoice(
            provider="moshi",
            voice_id="p254_023_enhanced",
            name="p254",
            config={"path_on_server": ENHANCED},
        )
    )
    hf_embeddings.missing.add(ENHANCED)
    config = (await client.get("/v1/tts/admin/config")).json()
    assert config["moshi_embedding_suffix"] == ".1e68beda@240.safetensors"
    (row,) = config["providers"]["moshi"]["voices"]
    assert "no speaker embedding" in row["unavailable_reason"]

    # Renaming / disabling the existing row still works (same path).
    r = await client.put(
        "/v1/tts/admin/voices/moshi/p254_023_enhanced",
        json={"enabled": False, "config": {"path_on_server": ENHANCED}},
    )
    assert r.status_code == 200


@pytest.mark.anyio
async def test_moshi_voice_without_embedding_refuses_to_synthesize(
    client: httpx.AsyncClient,
    repo: MemoryRepository,
    monkeypatch: pytest.MonkeyPatch,
    hf_embeddings: "FakeHfEmbeddings",
):
    """Never the default voice in its place: preview fails visibly."""
    from bawthub.tts.settings.models import TtsVoice

    _, sessions = _moshi_registry(monkeypatch)
    repo.upsert_voice(
        TtsVoice(
            provider="moshi",
            voice_id="p254_023_enhanced",
            name="p254",
            config={"path_on_server": ENHANCED},
        )
    )
    hf_embeddings.missing.add(ENHANCED)

    r = await client.post("/v1/tts/preview", json={"voice": "p254_023_enhanced"})
    assert r.status_code >= 400
    assert "no speaker embedding" in r.text
    assert sessions == []

    listed = (await client.get("/v1/tts/voices")).json()["voices"]
    assert all(v["id"] != "p254_023_enhanced" for v in listed)
    everything = (await client.get("/v1/tts/voices?only_available=false")).json()[
        "voices"
    ]
    (flagged,) = [v for v in everything if v["id"] == "p254_023_enhanced"]
    assert "no speaker embedding" in flagged["extras"]["unavailable_reason"]


@pytest.mark.anyio
async def test_unverifiable_embedding_still_synthesizes(
    monkeypatch: pytest.MonkeyPatch,
    repo: MemoryRepository,
    hf_embeddings: "FakeHfEmbeddings",
):
    from bawthub.tts.settings.models import TtsVoice
    from bawthub.tts.utterance import select_voice_template

    moshi, _ = _moshi_registry(monkeypatch)
    repo.upsert_voice(
        TtsVoice(
            provider="moshi",
            voice_id="p232_023",
            name="p232",
            config={"path_on_server": "vctk/p232_023.wav"},
        )
    )
    hf_embeddings.down = True
    template, engine_voice = await select_voice_template("p232_023")
    assert template is moshi and engine_voice == "vctk/p232_023.wav"


@pytest.mark.anyio
async def test_realtime_call_refuses_voice_without_embedding(
    monkeypatch: pytest.MonkeyPatch,
    repo: MemoryRepository,
    hf_embeddings: "FakeHfEmbeddings",
):
    """The voice-call path (handler.start_up_tts) gets the same refusal, as a
    visible error event, whatever voice a stale client sends (TASK-1791)."""
    from bawthub import openai_realtime_api_events as ora
    from bawthub.handler import BawtHubHandler

    _, sessions = _moshi_registry(monkeypatch)
    hf_embeddings.missing.add(ENHANCED)
    handler = BawtHubHandler()
    handler.tts_mode = True
    handler.tts_voice = ENHANCED
    assert await handler.start_up_tts(start_reply(handler)) is None
    assert sessions == []
    event = handler.output_queue.get_nowait()
    assert isinstance(event, ora.Error)
    assert event.error.type == "warning"
    assert "no speaker embedding" in event.error.message


@pytest.mark.anyio
async def test_moshi_add_with_non_hf_voice_folder_is_allowed(
    client: httpx.AsyncClient, repo: MemoryRepository, hf_embeddings: "FakeHfEmbeddings"
):
    """A local voice_folder can't be asked; refusing every add as 'try again'
    would be wrong forever, so the add proceeds (logged)."""
    r = await client.patch(
        "/v1/tts/admin/settings/moshi",
        json={"voice_folder": "/models/voices/**/*.safetensors"},
    )
    assert r.status_code == 200, r.text
    hf_embeddings.down = True
    r = await client.put(
        "/v1/tts/admin/voices/moshi/local_voice",
        json={
            "name": "local",
            "enabled": True,
            "config": {"path_on_server": "custom/me.wav"},
        },
    )
    assert r.status_code == 200, r.text
    assert hf_embeddings.requests == []


@pytest.mark.anyio
async def test_legacy_voices_alias_keeps_curated_ids_over_seed_ids(
    client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
):
    """TASK-1766: the /v1/voices compatibility alias must advertise the curated
    id (what old HA installs saved), not the seed id sharing its path, and
    all=true must stay the curated set with real enabled flags."""
    from bawthub.tts import registry as registry_mod
    from bawthub.tts.base_provider import VoiceInfo
    from bawthub.tts.moshi_provider import MoshiTTSProvider

    seed = [
        VoiceInfo(
            id="vctk-p233-mira",
            name="Mira seed",
            provider="moshi",
            extras={"source_type": "file", "path_on_server": "vctk/p233_023.wav"},
        ),
        VoiceInfo(
            id="unselected-seed",
            provider="moshi",
            extras={"source_type": "file", "path_on_server": "vctk/p999.wav"},
        ),
    ]
    reg = registry_mod.TTSProviderRegistry()
    reg.register(MoshiTTSProvider(voice_catalog=seed))
    monkeypatch.setattr(registry_mod, "_registry", reg)

    await client.put(
        "/v1/tts/admin/voices/moshi/saved-custom-id",
        json={"name": "Mira", "config": {"path_on_server": "vctk/p233_023.wav"}},
    )
    await client.put(
        "/v1/tts/admin/voices/moshi/old",
        json={"enabled": False, "config": {"path_on_server": "vctk/p1.wav"}},
    )

    shown = (await client.get("/v1/voices")).json()
    assert [(v["id"], v["source"]["path_on_server"]) for v in shown] == [
        ("saved-custom-id", "vctk/p233_023.wav")
    ]
    every = (await client.get("/v1/voices?all=true")).json()
    assert sorted((v["id"], v["good"]) for v in every) == [
        ("old", False),
        ("saved-custom-id", True),
    ]
