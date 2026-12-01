import os
import shutil
import subprocess
from pathlib import Path

import pytest

_SCRIPT = Path(__file__).resolve().parents[1] / "services/moshi-server/fetch_ptxas.sh"
_PACKAGE = "cuda-nvcc-12-8"
_VERSION = "12.8.93-1"
Fixture = tuple[Path, Path, dict[str, str]]


@pytest.fixture
def fake_nvidia_package(tmp_path: Path) -> Fixture:
    for command in ("apt-get", "dpkg-deb", "flock"):
        if not shutil.which(command):
            pytest.skip(f"needs {command}")
    payload = tmp_path / "package"
    (payload / "DEBIAN").mkdir(parents=True)
    (payload / "DEBIAN/control").write_text(
        f"Package: {_PACKAGE}\nVersion: {_VERSION}\nArchitecture: amd64\n"
        "Maintainer: Fixture <test@example.com>\nDescription: offline test package\n"
    )
    compiler = payload / "usr/local/cuda-12.8/bin/ptxas"
    compiler.parent.mkdir(parents=True)
    compiler.write_text("#!/bin/sh\nprintf '%s\\n' 'release 12.8'\n")
    compiler.chmod(0o755)
    (compiler.parent / "nvcc").write_bytes(b"not extracted")
    deb = tmp_path / f"{_PACKAGE}_{_VERSION}_amd64.deb"
    subprocess.run(
        ["dpkg-deb", "--build", str(payload), str(deb)], capture_output=True, check=True
    )
    fake_bin = tmp_path / "bin"
    fake_bin.mkdir()
    apt = fake_bin / "apt-get"
    apt.write_text(
        "#!/bin/sh\nset -eu\n"
        'test -f "$APT_CONFIG"\n'
        'printf \'%s\\n\' "$*" >>"$TEST_APT_CALLS"\n'
        'case "$*" in\n'
        "  'update --error-on=any') test \"${TEST_REFUSE:-0}\" = 0 ;;\n"
        f"  'download {_PACKAGE}={_VERSION}') cp -- \"$TEST_DEB\" . ;;\n"
        "  *) exit 2 ;;\nesac\n"
    )
    apt.chmod(0o755)
    cache = tmp_path / "cache"
    calls = tmp_path / "apt.calls"
    env = {
        **os.environ,
        "PATH": f"{fake_bin}:{os.environ['PATH']}",
        "TEST_DEB": str(deb),
        "TEST_APT_CALLS": str(calls),
        "MOSHI_TOOLCHAIN_DIR": str(cache),
    }
    return cache, calls, env


def _fetch(env: dict[str, str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["bash", str(_SCRIPT)], env=env, capture_output=True, text=True, timeout=30
    )


def test_only_compiler_is_cached_and_corruption_is_refused(
    fake_nvidia_package: Fixture,
) -> None:
    cache, calls, env = fake_nvidia_package
    first = _fetch(env)
    assert first.returncode == 0, first.stderr
    compiler = Path(first.stdout.strip())
    assert compiler == cache / f"{_PACKAGE}-{_VERSION}/ptxas"
    assert {p.name for p in compiler.parent.iterdir()} == {"ptxas", "SHA256SUMS"}
    assert _fetch(env).stdout == first.stdout
    assert calls.read_text().splitlines() == [
        "update --error-on=any",
        f"download {_PACKAGE}={_VERSION}",
    ]

    compiler.write_text("corrupt")
    bad = _fetch(env)
    assert bad.returncode != 0 and not bad.stdout
    assert "invalid cached CUDA assembler" in bad.stderr


def test_failed_repository_read_does_not_leave_a_cache_entry(
    fake_nvidia_package: Fixture,
) -> None:
    cache, calls, env = fake_nvidia_package
    refusal = _fetch({**env, "TEST_REFUSE": "1"})
    assert refusal.returncode != 0 and not refusal.stdout
    assert {p.name for p in cache.iterdir()} == {".ptxas.lock"}
    assert calls.read_text().splitlines() == ["update --error-on=any"]
    assert _fetch(env).returncode == 0
