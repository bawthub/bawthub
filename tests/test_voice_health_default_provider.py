"""TASK-2449: TTS health follows an explicit non-Moshi default provider.

A Pocket-only install points the Moshi URL at a placeholder; its TTS health
must come from Pocket, while installs without that default keep Moshi's.
"""

import asyncio
from typing import Any, cast

import pytest

from bawthub import main_websocket as ws
from bawthub.tts.base_provider import BaseTTSProvider, ProviderStatus
from bawthub.tts.registry import TTSProviderRegistry


class _Provider:
    def __init__(self, name: str, healthy: bool):
        self.provider_name = name
        self.is_available = healthy
        self.probes = 0

    async def probe_availability(self) -> bool:
        self.probes += 1
        return self.is_available

    def describe_status(self) -> ProviderStatus:
        return ProviderStatus(
            name=self.provider_name,
            configured=True,
            healthy=self.is_available,
            voice_count=0,
        )


def _health(
    default: str | None,
    provider: _Provider,
    monkeypatch: pytest.MonkeyPatch,
) -> ws.HealthStatus:
    registry = TTSProviderRegistry(
        [cast(BaseTTSProvider, provider)], default_provider=default
    )
    monkeypatch.setattr(ws, "get_registry", lambda: registry)
    # Moshi's placeholder URL never answers on such an install.
    monkeypatch.setattr(ws, "_check_server_status", lambda *_a, **_k: False)
    uncached: Any = ws._get_health.__wrapped__  # pyright: ignore[reportPrivateUsage]
    return asyncio.run(uncached(None))


@pytest.mark.parametrize("healthy", [True, False])
def test_pocket_default_reports_pocket_health(
    monkeypatch: pytest.MonkeyPatch, healthy: bool
):
    pocket = _Provider("pocket", healthy)
    health = _health("pocket", pocket, monkeypatch)
    assert pocket.probes == 1
    assert health.tts_up is healthy
    tts = next(c for c in health.model_dump()["checks"] if c["name"] == "tts")
    assert tts["status"] == ("ok" if healthy else "down")
    assert tts["asleep"] is False


@pytest.mark.parametrize("default", [None, "moshi", "missing"])
def test_without_non_moshi_default_moshi_is_probed(
    monkeypatch: pytest.MonkeyPatch, default: str | None
):
    pocket = _Provider("pocket", True)
    health = _health(default, pocket, monkeypatch)
    # The `tts` verdict still follows Moshi; a healthy Pocket never vouches
    # for it. TASK-3208: Pocket is reported as its own child instead.
    assert health.tts_up is False
    children = {c["name"]: c["status"] for c in health.model_dump()["checks"]}
    assert children["tts"] == "down"
    assert children["tts.pocket"] == "ok"
