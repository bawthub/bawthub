"""TASK-3208: voice health lists every configured TTS provider as a child.

The server's Voice pipeline check turns `checks` into child rows and pushes
the verdict on the app stream, so the chat reads provider health from it
instead of re-reading /v1/tts/providers.
"""

from bawthub import main_websocket as ws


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
