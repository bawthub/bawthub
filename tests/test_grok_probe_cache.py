"""Grok health probe cache (TASK-1728): /v1/health polls must not hit xAI each time."""

import asyncio
from types import SimpleNamespace

import pytest

import bawthub.tts.grok_provider as grok
import bawthub.tts.settings as tts_settings
from bawthub.tts.settings.models import GrokSettings


@pytest.fixture
def rig(monkeypatch: pytest.MonkeyPatch):
    state = SimpleNamespace(
        now=1000.0,
        ok=True,
        calls=0,
        latency=0.0,
        settings=GrokSettings(probe_ttl_s=60, probe_failure_ttl_s=10),
    )
    monkeypatch.setattr(
        tts_settings,
        "get_store",
        lambda: SimpleNamespace(get=lambda _cls: state.settings),
    )
    monkeypatch.setattr(grok.time, "monotonic", lambda: state.now)
    provider = grok.GrokTTSProvider(api_key="k1")

    async def upstream() -> bool:
        state.calls += 1
        state.now += state.latency  # the request itself takes time
        return state.ok

    monkeypatch.setattr(provider, "_probe_upstream", upstream)
    state.provider = provider
    return state


def probe(rig: SimpleNamespace) -> bool:
    return asyncio.run(rig.provider.probe_availability())


def test_polls_within_ttl_make_one_upstream_call(rig: SimpleNamespace):
    for step in range(10):
        rig.now = 1000.0 + step * 5  # 0..45s, inside the 60s TTL
        assert probe(rig) is True
    assert rig.calls == 1


def test_success_expires_and_reprobes_so_an_outage_shows_within_ttl(
    rig: SimpleNamespace,
):
    probe(rig)
    rig.ok, rig.now = False, 1060.0
    assert probe(rig) is False and rig.calls == 2


def test_failure_is_cached_only_briefly(rig: SimpleNamespace):
    rig.ok = False
    assert probe(rig) is False
    rig.now = 1009.0
    assert probe(rig) is False and rig.calls == 1
    rig.ok, rig.now = True, 1010.0
    assert probe(rig) is True and rig.calls == 2


def test_key_change_bypasses_the_cache(rig: SimpleNamespace):
    probe(rig)
    rig.provider.api_key = "k2"
    probe(rig)
    assert rig.calls == 2


def test_ttl_comes_from_settings(rig: SimpleNamespace):
    rig.settings = GrokSettings(probe_ttl_s=5, probe_failure_ttl_s=1)
    probe(rig)
    rig.now = 1005.0
    probe(rig)
    assert rig.calls == 2


def test_slow_failed_probe_is_stamped_when_it_finishes(rig: SimpleNamespace):
    # A 3s timeout with a 1s failure TTL must still hold the result for 1s.
    rig.settings = GrokSettings(probe_ttl_s=60, probe_failure_ttl_s=1)
    rig.ok, rig.latency = False, 3.0
    assert probe(rig) is False  # finishes at t=1003
    rig.latency, rig.now = 0.0, 1003.5
    assert probe(rig) is False and rig.calls == 1


def test_settings_bounds():
    with pytest.raises(ValueError):
        GrokSettings(probe_ttl_s=1)
    with pytest.raises(ValueError):
        GrokSettings(probe_failure_ttl_s=0)
