"""Whisper model: fetched on first start at a pinned revision, SHA-256-checked."""

import hashlib
import io
from collections.abc import Callable
from pathlib import Path
from types import ModuleType

import pytest

from whisper_stt_service import download_model as whisper_fetch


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


_WHISPER = {"config.json": b"{}", "model.bin": b"weights"}


def _pin_whisper(
    monkeypatch: pytest.MonkeyPatch, served: dict[str, bytes]
) -> list[str]:
    monkeypatch.setattr(
        whisper_fetch,
        "FILES",
        {
            rel: (hashlib.sha256(data).hexdigest(), len(data))
            for rel, data in _WHISPER.items()
        },
    )
    return _serve(monkeypatch, whisper_fetch, lambda u: served[u.rsplit("/", 1)[1]])


def test_whisper_first_start_fetches_pinned_revision(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    requested = _pin_whisper(monkeypatch, _WHISPER)
    dest = tmp_path / "whisper" / "m"
    assert whisper_fetch.ensure_model(dest) == dest
    assert (dest / "model.bin").read_bytes() == b"weights"
    assert all(f"/resolve/{whisper_fetch.MODEL_REVISION}/" in u for u in requested)
    whisper_fetch.ensure_model(dest)
    assert len(requested) == 2


def test_whisper_wrong_hash_fails_closed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    _pin_whisper(monkeypatch, {**_WHISPER, "model.bin": b"weightz"})
    dest = tmp_path / "whisper" / "m"
    with pytest.raises(whisper_fetch.ModelFetchError, match="pinned SHA-256"):
        whisper_fetch.ensure_model(dest)
    assert list(dest.parent.iterdir()) == []


def test_whisper_altered_cache_is_reported(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    _pin_whisper(monkeypatch, _WHISPER)
    dest = whisper_fetch.ensure_model(tmp_path / "m")
    (dest / "model.bin").write_bytes(b"short")
    with pytest.raises(whisper_fetch.ModelFetchError, match="altered"):
        whisper_fetch.ensure_model(dest)


def test_whisper_interrupted_staging_is_cleared(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    _pin_whisper(monkeypatch, _WHISPER)
    (tmp_path / ".whisper-killed" / "model").mkdir(parents=True)
    whisper_fetch.ensure_model(tmp_path / "m")
    assert [p.name for p in tmp_path.iterdir()] == ["m"]


def test_whisper_network_failure_is_a_clear_fetch_error(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    _pin_whisper(monkeypatch, _WHISPER)

    def offline(url: str, timeout: float | None = None):
        raise TimeoutError("timed out")

    monkeypatch.setattr(whisper_fetch.urllib.request, "urlopen", offline)
    with pytest.raises(whisper_fetch.ModelFetchError, match="Could not download"):
        whisper_fetch.ensure_model(tmp_path / "m")
    assert list(tmp_path.iterdir()) == []


def test_pinned_whisper_manifest():
    assert whisper_fetch.FILES["model.bin"] == (
        "e76620f83d5f5b69efd3d87e3dc180c1bd21df9fbebacfd4335e5e1efcc018da",
        1617884929,
    )
    assert set(whisper_fetch.FILES) == {
        "config.json",
        "model.bin",
        "preprocessor_config.json",
        "tokenizer.json",
        "vocabulary.json",
    }
