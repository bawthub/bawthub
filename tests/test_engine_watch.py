"""TASK-4894: an engine that answers but no longer works is down.

The stuck readings are the ones captured while a graphics card had dropped off
the bus: every slot taken, step counters frozen, /api/build_info still 200.
"""

import asyncio
from pathlib import Path
from typing import Any

import pytest
import yaml

from bawthub import engine_watch as ew
from bawthub import main_websocket as ws
from bawthub.tts import idle_sleep, moshi_provider


class Clock:
    now = 0.0

    def __call__(self) -> float:
        return self.now


def tts(steps: float, open_: float) -> dict[str, float]:
    return ew.parse_metrics(
        "# HELP py_total_steps x\n"
        f'py_open_channels{{handler="all"}} {open_}\n'
        f'py_total_steps{{handler="all"}} {steps}\n'
    )


def stt(steps: float, open_: float, connects: float) -> dict[str, float]:
    return {
        "asr_model_step_duration_count": steps,
        "asr_open_channels": open_,
        "asr_connect": connects,
    }


def run(watch: ew.EngineWatch, clock: Clock, readings: list, gap: float = 60) -> bool:
    for reading in readings:
        watch.note(reading)
        clock.now += gap
    return watch.stuck


def tts_watch(clock: Clock) -> ew.EngineWatch:
    return ew.EngineWatch(ew.tts_sample, clock=clock)


def stt_watch(clock: Clock) -> ew.EngineWatch:
    return ew.EngineWatch(ew.stt_sample, needs_new_connection=True, clock=clock)


def test_tts_with_open_channels_and_no_steps_is_stuck():
    clock = Clock()
    watch = tts_watch(clock)
    assert run(watch, clock, [tts(1744459, 4)]) is False
    assert run(watch, clock, [tts(1744459, 4)]) is True
    # A restart sets the counters back: working again at once.
    assert watch.note(tts(1, 0)) is False


@pytest.mark.parametrize(
    "readings",
    [
        [tts(5, 0)] * 5,  # idle
        [tts(5, 1), tts(900, 1), tts(1800, 1)],  # speaking
        [tts(5, 1), None, tts(5, 1)],  # asleep or unreachable in between
        [{}] * 5,  # no such metrics: Whisper, Vosk, Pocket
    ],
)
def test_tts_that_is_not_stuck(readings: list):
    clock = Clock()
    assert run(tts_watch(clock), clock, readings) is False


def test_a_slow_step_is_not_stuck_yet():
    clock = Clock()
    assert run(tts_watch(clock), clock, [tts(5, 1)] * 5, gap=10) is False


def test_stt_is_stuck_when_a_new_connection_causes_no_step():
    clock = Clock()
    watch = stt_watch(clock)
    assert run(watch, clock, [stt(1820753, 1, 2990), stt(1820753, 2, 2995)]) is False
    assert run(watch, clock, [stt(1820753, 2, 2999)]) is True


def test_an_stt_already_full_when_first_read_is_stuck():
    """The app restarted after the engine jammed: no connection gets in, so
    neither counter ever moves again."""
    clock = Clock()
    watch = stt_watch(clock)
    assert run(watch, clock, [stt(1820753, 2, 2999)] * 3) is False
    assert run(watch, clock, [stt(1820753, 2, 2999)]) is True


def test_an_engine_that_freezes_on_its_first_call_is_stuck():
    """A counter never used is not listed at all."""
    clock = Clock()
    watch = tts_watch(clock)
    assert run(watch, clock, [{"py_open_channels": 1}] * 2) is True
    watch = stt_watch(clock)
    first_call = {"asr_open_channels": 1.0, "asr_connect": 1.0}
    assert run(watch, clock, [first_call] * 4) is True


def test_a_muted_call_is_not_a_stuck_stt():
    """The server drops a silent connection within 130 s; the next one steps."""
    clock = Clock()
    muted = [stt(500, 1, 7)] * 14
    dropped = [stt(500, 0, 7)] * 2
    back = [stt(512, 1, 8)] * 14
    watch = stt_watch(clock)
    for reading in (muted + dropped + back) * 2:
        assert watch.note(reading) is False
        clock.now += 10


# ── The voice health verdict ─────────────────────────────────────────────


Engines = tuple[Clock, dict[str, Any]]


@pytest.fixture
def engines(monkeypatch: pytest.MonkeyPatch) -> Engines:
    clock = Clock()
    metrics: dict[str, Any] = {"read": 0, "value": None}

    def read(_url: str):
        metrics["read"] += 1
        return metrics["value"]

    monkeypatch.setattr(ew, "tts_watch", tts_watch(clock))
    monkeypatch.setattr(ew, "stt_watch", stt_watch(clock))
    monkeypatch.setattr(ew, "read_metrics", read)
    monkeypatch.setattr(ws, "_check_server_status", lambda *_a, **_k: True)
    return clock, metrics


def test_a_stuck_tts_is_down_with_a_plain_reason(engines: Engines):
    clock, metrics = engines
    metrics["value"] = tts(1744459, 4)
    assert asyncio.run(ws.check_moshi_tts_health()) == (True, None)
    clock.now = 61
    up, fault = asyncio.run(ws.check_moshi_tts_health())
    assert (up, fault) == (False, ew.TTS_STUCK)
    health = ws.HealthStatus(tts_up=up, stt_up=True, llm_up=True, tts_fault=fault)
    check = next(c for c in health.checks if c["name"] == "tts")
    assert (check["status"], check["reason"]) == ("down", ew.TTS_STUCK)


def test_a_sleeping_tts_is_never_asked(
    engines: Engines, monkeypatch: pytest.MonkeyPatch
):
    _, metrics = engines
    monkeypatch.setattr(idle_sleep.get_tts_power(), "state", "asleep")
    asyncio.run(ws.check_moshi_tts_health())
    assert metrics["read"] == 0


@pytest.mark.parametrize("fallback", [False, True])
def test_a_stuck_stt_is_down_unless_the_fallback_hears(
    engines: Engines, monkeypatch: pytest.MonkeyPatch, fallback: bool
):
    clock, metrics = engines
    monkeypatch.setattr(ws, "STT_SERVER", "ws://stt")
    monkeypatch.setattr(ws, "STT_PROVIDER", "moshi")
    monkeypatch.setattr(ws, "STT_FALLBACK_SERVER", "ws://cpu" if fallback else "")
    for connects in (1, 2, 3):
        metrics["value"] = stt(9, 2, connects)
        result = asyncio.run(ws.check_stt_health())
        clock.now += 61
    assert result == (fallback, ew.STT_STUCK)


def test_a_stuck_moshi_is_not_offered_for_speech(monkeypatch: pytest.MonkeyPatch):
    watch = ew.EngineWatch(ew.tts_sample)
    watch.stuck = True
    monkeypatch.setattr(moshi_provider, "tts_watch", watch)
    provider = moshi_provider.MoshiTTSProvider(tts_instance="ws://nowhere")
    assert asyncio.run(provider.probe_availability()) is False
    assert provider.describe_status().detail == ew.TTS_STUCK


# ── The container healthcheck ────────────────────────────────────────────

ROOT = Path(__file__).parents[1]


@pytest.mark.parametrize(
    "file", ["deploy/compose/docker-compose.moshi-gpu.yml"]
)
@pytest.mark.parametrize(
    "says,healthy",
    [
        ("GPU 0: NVIDIA GeForce RTX (UUID: GPU-1)", True),
        ("Unable to determine the device handle for gpu 0000:01: Unknown Error", False),
        ("No devices were found", False),
        ("Failed to initialize NVML: Driver/library version mismatch", True),
        (None, True),  # no nvidia-smi at all
    ],
)
def test_container_check_fails_only_on_a_lost_card(
    tmp_path: Path, file: str, says: str | None, healthy: bool
):
    import subprocess

    services = yaml.safe_load((ROOT / file).read_text())["services"]
    commands = {services[s]["healthcheck"]["test"][1] for s in ("tts", "stt")}
    (command,) = commands
    scripts = {"curl": "exit 0"}
    if says is not None:
        scripts["nvidia-smi"] = f"echo '{says}'; exit 255"
    for name, body in scripts.items():
        (tmp_path / name).write_text(f"#!/bin/sh\n{body}\n")
        (tmp_path / name).chmod(0o755)
    done = subprocess.run(
        ["sh", "-c", command], env={"PATH": f"{tmp_path}:/usr/bin:/bin"}
    )
    assert (done.returncode == 0) is healthy
