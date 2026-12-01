"""TASK-1797: the xAI discovery list is distinct from the curated voice picker."""

from collections.abc import AsyncIterator, Iterator
from types import SimpleNamespace
from typing import cast
from unittest.mock import AsyncMock

import httpx
import pytest

import bawthub.tts.grok_provider as grok
import bawthub.tts.registry as registry_mod
from bawthub.main_websocket import app
from bawthub.tts.base_provider import BaseTTSProvider, VoiceInfo
from bawthub.tts.settings.models import VoiceUpsert
from bawthub.tts.settings.store import MemoryRepository, TtsSettingsStore, set_store


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


@pytest.fixture
def rig(
    monkeypatch: pytest.MonkeyPatch,
) -> Iterator[tuple[grok.GrokTTSProvider, TtsSettingsStore, MemoryRepository]]:
    repo = MemoryRepository()
    store = TtsSettingsStore(repo)
    set_store(store)
    monkeypatch.setattr(grok, "_voice_list_cache", {})
    provider = grok.GrokTTSProvider(api_key="fixture-key")
    monkeypatch.setattr(provider, "_last_known_available", True)
    monkeypatch.setattr(provider, "probe_availability", AsyncMock(return_value=True))
    monkeypatch.setattr(
        registry_mod, "_registry", registry_mod.TTSProviderRegistry([provider])
    )
    yield provider, store, repo
    set_store(None)


@pytest.fixture
async def client(
    rig: tuple[grok.GrokTTSProvider, TtsSettingsStore, MemoryRepository],
) -> AsyncIterator[httpx.AsyncClient]:
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as transport:
        yield transport


def _ids(response: httpx.Response) -> list[str]:
    assert response.status_code == 200, response.text
    return [voice["id"] for voice in response.json()["voices"]]


@pytest.mark.anyio
async def test_full_xai_catalog_is_browsable_without_changing_curated_picker_or_saved_voices(
    client: httpx.AsyncClient,
    rig: tuple[grok.GrokTTSProvider, TtsSettingsStore, MemoryRepository],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    provider, store, repo = rig
    discovered = [
        VoiceInfo(
            id=name, name=name.title(), provider="grok", extras={"voice_name": name}
        )
        for name in ("eve", "ara", "carina", "river", "glimmer")
    ]
    fetch = AsyncMock(return_value=discovered)
    monkeypatch.setattr(provider, "_fetch_voice_list", fetch)
    store.put_voice("grok", "eve", VoiceUpsert(name="My Eve"))
    saved = repo.load_voices()

    assert _ids(
        await client.get(
            "/v1/tts/voices?provider=grok&only_available=true&all=true&refresh=true"
        )
    ) == ["eve", "ara", "carina", "river", "glimmer"]
    assert _ids(
        await client.get("/v1/tts/voices?provider=grok&only_available=true")
    ) == ["eve"]
    assert [v.id for v in provider.available_voices] == ["eve", "ara", "carina"]
    assert (
        await registry_mod.get_registry().select_template("river", strict=True)
        is provider
    )
    assert repo.load_voices() == saved
    assert (await client.get("/v1/tts/voices?provider=grok&all=true")).json()["voices"][
        0
    ]["name"] == "My Eve"
    fetch.assert_awaited_once()


@pytest.mark.anyio
async def test_full_catalog_without_xai_discovery_fails_visibly_but_picker_remains_curated(
    client: httpx.AsyncClient,
    rig: tuple[grok.GrokTTSProvider, TtsSettingsStore, MemoryRepository],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    provider, _store, _repo = rig
    monkeypatch.setattr(provider, "_fetch_voice_list", AsyncMock(return_value=None))

    response = await client.get(
        "/v1/tts/voices?provider=grok&only_available=true&all=true&refresh=true"
    )
    assert response.status_code == 503
    assert "catalog" in response.text.lower()
    assert _ids(
        await client.get("/v1/tts/voices?provider=grok&only_available=true")
    ) == ["eve", "ara", "carina"]


@pytest.mark.anyio
async def test_scoped_refresh_recovers_after_failed_startup_without_refreshing_other_providers(
    client: httpx.AsyncClient,
    rig: tuple[grok.GrokTTSProvider, TtsSettingsStore, MemoryRepository],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    provider, _store, _repo = rig
    other = SimpleNamespace(
        provider_name="fixture-other",
        is_available=True,
        available_voices=[],
        full_voice_catalog=[],
        probe_availability=AsyncMock(return_value=True),
        refresh_voice_status=AsyncMock(),
        refresh_catalog=AsyncMock(),
    )
    registry_mod.get_registry().register(cast(BaseTTSProvider, other))
    fetch = AsyncMock(
        side_effect=[None, [VoiceInfo(id="river", name="River", provider="grok")]]
    )
    monkeypatch.setattr(provider, "_fetch_voice_list", fetch)
    assert (
        await client.get("/v1/tts/voices?provider=grok&all=true&refresh=true")
    ).status_code == 503
    assert _ids(
        await client.get("/v1/tts/voices?provider=grok&all=true&refresh=true")
    ) == ["river"]
    assert fetch.await_count == 2
    other.refresh_catalog.assert_not_awaited()


@pytest.mark.anyio
async def test_unfiltered_full_catalog_keeps_other_providers_and_reports_partial_failure(
    client: httpx.AsyncClient,
    rig: tuple[grok.GrokTTSProvider, TtsSettingsStore, MemoryRepository],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    provider, _store, _repo = rig
    monkeypatch.setattr(provider, "_fetch_voice_list", AsyncMock(return_value=None))
    other = SimpleNamespace(
        provider_name="fixture-other",
        is_available=True,
        available_voices=[
            VoiceInfo(id="other-voice", name="Other", provider="fixture-other")
        ],
        full_voice_catalog=[
            VoiceInfo(id="other-voice", name="Other", provider="fixture-other")
        ],
        probe_availability=AsyncMock(return_value=True),
        refresh_voice_status=AsyncMock(),
        refresh_catalog=AsyncMock(),
    )
    registry_mod.get_registry().register(cast(BaseTTSProvider, other))

    response = await client.get("/v1/tts/voices?all=true&refresh=true")
    assert response.status_code == 200
    assert _ids(response) == ["other-voice"]
    assert response.json()["catalog_errors"] == {
        "grok": "Full Grok voice catalog unavailable; retry xAI discovery"
    }
    assert (
        await client.get("/v1/tts/voices?provider=grok&all=true")
    ).status_code == 503


@pytest.mark.anyio
async def test_saved_discovered_voice_still_routes_when_discovery_fails_or_key_rotates(
    rig: tuple[grok.GrokTTSProvider, TtsSettingsStore, MemoryRepository],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    provider, store, _repo = rig
    store.put_voice("grok", "river", VoiceUpsert(name="My River"))
    monkeypatch.setattr(provider, "_fetch_voice_list", AsyncMock(return_value=None))
    await provider.refresh_catalog()
    assert (
        await registry_mod.get_registry().select_template("river", strict=True)
        is provider
    )
    provider.api_key = "rotated-fixture-key"
    assert (
        await registry_mod.get_registry().select_template("river", strict=True)
        is provider
    )
    assert (
        await registry_mod.get_registry().select_template("not-saved", strict=True)
        is None
    )


@pytest.mark.anyio
async def test_full_catalog_is_scoped_to_current_credentials(
    rig: tuple[grok.GrokTTSProvider, TtsSettingsStore, MemoryRepository],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    provider, _store, _repo = rig
    monkeypatch.setattr(
        provider,
        "_fetch_voice_list",
        AsyncMock(return_value=[VoiceInfo(id="river", name="River", provider="grok")]),
    )
    await provider.refresh_catalog()
    assert "river" in [voice.id for voice in provider.full_voice_catalog]
    monkeypatch.setattr(grok, "_VOICE_LIST_TTL_SEC", -1)
    monkeypatch.setattr(provider, "_fetch_voice_list", AsyncMock(return_value=None))
    await provider.refresh_catalog()
    assert [voice.id for voice in provider.full_voice_catalog] == ["river"]
    provider.api_key = "rotated-fixture-key"
    with pytest.raises(Exception, match="catalog"):
        _ = provider.full_voice_catalog
    assert [v.id for v in provider.available_voices] == ["eve", "ara", "carina"]
