"""download_mixamo_anims.download_file is atomic (TASK-2265)."""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location(
    "download_mixamo_anims", REPO / "scripts" / "download_mixamo_anims.py"
)
assert spec is not None and spec.loader is not None
mod = importlib.util.module_from_spec(spec)
sys.modules["download_mixamo_anims"] = mod
spec.loader.exec_module(mod)


class _Resp:
    def __init__(self, body: bytes | None) -> None:
        self.body = body

    def __enter__(self) -> _Resp:
        return self

    def __exit__(self, *_a: object) -> None:
        return None

    def read(self) -> bytes:
        if self.body is None:
            raise ConnectionResetError("reset mid-body")
        return self.body


def test_failed_read_leaves_no_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(mod.urllib.request, "urlopen", lambda *_a, **_k: _Resp(None))
    dest = tmp_path / "Idle.fbx"
    assert mod.download_file("https://x/y", str(dest)) is False
    assert list(tmp_path.iterdir()) == []


def test_successful_read_writes_dest(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(mod.urllib.request, "urlopen", lambda *_a, **_k: _Resp(b"fbx"))
    dest = tmp_path / "Idle.fbx"
    assert mod.download_file("https://x/y", str(dest)) is True
    assert dest.read_bytes() == b"fbx"
    assert list(tmp_path.iterdir()) == [dest]
