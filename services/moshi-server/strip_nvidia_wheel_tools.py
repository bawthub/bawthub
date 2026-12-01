"""Strip only audited wheel tool paths, before copying the venv to the runtime."""

import sys
from pathlib import Path

TOOLS = ("ptxas", "ptxas-blackwell", "cuobjdump", "nvdisasm")
CUPTI_EXTRAS = (
    "libnvperf_host.so*",
    "libnvperf_target.so*",
    "libpcsamplingutil.so*",
    "libcheckpoint.so*",
    "*.a",
)


def strip(venv: Path) -> None:
    packages = list(venv.glob("lib/python*/site-packages"))
    if len(packages) != 1:
        raise ValueError(f"expected one site-packages in {venv}, got {packages}")
    site = packages[0].resolve(strict=True)
    if not site.is_relative_to(venv.resolve(strict=True)):
        raise ValueError(f"site-packages points outside {venv}: {site}")
    triton = site / "triton/backends/nvidia"
    for path, patterns in (
        (triton / "bin", TOOLS),
        (triton / "lib/cupti", CUPTI_EXTRAS),
        (site / "nvidia/cuda_cupti/lib", CUPTI_EXTRAS),
    ):
        if not path.resolve(strict=True).is_relative_to(site):
            raise ValueError(f"wheel directory points outside site-packages: {path}")
        for pattern in patterns:
            for file in sorted(path.glob(pattern)):
                # unlink the entry itself; never delete its target or a directory.
                file.unlink()
                print(f"stripped {file.relative_to(site)}", flush=True)


if __name__ == "__main__":
    strip(Path(sys.argv[1]))
