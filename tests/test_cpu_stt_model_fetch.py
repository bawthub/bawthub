"""Vosk model: fetched on first start, checksum-verified, never overwritten."""

import hashlib
import io
import zipfile
from collections.abc import Callable
from pathlib import Path
from types import ModuleType
from urllib.error import URLError

import pytest

from cpu_stt_service import download_model as vosk_fetch


def _vosk_archive() -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr(f"{vosk_fetch.MODEL_NAME}/conf/model.conf", "x")
    return buf.getvalue()


def _serve(
    monkeypatch: pytest.MonkeyPatch,
    module: ModuleType,
    body_for: Callable[[str], bytes],
) -> list[str]:
    requested: list[str] = []

    def urlopen(url: str, timeout: float | None = None):
        requested.append(url)
        return io.BytesIO(body_for(url))

    monkeypatch.setattr(module.urllib.request, "urlopen", urlopen)
    return requested


def test_vosk_first_start_fetches_verifies_and_reuses(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    archive = _vosk_archive()
    monkeypatch.setattr(vosk_fetch, "MODEL_SHA256", hashlib.sha256(archive).hexdigest())
    requested = _serve(monkeypatch, vosk_fetch, lambda _u: archive)
    dest = tmp_path / "vosk" / vosk_fetch.MODEL_NAME
    assert vosk_fetch.ensure_model(dest) == dest
    assert (dest / "conf" / "model.conf").read_text() == "x"
    assert vosk_fetch.ensure_model(dest) == dest
    assert len(requested) == 1
    assert [p.name for p in dest.parent.iterdir()] == [vosk_fetch.MODEL_NAME]


def test_vosk_wrong_hash_fails_closed(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    _serve(monkeypatch, vosk_fetch, lambda _u: _vosk_archive())
    dest = tmp_path / "vosk" / vosk_fetch.MODEL_NAME
    with pytest.raises(vosk_fetch.ModelFetchError, match="pinned SHA-256"):
        vosk_fetch.ensure_model(dest)
    assert list(dest.parent.iterdir()) == []


def test_vosk_unverified_directory_is_not_overwritten(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    requested = _serve(monkeypatch, vosk_fetch, lambda _u: b"")
    dest = tmp_path / "model"
    dest.mkdir()
    (dest / "keep").write_text("mine")
    with pytest.raises(vosk_fetch.ModelFetchError, match="remove it"):
        vosk_fetch.ensure_model(dest)
    assert (dest / "keep").read_text() == "mine" and requested == []


def test_vosk_interrupted_staging_is_cleared(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    archive = _vosk_archive()
    monkeypatch.setattr(vosk_fetch, "MODEL_SHA256", hashlib.sha256(archive).hexdigest())
    _serve(monkeypatch, vosk_fetch, lambda _u: archive)
    parent = tmp_path / "vosk"
    (parent / ".vosk-killed").mkdir(parents=True)
    (parent / ".vosk-killed" / "model.zip").write_bytes(b"partial")
    vosk_fetch.ensure_model(parent / vosk_fetch.MODEL_NAME)
    assert [p.name for p in parent.iterdir()] == [vosk_fetch.MODEL_NAME]


def test_vosk_network_failure_is_a_clear_fetch_error(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    def offline(url: str, timeout: float | None = None):
        raise URLError("no route to host")

    monkeypatch.setattr(vosk_fetch.urllib.request, "urlopen", offline)
    dest = tmp_path / "vosk" / vosk_fetch.MODEL_NAME
    with pytest.raises(vosk_fetch.ModelFetchError, match="Could not download"):
        vosk_fetch.ensure_model(dest)
    assert list(dest.parent.iterdir()) == []
