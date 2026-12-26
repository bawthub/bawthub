"""TASK-3208: voice health lists every configured TTS provider as a child.

The server's Voice pipeline check turns `checks` into child rows and pushes
the verdict on the app stream, so the chat reads provider health from it
instead of re-reading /v1/tts/providers.
"""

# pyright: reportPrivateUsage=false
import asyncio

import httpx
import pytest

from bawthub import main_websocket as ws
from bawthub.tts import azure_provider as az


def _children(health: ws.HealthStatus) -> dict[str, dict]:
    return {
        c["name"]: c
        for c in health.model_dump()["checks"]
        if c["name"].startswith("tts.")
    }


def test_configured_providers_become_children():
    health = ws.HealthStatus(
        tts_up=True,
        stt_up=True,
        llm_up=True,
        tts_providers=[
            {"name": "pocket", "configured": True, "healthy": True},
            {"name": "grok", "configured": True, "healthy": False},
            {"name": "azure", "configured": False, "healthy": False},
        ],
    )
    children = _children(health)
    assert set(children) == {"tts.pocket", "tts.grok"}
    assert children["tts.pocket"]["status"] == "ok"
    # A failing optional provider degrades, never downs, the pipeline.
    assert children["tts.grok"]["status"] == "degraded"
    assert children["tts.grok"]["reason"]
    assert health.ok is True


def test_moshi_asleep_on_purpose_is_ok_and_asleep():
    health = ws.HealthStatus(
        tts_up=False,
        stt_up=True,
        llm_up=True,
        tts_power="asleep",
        tts_providers=[{"name": "moshi", "configured": True, "healthy": False}],
    )
    moshi = _children(health)["tts.moshi"]
    assert moshi["status"] == "ok"
    assert moshi["asleep"] is True


def test_no_provider_snapshot_adds_no_children():
    health = ws.HealthStatus(tts_up=True, stt_up=True, llm_up=True)
    assert _children(health) == {}
    assert [c["name"] for c in health.model_dump()["checks"]] == ["stt", "llm", "tts"]


def test_paused_provider_is_ok_with_reason_unpaused_failure_degrades():
    """TASK-3669: an exhausted cloud quota reads ok + reason, not degraded."""
    health = ws.HealthStatus(
        tts_up=True,
        stt_up=True,
        llm_up=True,
        tts_providers=[
            {
                "name": "azure",
                "configured": True,
                "healthy": False,
                "paused": True,
                "detail": "Paused: quota exhausted",
            },
            {
                "name": "grok",
                "configured": True,
                "healthy": False,
                "paused": False,
                "detail": "probe failed",
            },
        ],
    )
    children = _children(health)
    assert children["tts.azure"]["status"] == "ok"
    assert children["tts.azure"]["reason"] == "Paused: quota exhausted"
    assert children["tts.grok"]["status"] == "degraded"


# TASK-3669: Azure's token probe is a billed call. It marks the provider
# paused only on a 403 quota rejection, and repeated health reads reuse one
# probe result instead of calling Azure each time.


def _provider(
    monkeypatch: pytest.MonkeyPatch, status: int, body: str, calls: list[int]
) -> az.AzureTTSProvider:
    monkeypatch.setattr(az, "_have_sdk", lambda: True)

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(1)
        return httpx.Response(status, text=body)

    real = httpx.AsyncClient
    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        lambda *a, **k: real(transport=httpx.MockTransport(handler)),  # pyright: ignore[reportUnknownLambdaType]
    )
    return az.AzureTTSProvider(speech_key="k", speech_region="eastus")


@pytest.mark.parametrize(
    "status,body,paused",
    [
        (403, "Out of call volume quota. Quota will be replenished in 10 days.", True),
        (403, "Access denied due to invalid subscription key.", False),
        (401, "quota", False),
        (200, "token", False),
    ],
)
def test_probe_pauses_only_on_403_quota(
    monkeypatch: pytest.MonkeyPatch, status: int, body: str, paused: bool
) -> None:
    p = _provider(monkeypatch, status, body, [])
    assert asyncio.run(p._probe_availability()) is (status == 200)
    assert p._quota_paused is paused


def test_repeated_probes_reuse_one_billed_call(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[int] = []
    p = _provider(monkeypatch, 200, "token", calls)

    async def many() -> list[bool]:
        return [await p._probe_availability() for _ in range(50)]

    assert all(asyncio.run(many()))
    assert len(calls) == 1
    p.speech_key = "other"  # a new key is probed fresh
    assert asyncio.run(p._probe_availability())
    assert len(calls) == 2


def test_azure_claims_its_voices_until_the_full_list_has_loaded():
    provider = az.AzureTTSProvider(speech_key="k", speech_region="eastus")
    ids = ("en-US-Ava:DragonHDLatestNeural", "zh-CN-liaoning-XiaobeiNeural")
    assert all(provider.owns_voice(voice) for voice in ids)
    assert not provider.owns_voice("eve")
    assert not provider.owns_voice("moshi/en-US-reader.wav")
    provider._full_catalog = True
    assert not provider.owns_voice("en-US-GoneNeural")
