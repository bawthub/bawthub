"""Offline service contract and cancellation regressions; no model download."""

import asyncio
import hashlib
import io
import json
import math
import struct
import threading
import time
from pathlib import Path
from typing import Any, Iterator, cast

import numpy as np
import pytest
import soundfile as sf
from fastapi.testclient import TestClient

from pocket_tts_service.app import AudioWorker, create_app, stream_audio
from pocket_tts_service.runtime import (
    MODEL_REVISION,
    MODEL_WEIGHTS,
    PACKAGE_VERSION,
    PRESET_REVISION,
    PRESET_WEIGHTS,
    PocketRuntime,
)


class FakeChunk:
    def __init__(self, data: list[float]):
        self.data = np.asarray(data, dtype=np.float32)

    def detach(self):
        return self

    def cpu(self):
        return self

    def numpy(self):
        return self.data


class FakeModel:
    has_voice_cloning = True
    device = "cpu"
    sample_rate = 24000

    def __init__(self):
        self.generated = 0
        self.stopped = threading.Event()
        self.reused = []

    def get_state_for_audio_prompt(self, path: Path) -> dict[str, str]:
        return {"state": "prepared"}

    def generate_audio_stream(
        self,
        state: dict[str, str],
        text: str,
        *,
        copy_state: bool,
        stop: threading.Event,
    ) -> Iterator[FakeChunk]:
        assert copy_state
        self.reused.append(state)
        for _i in range(100):
            if stop.is_set():
                self.stopped.set()
                return
            self.generated += 1
            yield FakeChunk([0.0, 0.25, -0.5, 0.75])
            time.sleep(0.002)


def wav_bytes():
    frames = np.sin(np.arange(24000 * 4) * (2 * math.pi * 220 / 24000)) * 0.15
    data = io.BytesIO()
    sf.write(data, frames.astype(np.float32), 24000, format="WAV", subtype="PCM_16")
    return data.getvalue()


def make_runtime(tmp_path: Path) -> tuple[PocketRuntime, FakeModel]:
    model = FakeModel()
    runtime = PocketRuntime(
        tmp_path / "cache",
        tmp_path / "voices",
        model=model,
        export=lambda state, path: path.write_bytes(b"fake safe tensors"),
    )
    runtime.start()
    return runtime, model


def register(client: TestClient, voice_id: str = "melina", audio: bytes | None = None):
    return client.post(
        "/v1/voices",
        data={
            "voice_id": voice_id,
            "source_label": "approved recording",
            "consent_attested": "true",
        },
        files={
            "reference": (
                "prompt.wav",
                audio if audio is not None else wav_bytes(),
                "audio/wav",
            )
        },
    )


def test_registration_and_streaming_contract(tmp_path: Path):
    runtime, model = make_runtime(tmp_path)
    original = wav_bytes()
    with TestClient(create_app(runtime)) as client:
        created = register(client, audio=original)
        assert created.status_code == 201, created.text
        row = created.json()
        assert row["available"] is True
        assert row["model_revision"] == MODEL_REVISION
        assert (runtime.voices_dir / "melina.wav").read_bytes() == original
        assert register(client, audio=original).status_code == 409
        listed = client.get("/v1/voices").json()["voices"]
        assert listed == [row]
        with client.stream(
            "POST", "/v1/synthesize", json={"voice_id": "melina", "text": "Hi friend."}
        ) as response:
            assert response.status_code == 200
            assert response.headers["x-audio-format"] == "pcm_f32le"
            assert response.headers["x-audio-sample-rate"] == "24000"
            assert (
                response.headers["x-pocket-voice-state-sha256"] == row["state_sha256"]
            )
            audio = b"".join(response.iter_bytes())
            assert len(audio) % 4 == 0
            assert struct.unpack("<4f", audio[:16]) == (0.0, 0.25, -0.5, 0.75)
        assert not runtime.slot.locked()
        # Healthy cloning needs the default voice too (TASK-2664).
        assert client.get("/health").json()["cloning_available"] is False
        assert register(client, "alba").status_code == 201
        assert client.get("/health").json()["cloning_available"] is True
        assert (
            client.post(
                "/v1/synthesize", json={"voice_id": "missing", "text": "x"}
            ).status_code
            == 404
        )
        assert (
            client.post(
                "/v1/synthesize", json={"voice_id": "melina", "text": " "}
            ).status_code
            == 422
        )
        assert len(model.reused) == 1 and model.reused[0] is runtime.states["melina"]


def test_delete_removes_every_stored_file_and_can_be_retried(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    runtime, _ = make_runtime(tmp_path)
    with TestClient(create_app(runtime)) as client:
        assert register(client).status_code == 201
        assert register(client, "other").status_code == 201

        real_unlink = Path.unlink

        for stuck in ("melina.safetensors", "melina.json"):

            def refuse(
                path: Path, missing_ok: bool = False, stuck: str = stuck
            ) -> None:
                if path.name == stuck:
                    raise PermissionError("read-only")
                real_unlink(path, missing_ok=missing_ok)

            with monkeypatch.context() as patch:
                patch.setattr(Path, "unlink", refuse)
                assert client.delete("/v1/voices/melina").status_code == 500
            assert "melina" in runtime.metadata
            assert (runtime.voices_dir / "melina.wav").exists()

        for _ in range(2):  # already gone is success
            response = client.delete("/v1/voices/melina")
            assert response.json() == {"voice_id": "melina", "deleted": True}
        assert sorted(p.name for p in runtime.voices_dir.iterdir()) == [
            "other.json",
            "other.safetensors",
            "other.wav",
        ]
        assert [v["voice_id"] for v in client.get("/v1/voices").json()["voices"]] == [
            "other"
        ]
        assert "melina" not in runtime.states
        assert client.delete("/v1/voices/alba").status_code == 422
        assert client.delete("/v1/voices/Bad.Id").status_code == 422
        assert register(client).status_code == 201  # the ID is free again


def test_voice_integrity_and_registration_validation(tmp_path: Path):
    runtime, _ = make_runtime(tmp_path)
    with TestClient(create_app(runtime)) as client:
        assert register(client, voice_id="../escape").status_code == 422
        assert register(client, audio=b"not-a-wav").status_code == 422
        assert register(client, audio=wav_bytes()[:100]).status_code == 422
        silent = io.BytesIO()
        sf.write(silent, np.zeros(24000 * 4), 24000, format="WAV", subtype="PCM_16")
        assert register(client, audio=silent.getvalue()).status_code == 422
        clipped = io.BytesIO()
        sf.write(clipped, np.ones(24000 * 4), 24000, format="WAV", subtype="PCM_16")
        assert register(client, audio=clipped.getvalue()).status_code == 422
        assert (
            client.post(
                "/v1/voices",
                data={
                    "voice_id": "bad",
                    "source_label": "unknown",
                    "consent_attested": "false",
                },
                files={"reference": ("x.wav", wav_bytes(), "audio/wav")},
            ).status_code
            == 422
        )
        assert register(client).status_code == 201
    manifest_path = runtime.voices_dir / "melina.json"
    assert json.loads(manifest_path.read_text())["source_sha256"]
    restored, _ = make_runtime(tmp_path)
    assert restored.list_voices()[0]["available"] is True
    assert "melina" in restored.states
    (runtime.voices_dir / "melina.safetensors").write_bytes(b"altered")
    another, _ = make_runtime(tmp_path)
    assert another.list_voices()[0]["available"] is False
    assert (
        another.list_voices()[0]["source_sha256"]
        == json.loads(manifest_path.read_text())["source_sha256"]
    )
    assert "melina" not in another.states
    with TestClient(create_app(another)) as client:
        assert (
            client.post(
                "/v1/synthesize", json={"voice_id": "melina", "text": "x"}
            ).status_code
            == 404
        )


def test_no_gated_cloning_no_health_or_synthesis(tmp_path: Path):
    model = FakeModel()
    model.has_voice_cloning = False
    runtime = PocketRuntime(tmp_path / "cache", tmp_path / "voices", model=model)
    with TestClient(create_app(runtime)) as client:
        health = client.get("/health").json()
        assert not health["model_ready"] and not health["cloning_available"]
        assert (
            client.post(
                "/v1/synthesize", json={"voice_id": "melina", "text": "test"}
            ).status_code
            == 503
        )
        assert register(client).status_code == 503


@pytest.fixture(autouse=True)
def fake_preset_pin(monkeypatch: pytest.MonkeyPatch) -> None:
    """Tests stand in b"published preset state" for the pinned embedding."""
    import hashlib

    from pocket_tts_service import runtime as pocket_runtime

    monkeypatch.setattr(
        pocket_runtime,
        "PRESET_STATE_SHA256",
        hashlib.sha256(b"published preset state").hexdigest(),
    )


def test_preset_state_that_does_not_match_its_pin_is_refused(tmp_path: Path):
    from pocket_tts_service.runtime import PocketUnavailable

    model = FakeModel()
    model.has_voice_cloning = False
    state = tmp_path / "alba.safetensors"
    state.write_bytes(b"tampered preset state")
    runtime = PocketRuntime(
        tmp_path / "cache", tmp_path / "voices", mode="preset", preset_state=state
    )
    runtime.model = model
    with pytest.raises(PocketUnavailable, match="pin"):
        runtime._load_preset()  # pyright: ignore[reportPrivateUsage]


def test_preset_worker_serves_bundled_bawthub_voices(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    # TASK-3569: the shipped states load in preset mode; an altered one is
    # listed unavailable without taking the worker down.
    from pocket_tts_service import runtime as pocket_runtime

    bundled = tmp_path / "presets"
    bundled.mkdir()
    (bundled / "bawthub-female.safetensors").write_bytes(b"female state")
    (bundled / "bawthub-male.safetensors").write_bytes(b"altered")
    monkeypatch.setattr(pocket_runtime, "BUNDLED_DIR", bundled)
    monkeypatch.setattr(
        pocket_runtime,
        "BUNDLED_PRESETS",
        {
            "bawthub-female": hashlib.sha256(b"female state").hexdigest(),
            "bawthub-male": hashlib.sha256(b"male state").hexdigest(),
        },
    )
    model = FakeModel()
    model.has_voice_cloning = False
    state = tmp_path / "alba.safetensors"
    state.write_bytes(b"published preset state")
    runtime = PocketRuntime(
        tmp_path / "cache",
        tmp_path / "voices",
        mode="preset",
        model=model,
        preset_state=state,
    )
    with TestClient(create_app(runtime)) as client:
        assert client.get("/health").json()["preset_available"]
        rows = {r["voice_id"]: r for r in client.get("/v1/voices").json()["voices"]}
        female = rows["bawthub-female"]
        assert female["available"] and female["source_kind"] == "bundled_preset_state"
        assert female["model_revision"] == PRESET_REVISION
        assert not rows["bawthub-male"]["available"]
        response = client.post(
            "/v1/synthesize", json={"voice_id": "bawthub-female", "text": "Hello."}
        )
        assert response.status_code == 200 and response.content


def test_shipped_bundled_states_match_their_pins():
    from pocket_tts_service import runtime as pocket_runtime

    for voice_id, pin in pocket_runtime.BUNDLED_PRESETS.items():
        data = (pocket_runtime.BUNDLED_DIR / f"{voice_id}.safetensors").read_bytes()
        assert hashlib.sha256(data).hexdigest() == pin


def test_published_preset_only_with_non_cloning_model(tmp_path: Path):
    model = FakeModel()
    model.has_voice_cloning = False
    state = tmp_path / "alba.safetensors"
    state.write_bytes(b"published preset state")
    runtime = PocketRuntime(
        tmp_path / "cache",
        tmp_path / "voices",
        mode="preset",
        model=model,
        preset_state=state,
    )
    with TestClient(create_app(runtime)) as client:
        health = client.get("/health").json()
        assert health["preset_available"] and health["model_ready"]
        assert not health["cloning_available"]
        assert health["model_revision"] == PRESET_REVISION
        row = client.get("/v1/voices").json()["voices"][0]
        assert row["source_kind"] == "published_preset_embedding"
        assert not row["consent_attested"]
        assert row["source_sha256"] == row["state_sha256"]
        assert register(client).status_code == 503
        response = client.post(
            "/v1/synthesize", json={"voice_id": "alba", "text": "Hello friend."}
        )
        assert response.status_code == 200
        assert response.headers["x-pocket-model-revision"] == PRESET_REVISION
        assert response.headers["x-pocket-voice-state-sha256"] == row["state_sha256"]
        assert response.content

    cloning_model = FakeModel()
    with TestClient(
        create_app(
            PocketRuntime(
                tmp_path / "cache",
                tmp_path / "voices",
                mode="preset",
                model=cloning_model,
                preset_state=state,
            )
        )
    ) as client:
        assert not client.get("/health").json()["model_ready"]
        assert (
            client.post(
                "/v1/synthesize", json={"voice_id": "alba", "text": "Nope"}
            ).status_code
            == 503
        )


def stub_pocket_package(monkeypatch: pytest.MonkeyPatch, tmp_path: Path, loaded: list):
    """Stand-in for pocket-tts 3.3.0's loader: an explicitly configured
    non-cloning checkpoint still reports has_voice_cloning=True, because the
    package only clears the flag on its own download fallback."""
    import importlib.metadata
    import sys
    import types

    configs = tmp_path / "configs"
    configs.mkdir()
    (configs / "english.yaml").write_text("{}")

    class TTSModel:
        @classmethod
        def load_model(cls, config: str | Path):
            loaded.append(json.loads(Path(config).read_text()))
            model = FakeModel()
            model.has_voice_cloning = True
            return model

    package: Any = types.ModuleType("pocket_tts")
    package.TTSModel = TTSModel
    package.export_model_state = lambda state, path: None
    utils: Any = types.ModuleType("pocket_tts.utils")
    config_module: Any = types.ModuleType("pocket_tts.utils.config")
    config_module.CONFIGS_DIR = configs
    torch: Any = types.ModuleType("torch")
    torch.set_num_threads = lambda n: None
    torch.set_num_interop_threads = lambda n: None
    torch.backends = types.SimpleNamespace(
        mkldnn=types.SimpleNamespace(set_flags=lambda on: None)
    )
    yaml: Any = types.ModuleType("yaml")
    yaml.safe_load = lambda text: {
        "weights_path": MODEL_WEIGHTS,
        "weights_path_without_voice_cloning": "hf://fallback",
        "mimi": {"sample_rate": 24000},
    }
    yaml.safe_dump = json.dumps
    for name, module in {
        "pocket_tts": package,
        "pocket_tts.utils": utils,
        "pocket_tts.utils.config": config_module,
        "torch": torch,
        "yaml": yaml,
    }.items():
        monkeypatch.setitem(sys.modules, name, module)
    real_version = importlib.metadata.version
    monkeypatch.setattr(
        importlib.metadata,
        "version",
        lambda dist: PACKAGE_VERSION if dist == "pocket-tts" else real_version(dist),
    )


def test_fresh_preset_worker_loads_the_published_model(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    loaded: list = []
    stub_pocket_package(monkeypatch, tmp_path, loaded)
    state = tmp_path / "alba.safetensors"
    state.write_bytes(b"published preset state")
    runtime = PocketRuntime(
        tmp_path / "cache", tmp_path / "voices", mode="preset", preset_state=state
    )
    with TestClient(create_app(runtime)) as client:
        # A fresh worker loads in the background so status stays reachable.
        for _ in range(250):
            if client.get("/v1/cloning").json()["loading"] is None:
                break
            time.sleep(0.02)
        health = client.get("/health").json()
        assert health["model_ready"] and health["preset_available"], health
        assert not health["cloning_available"]
    assert loaded[0]["weights_path"] == PRESET_WEIGHTS
    assert loaded[0]["weights_path_without_voice_cloning"] is None
    assert runtime.model is not None
    assert runtime.model.has_voice_cloning is False


def test_fresh_cloning_worker_keeps_the_loaded_capability(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    loaded: list = []
    stub_pocket_package(monkeypatch, tmp_path, loaded)
    ensured: list = []
    monkeypatch.setattr(PocketRuntime, "_ensure_alba", lambda self: ensured.append(1))
    runtime = PocketRuntime(tmp_path / "cache", tmp_path / "voices", mode="cloning")
    runtime.start()
    assert ensured == [1]  # a fresh cloning worker always provides the default voice
    assert loaded[0]["weights_path"] == MODEL_WEIGHTS
    assert loaded[0]["weights_path_without_voice_cloning"] is None
    assert runtime.model is not None
    assert runtime.model.has_voice_cloning is True


def test_busy_slot_rejected_without_queueing(tmp_path: Path):
    runtime, _ = make_runtime(tmp_path)
    with TestClient(create_app(runtime)) as client:
        assert register(client).status_code == 201
        runtime.slot.acquire()
        try:
            response = client.post(
                "/v1/synthesize", json={"voice_id": "melina", "text": "test"}
            )
            assert (
                response.status_code == 429 and response.headers["retry-after"] == "1"
            )
            assert register(client, voice_id="other").status_code == 429
        finally:
            runtime.slot.release()


def test_disconnect_stops_generator_and_releases_model_slot(tmp_path: Path):
    runtime, model = make_runtime(tmp_path)
    runtime.register("melina", wav_bytes(), "approved", True)

    class DisconnectAfterFirst:
        calls = 0

        async def is_disconnected(self):
            self.calls += 1
            return self.calls > 1

    async def run():
        runtime.slot.acquire()
        worker = AudioWorker(runtime, "melina", "A long answer, cut short.")
        worker.start()
        stream = stream_audio(worker, DisconnectAfterFirst())
        first = await anext(stream)
        assert first == struct.pack("<4f", 0, 0.25, -0.5, 0.75)
        try:
            await anext(stream)
        except StopAsyncIteration:
            pass
        else:
            raise AssertionError("disconnected stream yielded stale audio")
        assert worker.stop.is_set()
        await asyncio.to_thread(worker.thread.join, 3)
        assert worker.done.is_set() and model.stopped.is_set()
        assert not runtime.slot.locked()
        assert worker.chunks.qsize() <= 2

    asyncio.run(run())


def preview(client: TestClient, audio: bytes | None = None, text: str = "Hello there."):
    return client.post(
        "/v1/preview",
        data={"text": text},
        files={
            "reference": (
                "prompt.wav",
                audio if audio is not None else wav_bytes(),
                "audio/wav",
            )
        },
    )


def test_preview_speaks_an_unregistered_reference_and_persists_nothing(tmp_path: Path):
    """TASK-1797: hear a clone before adding it; nothing is stored."""
    runtime, model = make_runtime(tmp_path)
    voices_before = (
        sorted(runtime.voices_dir.iterdir()) if runtime.voices_dir.exists() else []
    )
    with TestClient(create_app(runtime)) as client:
        response = preview(client)
        assert response.status_code == 200, response.text
        assert response.headers["x-audio-format"] == "pcm_f32le"
        assert "x-pocket-voice-state-sha256" not in response.headers
        assert struct.unpack("<4f", response.content[:16]) == (0.0, 0.25, -0.5, 0.75)
        assert not runtime.slot.locked()
        assert runtime.states == {} and runtime.metadata == {}
        after = (
            sorted(runtime.voices_dir.iterdir()) if runtime.voices_dir.exists() else []
        )
        assert after == voices_before
        assert model.reused == [{"state": "prepared"}]
        assert client.get("/v1/voices").json()["voices"] == []


def test_preview_rejects_bad_input_and_busy_slot(tmp_path: Path):
    runtime, _ = make_runtime(tmp_path)
    with TestClient(create_app(runtime)) as client:
        assert preview(client, audio=b"not-a-wav").status_code == 422
        assert preview(client, text=" ").status_code == 422
        assert not runtime.slot.locked()
        runtime.slot.acquire()
        try:
            busy = preview(client)
            assert busy.status_code == 429 and busy.headers["retry-after"] == "1"
        finally:
            runtime.slot.release()


def test_preview_unavailable_without_cloning(tmp_path: Path):
    runtime, model = make_runtime(tmp_path)
    runtime.mode = "preset"
    with TestClient(create_app(runtime)) as client:
        assert preview(client).status_code == 503
        assert model.reused == []


def test_stream_drains_final_chunk_queued_after_timed_out_get():
    """Race: get(timeout) raises Empty, then the worker enqueues its last chunk
    and sets done; the stream must still yield that chunk."""
    import queue
    from types import SimpleNamespace

    class RacyQueue:
        def __init__(self):
            self.pending = [b"tail"]

        def get(self, block: bool, timeout: float):
            raise queue.Empty

        def get_nowait(self):
            if self.pending:
                return self.pending.pop()
            raise queue.Empty

    done = threading.Event()
    done.set()
    worker = cast(
        AudioWorker,
        SimpleNamespace(
            chunks=RacyQueue(), done=done, error=None, stop=threading.Event()
        ),
    )

    class Connected:
        async def is_disconnected(self):
            return False

    async def run():
        return [chunk async for chunk in stream_audio(worker, Connected())]

    assert asyncio.run(run()) == [b"tail"]
    assert worker.stop.is_set()
