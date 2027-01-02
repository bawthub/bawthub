"""TASK-5156: a bot can ask whether a voice would be spoken before it is saved."""

from collections.abc import Iterator
from unittest.mock import AsyncMock

import httpx
import pytest

import bawthub.tts.grok_provider as grok
import bawthub.tts.registry as registry_mod
from bawthub.main_websocket import app
from bawthub.tts.settings.store import MemoryRepository, TtsSettingsStore, set_store


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


@pytest.fixture
def provider(monkeypatch: pytest.MonkeyPatch) -> Iterator[grok.GrokTTSProvider]:
    set_store(TtsSettingsStore(MemoryRepository()))
    monkeypatch.setattr(grok, "_voice_list_cache", {})
    monkeypatch.setattr(registry_mod, "STRICT_REPROBE_DELAY_SEC", 0)
    provider = grok.GrokTTSProvider(api_key="fixture-key")
    monkeypatch.setattr(provider, "refresh_catalog", AsyncMock())
    monkeypatch.setattr(
        registry_mod, "_registry", registry_mod.TTSProviderRegistry([provider])
    )
    yield provider
    set_store(None)


async def _check(voice: str) -> dict[str, object]:
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get("/v1/tts/voices/check", params={"voice": voice})
    assert response.status_code == 200, response.text
    return response.json()


@pytest.mark.anyio
async def test_only_a_voice_that_would_be_spoken_passes(
    provider: grok.GrokTTSProvider, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def probe(up: bool) -> bool:
        monkeypatch.setattr(provider, "_last_known_available", up)
        return up

    monkeypatch.setattr(provider, "probe_availability", lambda: probe(True))
    assert await _check("eve") == {"ok": True, "reason": None}
    assert await _check("halo") == {
        "ok": False,
        "reason": "This voice isn't available here",
    }

    monkeypatch.setattr(provider, "probe_availability", lambda: probe(False))
    monkeypatch.setattr(
        registry_mod, "_registry", registry_mod.TTSProviderRegistry([provider])
    )
    assert await _check("eve") == {
        "ok": False,
        "reason": "Grok isn't reachable right now",
    }
