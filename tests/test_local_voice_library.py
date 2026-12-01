"""TASK-2133: the local voice library is browsable by folder and confined to its root."""

from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import ValidationError

from bawthub.tts import local_library
from bawthub.tts.settings.models import PocketSettings


@pytest.fixture
def library(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    root = tmp_path / "library"
    race = root / "Collection - Spoken" / "Night Elf"
    race.mkdir(parents=True)
    (race / "elf-female.wav").write_bytes(b"RIFFelf")
    (race / "notes.txt").write_text("not audio")
    (root / "Collection - Spoken" / "Dwarf").mkdir()
    (root / "Collection - Spoken" / ".hidden").mkdir()
    (root / "top.WAV").write_bytes(b"RIFFtop")
    (root / "empty.wav").write_bytes(b"")
    secret = tmp_path / "secret.wav"
    secret.write_bytes(b"RIFFsecret")
    (root / "escape.wav").symlink_to(secret)
    (root / "escape-dir").symlink_to(tmp_path)
    monkeypatch.setattr(local_library, "library_root", lambda: root)
    return root


@pytest.fixture
def client(library: Path) -> TestClient:
    app = FastAPI()
    app.include_router(local_library.router)
    return TestClient(app)


def test_root_lists_folders_and_wavs_but_not_links_out(client: TestClient):
    body = client.get("/v1/tts/library/local").json()
    assert body["available"] is True and body["path"] == ""
    assert [f["path"] for f in body["folders"]] == ["Collection - Spoken"]
    assert [f["name"] for f in body["files"]] == ["empty.wav", "top.WAV"]


def test_nested_folder_lists_by_relative_path(client: TestClient):
    body = client.get(
        "/v1/tts/library/local", params={"path": "Collection - Spoken"}
    ).json()
    assert [f["name"] for f in body["folders"]] == ["Dwarf", "Night Elf"]
    inner = client.get(
        "/v1/tts/library/local", params={"path": "Collection - Spoken/Night Elf"}
    ).json()
    assert inner["files"] == [
        {
            "name": "elf-female.wav",
            "path": "Collection - Spoken/Night Elf/elf-female.wav",
            "size": 7,
        }
    ]
    assert inner["folders"] == []


def test_file_is_served_as_wav(client: TestClient):
    res = client.get(
        "/v1/tts/library/local/file",
        params={"path": "Collection - Spoken/Night Elf/elf-female.wav"},
    )
    assert res.status_code == 200
    assert res.headers["content-type"] == "audio/wav"
    assert res.content == b"RIFFelf"


@pytest.mark.parametrize(
    "path",
    [
        "../secret.wav",
        "Collection - Spoken/../../secret.wav",
        "/etc/passwd",
        "escape.wav",
        "escape-dir/secret.wav",
        "a\\..\\secret.wav",
        "x\x00.wav",
    ],
)
def test_paths_outside_the_root_are_rejected(client: TestClient, path: str):
    assert (
        client.get("/v1/tts/library/local/file", params={"path": path}).status_code
        == 400
    )


@pytest.mark.parametrize("path", ["..", "escape-dir", "/tmp"])
def test_listing_outside_the_root_is_rejected(client: TestClient, path: str):
    assert client.get("/v1/tts/library/local", params={"path": path}).status_code == 400


def test_non_wav_missing_and_empty_files(client: TestClient):
    get = lambda p: client.get("/v1/tts/library/local/file", params={"path": p})  # noqa: E731
    assert get("Collection - Spoken/Night Elf/notes.txt").status_code == 404
    assert get("missing.wav").status_code == 404
    assert get("empty.wav").status_code == 413
    assert (
        client.get("/v1/tts/library/local", params={"path": "nope"}).status_code == 404
    )


def test_missing_root_reads_as_unavailable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr(local_library, "library_root", lambda: tmp_path / "absent")
    app = FastAPI()
    app.include_router(local_library.router)
    client = TestClient(app)
    assert client.get("/v1/tts/library/local").json() == {
        "available": False,
        "path": "",
        "folders": [],
        "files": [],
    }
    assert (
        client.get("/v1/tts/library/local/file", params={"path": "a.wav"}).status_code
        == 404
    )


def test_library_root_setting_must_be_absolute(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("BAWTHUB_VOICE_LIBRARY_ROOTS", raising=False)
    assert PocketSettings().library_root == "/voice-library"
    assert (
        PocketSettings(library_root="/voice-library/en/").library_root
        == "/voice-library/en"
    )
    with pytest.raises(ValidationError):
        PocketSettings(library_root="voices")
    # TASK-2373: only deployment-listed roots, so a write cannot expose "/".
    for bad in ["/", "/srv/voices", "/voice-library-x", "/voice-library/../etc"]:
        with pytest.raises(ValidationError):
            PocketSettings(library_root=bad)
    monkeypatch.setenv("BAWTHUB_VOICE_LIBRARY_ROOTS", "/srv/voices, /voice-library")
    assert PocketSettings(library_root="/srv/voices").library_root == "/srv/voices"


def test_library_root_link_out_of_allowed_root_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    """TASK-2373: a lexically allowed root that links elsewhere is not trusted,
    whether it links out when saved or is swapped for a link later."""
    allowed = tmp_path / "voice-library"
    allowed.mkdir()
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "secret.wav").write_bytes(b"RIFF")
    (allowed / "escape").symlink_to(outside, target_is_directory=True)
    monkeypatch.setenv("BAWTHUB_VOICE_LIBRARY_ROOTS", str(allowed))
    with pytest.raises(ValidationError):
        PocketSettings(library_root=str(allowed / "escape"))

    later = allowed / "later"
    later.mkdir()
    settings = PocketSettings(library_root=str(later))
    store = SimpleNamespace(get=lambda _model: settings)
    monkeypatch.setattr(local_library, "get_store", lambda: store)
    assert local_library.library_root() == later
    later.rmdir()
    later.symlink_to(outside, target_is_directory=True)
    assert local_library.library_root() is None
    app = FastAPI()
    app.include_router(local_library.router)
    client = TestClient(app)
    assert client.get("/v1/tts/library/local").json()["available"] is False
    response = client.get("/v1/tts/library/local/file", params={"path": "secret.wav"})
    assert response.status_code == 404
