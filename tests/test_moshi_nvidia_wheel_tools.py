import importlib.util
from pathlib import Path

import pytest

_SOURCE = (
    Path(__file__).resolve().parents[1]
    / "services/moshi-server/strip_nvidia_wheel_tools.py"
)
_SPEC = importlib.util.spec_from_file_location("strip_nvidia_wheel_tools", _SOURCE)
assert _SPEC is not None and _SPEC.loader is not None
_MODULE = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(_MODULE)


def test_strip_only_audited_wheel_tools(tmp_path: Path) -> None:
    venv = tmp_path / "app/.venv"
    site = venv / "lib/python3.12/site-packages"
    triton = site / "triton/backends/nvidia"
    cupti_dirs = (triton / "lib/cupti", site / "nvidia/cuda_cupti/lib")
    removed = [
        triton / "bin" / f
        for f in ("ptxas", "ptxas-blackwell", "cuobjdump", "nvdisasm")
    ]
    retained = [
        triton / "lib/libdevice.10.bc",
        site
        / "nvidia/cusolver/lib/libcusolverMg.so.11",  # Pending the GPU loader trace.
        site / "nvidia_cuda_cupti_cu12-12.8.57.dist-info/License.txt",
        tmp_path / "usr/local/cuda/lib64/libcheckpoint.so",
        tmp_path / "NGC-DL-CONTAINER-LICENSE",
        tmp_path / "usr/share/doc/libcusolver/copyright",
    ]
    for libs in cupti_dirs:
        removed += [
            libs / f
            for f in (
                "libnvperf_host.so",
                "libnvperf_target.so.1",
                "libpcsamplingutil.so",
                "libcheckpoint.so",
                "libcupti_static.a",
                "libnvperf_host_static.a",
            )
        ]
        retained += [libs / "libcupti.so.12"]
    for path in removed + retained:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"unchanged")
    linked = triton / "lib/cupti/libcheckpoint.so.1"
    linked.symlink_to(retained[3])

    _MODULE.strip(venv)
    _MODULE.strip(venv)  # Retrying must preserve everything outside the strip list.

    assert all(not path.exists() for path in removed)
    assert not linked.is_symlink()
    assert all(path.read_bytes() == b"unchanged" for path in retained)


def test_rejects_wheel_directory_that_points_outside_venv(tmp_path: Path) -> None:
    venv = tmp_path / "venv"
    triton = venv / "lib/python3.12/site-packages/triton/backends/nvidia"
    triton.mkdir(parents=True)
    base_bin = tmp_path / "base/usr/local/cuda/bin"
    base_bin.mkdir(parents=True)
    ptxas = base_bin / "ptxas"
    ptxas.touch()
    (triton / "bin").symlink_to(base_bin)

    with pytest.raises(ValueError, match="outside site-packages"):
        _MODULE.strip(venv)
    assert ptxas.is_file()
