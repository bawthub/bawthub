"""TASK-2327: voice health states its own verdict for an intentionally asleep TTS.

`ok` and the per-component `checks` treat Moshi TTS that idle sleep stopped
on purpose as healthy, while a TTS that is down while awake, or whose wake
failed, still fails.
"""

import pytest

from bawthub import main_websocket as ws


def _tts(health: ws.HealthStatus) -> dict:
    checks = health.model_dump()["checks"]
    return next(c for c in checks if c["name"] == "tts")


@pytest.mark.parametrize("power", ["sleeping", "asleep", "waking"])
def test_intentionally_asleep_tts_is_healthy(power: str):
    health = ws.HealthStatus(tts_up=False, stt_up=True, llm_up=True, tts_power=power)
    assert health.ok is True
    tts = _tts(health)
    assert tts["status"] == "ok"
    assert tts["asleep"] is True
    assert tts["reason"]
    # The raw component flag stays honest for older readers.
    assert health.model_dump()["tts_up"] is False


def test_awake_and_up_is_healthy_and_not_asleep():
    health = ws.HealthStatus(tts_up=True, stt_up=True, llm_up=True, tts_power="awake")
    assert health.ok is True
    tts = _tts(health)
    assert tts == {"name": "tts", "status": "ok", "reason": None, "asleep": False}


def test_down_while_awake_fails():
    health = ws.HealthStatus(tts_up=False, stt_up=True, llm_up=True, tts_power="awake")
    assert health.ok is False
    tts = _tts(health)
    assert tts["status"] == "down"
    assert tts["asleep"] is False


def test_failed_wake_fails_even_though_asleep():
    health = ws.HealthStatus(
        tts_up=False,
        stt_up=True,
        llm_up=True,
        tts_power="asleep",
        tts_power_error="wake failed (http_502)",
    )
    assert health.ok is False
    tts = _tts(health)
    assert tts["status"] == "down"
    assert "wake failed (http_502)" in tts["reason"]


def test_failed_sleep_while_up_is_degraded():
    health = ws.HealthStatus(
        tts_up=True,
        stt_up=True,
        llm_up=True,
        tts_power="awake",
        tts_power_error="sleep refused (busy)",
    )
    assert health.ok is True
    tts = _tts(health)
    assert tts["status"] == "degraded"
    assert "sleep refused (busy)" in tts["reason"]


@pytest.mark.parametrize("stt,llm", [(False, True), (True, False)])
def test_sleeping_tts_does_not_hide_other_outages(stt: bool, llm: bool):
    health = ws.HealthStatus(tts_up=False, stt_up=stt, llm_up=llm, tts_power="asleep")
    assert health.ok is False
    by_name = {c["name"]: c["status"] for c in health.model_dump()["checks"]}
    assert by_name["stt"] == ("ok" if stt else "down")
    assert by_name["llm"] == ("ok" if llm else "down")
    assert by_name["tts"] == "ok"
