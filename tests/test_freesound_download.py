import subprocess
from pathlib import Path
from types import SimpleNamespace

import pytest

from bawthub.tts import freesound_download as fd


def _fake_run(seen: list[Path], returncode: int = 0):
    def run(cmd: list[object], **_kwargs: object) -> SimpleNamespace:
        if cmd[0] == "ffmpeg-normalize":
            seen.append(Path(str(cmd[-1])))
            assert seen[-1].exists()
        return SimpleNamespace(returncode=returncode, stderr=b"")

    return run


@pytest.mark.parametrize("returncode", [0, 1])
def test_process_sound_removes_temp_file(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, returncode: int
):
    seen: list[Path] = []
    monkeypatch.setattr(subprocess, "run", _fake_run(seen, returncode))
    if returncode:
        with pytest.raises(RuntimeError):
            fd.process_sound(tmp_path / "in.mp3", tmp_path / "out.mp3", 0)
    else:
        fd.process_sound(tmp_path / "in.mp3", tmp_path / "out.mp3", 0)
    assert len(seen) == 1
    assert not seen[0].exists()


def test_download_sound_reports_written_path(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
):
    instance = fd.FreesoundSoundInstance(
        id=7,
        name="Hello there",
        username="u",
        license=fd.ALLOWED_LICENSES[0],
        previews=fd.SoundPreviews(
            preview_hq_mp3="x",
            preview_lq_mp3="x",
            preview_hq_ogg="x",
            preview_lq_ogg="x",
        ),
    )
    monkeypatch.setattr(fd, "OUTPUT_DIR", tmp_path)
    monkeypatch.setattr(fd, "get_sound_instance", lambda _url: instance)
    (tmp_path / "raw").mkdir()
    (tmp_path / "raw" / instance.get_filename()).write_bytes(b"raw")
    monkeypatch.setattr(
        fd, "process_sound", lambda _i, out, start_time: out.write_bytes(b"x")
    )

    output_path, source = fd.download_sound("https://freesound.org/s/sounds/7/")

    assert output_path.exists()
    assert output_path == tmp_path / "voices" / source.path_on_server
