"""Install or remove one managed-name refresher for the local tenant owner."""

import json
import os
import plistlib
import re
import subprocess
import sys
from pathlib import Path

INTERVAL = 300


def write_file(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.is_symlink():
        raise RuntimeError(f"refusing symlink at {path}")
    if path.exists() and path.read_bytes() == data:
        return
    tmp = path.with_name(f".{path.name}.{os.getpid()}")
    try:
        with tmp.open("xb") as handle:
            handle.write(data)
        tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)


def run(*argv, required=True):
    return subprocess.run(argv, check=required, timeout=20).returncode


def linux(enable, label, argv):
    units = Path.home() / ".config/systemd/user"
    service = units / f"{label}.service"
    timer = units / f"{label}.timer"
    if enable:
        command = " ".join(
            json.dumps(str(x).replace("%", "%%"), ensure_ascii=False) for x in argv
        )
        write_file(
            service,
            f"[Service]\nType=oneshot\nExecStart=:{command}\nTimeoutStartSec=60\n".encode(),
        )
        write_file(
            timer,
            (
                f"[Timer]\nOnStartupSec=30s\nOnUnitActiveSec={INTERVAL}s\nRandomizedDelaySec=30s\n"
                "\n[Install]\nWantedBy=timers.target\n"
            ).encode(),
        )
        run("systemctl", "--user", "daemon-reload")
        run("systemctl", "--user", "enable", "--now", timer.name)
    elif timer.exists() or service.exists():
        run("systemctl", "--user", "disable", "--now", timer.name, required=False)
        # One already running too; managed-name.sh copes if this can't stop it.
        run("systemctl", "--user", "stop", service.name, required=False)
        timer.unlink(missing_ok=True)
        service.unlink(missing_ok=True)
        run("systemctl", "--user", "daemon-reload", required=False)


def mac(enable, label, argv):
    plist = Path.home() / "Library/LaunchAgents" / f"{label}.plist"
    domain = f"gui/{os.getuid()}"
    target = f"{domain}/{label}"
    if enable:
        write_file(
            plist,
            plistlib.dumps(
                {
                    "Label": label,
                    "ProgramArguments": [str(x) for x in argv],
                    "RunAtLoad": True,
                    "StartInterval": INTERVAL,
                }
            ),
        )
        run("/bin/launchctl", "bootout", target, required=False)
        run("/bin/launchctl", "bootstrap", domain, str(plist))
    elif plist.exists():
        run("/bin/launchctl", "bootout", target, required=False)
        plist.unlink()


def main():
    action, tenant, *paths = sys.argv[1:]
    if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,47}", tenant):
        raise ValueError("invalid tenant name")
    if action == "enable" and len(paths) == 3:
        script, identity, manifest = (Path(path).resolve() for path in paths)
        if any(ord(c) < 32 for path in (script, identity, manifest) for c in str(path)):
            raise ValueError("invalid local paths")
        argv = ["/bin/bash", script, identity, "", manifest]
    elif action == "remove" and not paths:
        argv = []
    else:
        raise ValueError("invalid action or arguments")
    label = f"com.bawthub.lan-name.{tenant}"
    if sys.platform == "darwin":
        mac(action == "enable", label, argv)
    elif sys.platform.startswith("linux"):
        linux(action == "enable", label, argv)
    else:
        raise RuntimeError("managed LAN address refresh supports Linux and macOS")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as exc:
        sys.exit(f"Could not configure automatic LAN address refresh: {exc}")
