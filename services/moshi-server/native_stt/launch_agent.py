"""Stage a pinned per-user STT worker and switch its LaunchAgent after staging."""

from __future__ import annotations

import argparse
import fcntl
import hashlib
import json
import os
import platform
import plistlib
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

from model import REVISION, prepare

SOURCE = Path(__file__).resolve().parent
WORKER_FILES = ("model.py", "streaming.py", "server.py", "requirements.lock")
PYTHON = "3.12.12"
UV_MEMBER = "uv-0.10.8.data/scripts/uv"
UV_SHA = "a253e5d2cae9e02654de31918b610dfc8f1f16a33f34046603757820bc45ee1b"
UV_URL = (
    "https://files.pythonhosted.org/packages/64/b9/"
    "1a4105df3afe7af99791f5b00fb037d85b2e3aaa1227e95878538d51ecf3/"
    "uv-0.10.8-py3-none-macosx_11_0_arm64.whl"
)


def supported() -> bool:
    if platform.system() != "Darwin" or os.getuid() == 0:
        return False
    major = platform.mac_ver()[0].partition(".")[0]
    result = subprocess.run(
        ["/usr/sbin/sysctl", "-n", "hw.optional.arm64"],
        capture_output=True,
        text=True,
        check=False,
    )
    return major.isdigit() and int(major) >= 13 and result.stdout.strip() == "1"


def atomic_write(path: Path, data: bytes) -> None:
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as stream:
        temp = Path(stream.name)
        try:
            stream.write(data)
            stream.flush()
            os.replace(temp, path)
        finally:
            temp.unlink(missing_ok=True)


def install_uv(build: Path) -> Path:
    # Read only the verified executable member; never extract an archive tree.
    with tempfile.TemporaryDirectory(dir=build) as scratch:
        wheel = Path(scratch) / "uv.whl"
        with urllib.request.urlopen(UV_URL, timeout=30) as response:
            data = response.read(32 * 1024 * 1024 + 1)
        if len(data) > 32 * 1024 * 1024 or hashlib.sha256(data).hexdigest() != UV_SHA:
            raise RuntimeError("The pinned arm64 uv wheel failed verification")
        wheel.write_bytes(data)
        with zipfile.ZipFile(wheel) as archive:
            executable = build / "uv"
            executable.write_bytes(archive.read(UV_MEMBER))
            executable.chmod(0o700)
    return executable


def is_ready(port: int, generation: str) -> bool:
    try:
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(f"http://127.0.0.1:{port}/health", timeout=1) as response:
            info = json.load(response)
        return (
            info.get("model_ready") is True
            and info.get("model_revision") == REVISION
            and info.get("generation") == generation
        )
    except (OSError, ValueError):
        return False


class LaunchAgent:
    def __init__(self, tenant: str):
        if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,47}", tenant):
            raise ValueError("Invalid tenant name")
        self.label = f"com.bawthub.kyutai-stt.{tenant}"
        self.domain = f"gui/{os.getuid()}"
        self.job = f"{self.domain}/{self.label}"
        self.plist = Path.home() / "Library" / "LaunchAgents" / f"{self.label}.plist"
        self.root = (
            Path.home() / "Library" / "Application Support" / "BawtHub" / "stt" / tenant
        )
        self.receipt = self.root / "active.json"

    def ctl(self, *args: str, check: bool = True) -> bool:
        result = subprocess.run(
            ["/bin/launchctl", *args], check=check, stdout=subprocess.DEVNULL
        )
        return result.returncode == 0

    def bootout(self) -> None:
        result = subprocess.run(
            ["/bin/launchctl", "print", self.job], capture_output=True, check=False
        )
        if result.returncode == 0:
            self.ctl("bootout", self.job)

    def current(self) -> dict:
        return json.loads(self.receipt.read_text()) if self.receipt.is_file() else {}

    def remove(self) -> None:
        self.bootout()
        self.plist.unlink(missing_ok=True)
        self.receipt.unlink(missing_ok=True)

    def install(self) -> int:
        self.ctl("print", self.domain)  # No active GUI login: use Vosk.
        old = self.current()
        source_id = hashlib.sha256()
        for name in WORKER_FILES:
            source_id.update((SOURCE / name).read_bytes())
        version = source_id.hexdigest()
        old_port = old.get("port")
        if old.get("version") == version and is_ready(old_port, old["generation"]):
            return old_port
        cache = self.root / "models"
        prepare(cache, fetch=True)
        build = Path(tempfile.mkdtemp(prefix="worker-", dir=self.root))
        generation = build.name
        before = self.plist.read_bytes() if self.plist.exists() else None
        switched = False
        try:
            for name in WORKER_FILES:
                shutil.copyfile(SOURCE / name, build / name)
            uv = install_uv(build)
            uv_cmd = ["/usr/bin/arch", "-arm64", str(uv), "--no-config"]
            venv = build / "venv"
            subprocess.run(
                [*uv_cmd, "venv", "--managed-python", "--python", PYTHON, str(venv)],
                check=True,
            )
            python = venv / "bin" / "python"
            subprocess.run(
                [
                    *uv_cmd,
                    "pip",
                    "sync",
                    "--require-hashes",
                    "--only-binary",
                    ":all:",
                    "--python",
                    str(python),
                    str(build / "requirements.lock"),
                ],
                check=True,
            )
            if old_port is None:
                with socket.socket() as listener:
                    listener.bind(("127.0.0.1", 0))
                    port = listener.getsockname()[1]
            else:
                port = old_port
            args = [
                str(python),
                str(build / "server.py"),
                str(cache),
                "--port",
                str(port),
                "--generation",
                generation,
            ]
            self.plist.parent.mkdir(parents=True, exist_ok=True)
            self.bootout()
            switched = True
            atomic_write(
                self.plist,
                plistlib.dumps(
                    {
                        "Label": self.label,
                        "ProgramArguments": args,
                        "RunAtLoad": True,
                        "KeepAlive": True,
                        "ThrottleInterval": 30,
                        "StandardOutPath": str(build / "worker.log"),
                        "StandardErrorPath": str(build / "worker.log"),
                    }
                ),
            )
            self.ctl("bootstrap", self.domain, str(self.plist))
            for _ in range(90):
                if is_ready(port, generation):
                    atomic_write(
                        self.receipt,
                        json.dumps(
                            {
                                "port": port,
                                "generation": generation,
                                "version": version,
                            }
                        ).encode(),
                    )
                    return port
                time.sleep(1)
            raise RuntimeError("MLX model did not become ready")
        except Exception:
            if switched:
                self.bootout()
                if before is None:
                    self.plist.unlink(missing_ok=True)
                else:
                    atomic_write(self.plist, before)
                    self.ctl("bootstrap", self.domain, str(self.plist))
            shutil.rmtree(build)
            raise


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("install", "status", "remove", "purge"))
    parser.add_argument("tenant")
    args = parser.parse_args()
    removing = args.action in ("remove", "purge")
    if not supported():
        sys.exit(0 if removing else 1)
    agent = LaunchAgent(args.tenant)
    if args.action == "status":
        state = agent.current()
        if not state or not is_ready(state["port"], state["generation"]):
            sys.exit(1)
        print(state["port"])
        return
    if removing and not (agent.root.is_dir() or agent.plist.exists()):
        return
    agent.root.mkdir(parents=True, exist_ok=True, mode=0o700)
    with (agent.root / "lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if not removing:
            print(agent.install())
        else:
            agent.remove()
            if args.action == "purge":
                for entry in agent.root.iterdir():
                    if entry.name == "lock":
                        continue
                    if entry.is_dir() and not entry.is_symlink():
                        shutil.rmtree(entry)
                    else:
                        entry.unlink()


if __name__ == "__main__":
    os.umask(0o077)
    main()
