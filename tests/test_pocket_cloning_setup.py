# pyright: reportPrivateUsage=false
"""Owner token, mode switch and default-voice provisioning (TASK-2664); offline."""

import hashlib
import stat
import sys
import time
import types
from pathlib import Path
from typing import Any, Callable

import pytest
from fastapi.testclient import TestClient
from test_pocket_service import FakeModel, wav_bytes

from pocket_tts_service import cloning_token
from pocket_tts_service import runtime as runtime_module
from pocket_tts_service.app import create_app, resolve_mode
from pocket_tts_service.runtime import PocketRuntime

TOKEN = "hf_" + "x" * 34


class PresetModel(FakeModel):
    has_voice_cloning = False


def fake_runtime(
    tmp_path: Path, mode: str, token_file: Path | None = None
) -> PocketRuntime:
    model = FakeModel() if mode == "cloning" else PresetModel()
    rt = PocketRuntime(
        tmp_path / "cache",
        tmp_path / f"voices-{mode}",
        mode=mode,
        model=model,
        export=lambda state, path: path.write_bytes(b"fake safe tensors"),
        token_file=token_file,
    )
    if mode == "preset":
        rt._load_preset = lambda: rt.states.update(alba=object())  # type: ignore[method-assign]
    return rt


def wait_until(predicate: Callable[[], bool], timeout: float = 5.0) -> None:
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if predicate():
            return
        time.sleep(0.02)
    raise AssertionError("condition not reached")


@pytest.fixture
def token_file(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    path = tmp_path / "state" / "hf-token"
    monkeypatch.setenv("POCKET_HF_TOKEN_FILE", str(path))
    monkeypatch.setattr(cloning_token, "checkpoint_size", lambda _f: 1000)
    return path


class Worker:
    """One simulated Pocket process: a fresh app per (re)start, auto mode."""

    def __init__(self, tmp_path: Path, token_file: Path, fail_cloning: bool = False):
        self.tmp_path, self.token_file, self.fail_cloning = (
            tmp_path,
            token_file,
            fail_cloning,
        )
        self.restarts = 0

    def factory(self, mode: str) -> PocketRuntime:
        rt = fake_runtime(self.tmp_path, mode, self.token_file)
        if mode == "cloning":
            if self.fail_cloning:

                def boom() -> None:
                    raise ConnectionError("https://huggingface.co/secret-path")

                rt.start = boom  # type: ignore[method-assign]
            else:
                rt._load_voices = lambda: rt.states.update(alba=object())  # type: ignore[method-assign]
        return rt

    def client(self) -> TestClient:
        def restart() -> None:
            self.restarts += 1

        mode = resolve_mode("auto", self.token_file)
        return TestClient(
            create_app(self.factory(mode), factory=self.factory, restart=restart)
        )


@pytest.fixture
def auto(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("POCKET_MODEL_MODE", "auto")


def make_client(tmp_path: Path, token_file: Path) -> TestClient:
    return Worker(tmp_path, token_file).client()


def test_rejected_token_is_not_stored_and_reason_is_distinct(
    tmp_path: Path, token_file: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    token_file.parent.mkdir()
    token_file.write_text("hf_previous")
    for reason in (cloning_token.INVALID, cloning_token.TERMS, cloning_token.NETWORK):
        monkeypatch.setattr(cloning_token, "check", lambda _t, r=reason: r)
        with make_client(tmp_path, token_file) as client:
            body = client.post("/v1/token", json={"token": TOKEN}).json()
        assert body == {"ok": False, "reason": reason}
        assert token_file.read_text() == "hf_previous"  # old token kept


def test_malformed_token_input_is_never_echoed(
    tmp_path: Path, token_file: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(cloning_token, "check", cloning_token.check)
    secret = "hf_" + "s" * 600  # over the length limit
    with make_client(tmp_path, token_file) as client:
        for payload in ({"token": secret}, {"token": 12345}, {"other": secret}):
            response = client.post("/v1/token", json=payload)
            assert response.status_code == 200
            assert response.json() == {"ok": False, "reason": "invalid_token"}
            assert secret not in response.text and "12345" not in response.text
        response = client.post("/v1/token", content=secret.encode())
        assert secret not in response.text
    assert not token_file.exists()


def test_accepted_token_is_private_and_restarts_into_cloning(
    tmp_path: Path, token_file: Path, monkeypatch: pytest.MonkeyPatch, auto: None
) -> None:
    monkeypatch.setattr(cloning_token, "check", lambda _t: None)
    worker = Worker(tmp_path, token_file)
    with worker.client() as client:
        assert client.get("/health").json()["preset_available"]
        body = client.post("/v1/token", json={"token": TOKEN}).json()
        assert body == {"ok": True}
        assert worker.restarts == 1
        assert client.get("/v1/cloning").json()["restarting"] is True
    assert token_file.read_text() == TOKEN
    assert stat.S_IMODE(token_file.stat().st_mode) == 0o600

    with worker.client() as client:  # the restarted process
        status = client.get("/v1/cloning").json()
        assert status["mode"] == "cloning" and status["cloning_available"]
        assert status["alba_ready"] and status["token_present"]
        assert status["error"] is None and TOKEN not in str(status)
        assert client.get("/health").json()["cloning_available"]
        status = client.delete("/v1/token").json()
        assert not status["token_present"] and worker.restarts == 2
    assert not token_file.exists()
    with worker.client() as client:
        assert client.get("/v1/cloning").json()["mode"] == "preset"


def test_newest_token_intent_wins_across_a_pending_restart(
    tmp_path: Path, token_file: Path, monkeypatch: pytest.MonkeyPatch, auto: None
) -> None:
    monkeypatch.setattr(cloning_token, "check", lambda _t: None)
    worker = Worker(tmp_path, token_file)
    with worker.client() as client:  # preset: save, then remove before restart
        client.post("/v1/token", json={"token": TOKEN})
        client.delete("/v1/token")
    with worker.client() as client:
        assert client.get("/v1/cloning").json()["mode"] == "preset"

    with worker.client() as client:  # remove, then save again before restart
        client.post("/v1/token", json={"token": TOKEN})
    with worker.client() as client:
        client.delete("/v1/token")
        client.post("/v1/token", json={"token": TOKEN})
    with worker.client() as client:
        assert client.get("/v1/cloning").json()["mode"] == "cloning"


def test_failed_cloning_load_falls_back_to_speaking_preset(
    tmp_path: Path, token_file: Path, auto: None
) -> None:
    token_file.parent.mkdir()
    token_file.write_text(TOKEN)
    with Worker(tmp_path, token_file, fail_cloning=True).client() as client:
        status = client.get("/v1/cloning").json()
        assert status["mode"] == "preset" and status["error"] == "ConnectionError"
        assert status["token_present"] and not status["cloning_available"]
        assert "secret-path" not in str(status)
        assert client.get("/health").json()["ready"]


def test_torch_threading_is_configured_once_per_process(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[str] = []
    torch = types.SimpleNamespace(
        set_num_threads=lambda n: calls.append("threads"),
        set_num_interop_threads=lambda n: calls.append("interop"),
        backends=types.SimpleNamespace(
            mkldnn=types.SimpleNamespace(
                set_flags=lambda on: calls.append(f"onednn {on}")
            )
        ),
    )
    monkeypatch.setattr(runtime_module, "_torch_configured", False)
    runtime_module._configure_torch(torch)
    runtime_module._configure_torch(torch)
    assert calls == ["onednn False", "threads", "interop"]


def test_auto_mode_follows_the_token_file(tmp_path: Path) -> None:
    path = tmp_path / "hf-token"
    assert resolve_mode("auto", path) == "preset"
    path.write_text(TOKEN)
    assert resolve_mode("auto", path) == "cloning"
    assert resolve_mode("preset", path) == "preset"
    assert resolve_mode("auto", None) == "preset"


def test_token_check_maps_hub_failures(monkeypatch: pytest.MonkeyPatch) -> None:
    class HTTPError(Exception):
        def __init__(self, status: int):
            self.response = types.SimpleNamespace(status_code=status)

    class Gated(HTTPError):
        pass

    plan: dict[str, Any] = {}

    class Api:
        def whoami(self, token: str) -> None:
            if plan.get("whoami"):
                raise plan["whoami"]

        def auth_check(self, repo: str, token: str) -> None:
            if plan.get("auth"):
                raise plan["auth"]

        def model_info(self, *a: object, **k: object) -> None:
            return None

    hub: Any = types.ModuleType("huggingface_hub")
    hub.HfApi = Api
    errors: Any = types.ModuleType("huggingface_hub.errors")
    errors.GatedRepoError, errors.HfHubHTTPError = Gated, HTTPError
    monkeypatch.setitem(sys.modules, "huggingface_hub", hub)
    monkeypatch.setitem(sys.modules, "huggingface_hub.errors", errors)

    assert cloning_token.check("") == cloning_token.INVALID
    assert cloning_token.check("has space") == cloning_token.INVALID
    assert cloning_token.check(TOKEN) is None
    plan["whoami"] = HTTPError(401)
    assert cloning_token.check(TOKEN) == cloning_token.INVALID
    plan["whoami"] = OSError("offline")
    assert cloning_token.check(TOKEN) == cloning_token.NETWORK
    plan["whoami"], plan["auth"] = None, Gated(403)
    assert cloning_token.check(TOKEN) == cloning_token.TERMS
    plan["auth"] = HTTPError(503)
    assert cloning_token.check(TOKEN) == cloning_token.NETWORK


def test_alba_is_registered_from_its_pinned_reference(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    reference = wav_bytes()
    source = tmp_path / "casual.wav"
    source.write_bytes(reference)
    hub: Any = types.ModuleType("huggingface_hub")
    hub.hf_hub_download = lambda **kw: str(source)
    monkeypatch.setitem(sys.modules, "huggingface_hub", hub)
    monkeypatch.setattr(
        runtime_module, "ALBA_REFERENCE_SHA256", hashlib.sha256(reference).hexdigest()
    )
    rt = fake_runtime(tmp_path, "cloning")
    rt.start()
    rt._ensure_alba()
    assert "alba" in rt.states
    rt._ensure_alba()  # idempotent

    # An existing but unloadable Alba is set aside (kept) and registered afresh.
    (rt.voices_dir / "alba.wav").write_bytes(b"corrupted")
    again = fake_runtime(tmp_path, "cloning")
    again.start()
    assert "alba" not in again.states
    again._ensure_alba()
    assert "alba" in again.states
    assert list(again.voices_dir.glob("alba.invalid-*.json"))

    source.write_bytes(reference + b"tampered")
    other = fake_runtime(tmp_path / "other", "cloning")
    other.start()
    with pytest.raises(runtime_module.PocketUnavailable):
        other._ensure_alba()
    assert "alba" not in other.states


def test_hub_environment_is_set_when_the_process_app_is_built(
    tmp_path: Path, token_file: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Before the token check, size lookup or model load can import the hub."""
    # setenv first so monkeypatch restores every variable the app writes.
    for name in (
        "HF_TOKEN_PATH",
        "HF_HOME",
        "HF_HUB_CACHE",
        "CUDA_VISIBLE_DEVICES",
        "OMP_NUM_THREADS",
        "MKL_NUM_THREADS",
    ):
        monkeypatch.setenv(name, "unset")
    monkeypatch.setenv("POCKET_CACHE_DIR", str(tmp_path / "cache"))
    monkeypatch.setenv("POCKET_MODEL_MODE", "auto")
    import os

    create_app(restart=lambda: None)  # not started: no model load
    assert os.environ["HF_TOKEN_PATH"] == str(token_file.resolve())
    assert os.environ["HF_HUB_CACHE"] == str((tmp_path / "cache" / "hub").resolve())
