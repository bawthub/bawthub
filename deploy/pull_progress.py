#!/usr/bin/env python3
"""Pull Docker images and report compact progress for the installer (TASK-2893).

Usage: pull_progress.py [--missing] [--title TEXT] REF...

Runs ``docker pull`` for each reference in turn. Docker's own output goes to
stderr unchanged (the installer files it in its log). Every
``BAWTHUB_PROGRESS_INTERVAL`` seconds (default 30) it also writes one
``bootstrap: @progress <text>`` line, for example
``Downloading 3 of 9: app (1.2 of 2.4 GB, 1m05s)``, which install.sh shows in
place on a terminal. Sizes come from the registry manifest; when it cannot be
read the line counts layers instead.

``--missing`` skips digest-pinned references already on this Docker host.
Tag references are always pulled, so a moved tag is still refreshed.
Exits non-zero, naming the reference, when a pull fails.

``pull_progress.py --estimate`` reads an update plan (``KEY FROM TO`` lines)
on stdin and prints the bytes of disk the update is expected to need, or
exits 2 when the registry can't be read (TASK-3233).

``pull_progress.py --core-images`` reads ``docker compose config --format json``
on stdin and prints the images that chat and bots need whatever is switched
off. bootstrap.sh passes them back in ``BAWTHUB_CORE_IMAGES`` on a first
install: when one of those can't be pulled, this also writes
``bootstrap: @core-download <name>`` and the reason, so the installer doesn't
switch voice and agent tools off for it (TASK-5140).
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import threading
import time
from typing import Literal

LAYER_LINE = re.compile(r"^([0-9a-f]{12}): (.+)$")
DONE_STATES = ("Download complete", "Pull complete", "Already exists")
# Docker's credential helper failed, not the registry (TASK-2917): Docker
# Desktop on a Mac reached over SSH cannot open the login keychain, so every
# pull fails while a ghcr.io login is saved, even for public images.
CREDENTIAL_ERROR = re.compile(
    r"error getting credentials|keychain cannot be accessed", re.I
)
CREDENTIAL_HINT = (
    "bootstrap: @step Docker could not read its saved registry login (a Mac reached over SSH "
    "cannot open the keychain). Run the installer in a Terminal on the Mac, or run "
    "'docker logout ghcr.io' (BawtHub's images are public), then try again.\n"
)
# The connection dropped, not a refusal (TASK-3985). A new Ubuntu server updates
# itself soon after boot, which restarts containerd in the middle of a pull.
DROPPED_ERROR = re.compile(
    r"\bEOF\b|\bUnavailable\b|connection (?:reset|refused|closed)|broken pipe"
    r"|timed? ?out|deadline exceeded|cannot connect to the docker daemon"
    r"|temporary failure|(?:502|503|504) ",
    re.I,
)
# A registry can briefly deny having an image it does have (TASK-5140). Only
# believable for a digest: a tag that isn't there is usually a wrong name.
NOT_FOUND_ERROR = re.compile(r"\bnot found\b|manifest unknown", re.I)
# What a first install can do without: install.sh's first_up switches these off.
OPTIONAL_SERVICES = {
    "pocket-tts",
    "voice-backend",
    "cpu-stt",
    "tts",
    "stt",
    "stt-final",
    "playwright-mcp",
    "crawl4ai",
    "https-acme",
    "https-edge",
}
RETRY_WAITS = tuple(
    int(wait) for wait in os.environ.get("BAWTHUB_PULL_RETRY_WAITS", "5 15 30").split()
)


def emit(text: str) -> None:
    sys.stderr.write(f"bootstrap: @progress {text}\n")
    sys.stderr.flush()


def elapsed(seconds: float) -> str:
    seconds = int(seconds)
    return f"{seconds // 60}m{seconds % 60:02d}s" if seconds >= 60 else f"{seconds}s"


def size(n: int) -> str:
    if n >= 1_000_000_000:
        return f"{n / 1_000_000_000:.1f} GB"
    return f"{max(n, 0) / 1_000_000:.0f} MB"


def short_name(ref: str) -> str:
    """``ghcr.io/org/app@sha256:…`` -> ``app``; ``postgres:16`` -> ``postgres``."""
    base = ref.split("@", 1)[0].rsplit("/", 1)[-1]
    return base.split(":", 1)[0] or ref


def present(ref: str) -> bool:
    return (
        subprocess.run(
            ["docker", "image", "inspect", ref],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        ).returncode
        == 0
    )


def host_platform() -> tuple[str, str]:
    try:
        out = subprocess.run(
            ["docker", "version", "--format", "{{.Server.Os}}/{{.Server.Arch}}"],
            capture_output=True,
            text=True,
            timeout=20,
        ).stdout.strip()
        os_name, arch = out.split("/", 1)
        return os_name, arch
    except (OSError, ValueError, subprocess.SubprocessError):
        return "linux", "amd64"


def layer_sizes(ref: str, platform: tuple[str, str]) -> dict[str, int]:
    """Compressed layer sizes keyed by Docker's 12-character layer id; {} if unknown."""
    try:
        proc = subprocess.run(
            ["docker", "manifest", "inspect", "-v", ref],
            capture_output=True,
            text=True,
            timeout=30,
        )
        if proc.returncode != 0:
            return {}
        data = json.loads(proc.stdout)
    except (OSError, ValueError, subprocess.SubprocessError):
        return {}
    entries = data if isinstance(data, list) else [data]
    chosen = None
    for entry in entries:
        plat = (entry.get("Descriptor") or {}).get("platform") or {}
        if len(entries) == 1 or (plat.get("os"), plat.get("architecture")) == platform:
            chosen = entry
            break
    if not chosen:
        return {}
    manifest = chosen.get("OCIManifest") or chosen.get("SchemaV2Manifest") or {}
    sizes = {}
    for layer in manifest.get("layers") or []:
        digest, n = layer.get("digest", ""), layer.get("size")
        if digest.startswith("sha256:") and isinstance(n, int):
            sizes[digest[7:19]] = n
    return sizes


class Pull:
    def __init__(self, ref: str):
        self.ref = ref
        self.sizes: dict[str, int] = {}
        self.seen: set[str] = set()
        self.done: set[str] = set()
        self.credential_error = False
        self.dropped = False
        self.not_found = False
        self.error = ""
        self.lock = threading.Lock()

    def set_sizes(self, sizes: dict[str, int]) -> None:
        with self.lock:
            self.sizes = sizes
            self.seen.update(sizes)

    def feed(self, line: str) -> None:
        if CREDENTIAL_ERROR.search(line):
            self.credential_error = True
        match = LAYER_LINE.match(line)
        if not match:
            if line.strip():
                self.error = line.strip()
            if DROPPED_ERROR.search(line):
                self.dropped = True
            # "docker-credential-x: not found" is the login helper, not the image.
            if "@sha256:" in self.ref and not self.credential_error:
                if NOT_FOUND_ERROR.search(line):
                    self.not_found = True
            return
        layer, state = match.groups()
        with self.lock:
            self.seen.add(layer)
            if state.startswith(DONE_STATES):
                self.done.add(layer)

    def detail(self) -> str:
        with self.lock:
            if self.sizes:
                total = sum(self.sizes.values())
                got = sum(self.sizes.get(layer, 0) for layer in self.done)
                return f"{size(got)} of {size(total)}"
            if self.seen:
                return f"layer {len(self.done)} of {len(self.seen)}"
            return "starting"


def anonymous_config_dir() -> str:
    """A Docker config dir like the user's but with no saved logins (TASK-3302).

    BawtHub's images are public, so a pull needs no login. Keeps the current
    context (Docker Desktop's socket) and links the user's contexts; drops
    ``auths``, ``credsStore`` and ``credHelpers``.
    """
    import tempfile

    home = os.environ.get("DOCKER_CONFIG") or os.path.join(
        os.path.expanduser("~"), ".docker"
    )
    try:
        with open(os.path.join(home, "config.json"), encoding="utf-8") as fh:
            config = json.load(fh)
    except (OSError, ValueError):
        config = {}
    if not isinstance(config, dict):
        config = {}
    for key in ("auths", "credsStore", "credHelpers"):
        config.pop(key, None)
    target = tempfile.mkdtemp(prefix="bawthub-docker-anon-")
    with open(os.path.join(target, "config.json"), "w", encoding="utf-8") as fh:
        json.dump(config, fh)
    for name in ("contexts", "cli-plugins"):
        source = os.path.join(home, name)
        if os.path.isdir(source):
            os.symlink(source, os.path.join(target, name))
    return target


def pull(
    ref: str, label: str, started: float, interval: float, platform
) -> "Literal[True] | Pull":
    """True on success, else the last failed attempt's state."""
    state = run_pull(ref, label, started, interval, platform, None)
    if state is True or not state.credential_error:
        return state
    # Docker could not read the saved login; the images are public, so try
    # once more with no login at all before giving up.
    sys.stderr.write(
        "bootstrap: Docker could not read its saved registry login; "
        "retrying without it (BawtHub's images are public).\n"
    )
    import shutil

    anon = anonymous_config_dir()
    try:
        retry = run_pull(
            ref,
            label,
            started,
            interval,
            platform,
            {**os.environ, "DOCKER_CONFIG": anon},
        )
    finally:
        shutil.rmtree(anon, ignore_errors=True)
    if retry is True:
        return True
    sys.stderr.write(CREDENTIAL_HINT)
    return retry


def run_pull(
    ref: str, label: str, started: float, interval: float, platform, env
) -> "Literal[True] | Pull":
    """True on success, else the failed pull's state. Tries passing faults again."""
    for wait in (*RETRY_WAITS, None):
        state = pull_once(ref, label, started, interval, platform, env)
        if state is True or wait is None or not (state.dropped or state.not_found):
            return state
        what = (
            f"the download of {short_name(ref)} was interrupted"
            if state.dropped
            else f"the registry did not find {short_name(ref)}"
        )
        sys.stderr.write(f"bootstrap: {what}; trying again in {wait}s\n")
        time.sleep(wait)
    raise AssertionError("the last attempt always returns")


def pull_once(
    ref: str, label: str, started: float, interval: float, platform, env
) -> "Literal[True] | Pull":
    """One ``docker pull``: True on success, else its state."""
    state = Pull(ref)
    # The size lookup is a registry round trip; don't hold the pull for it.
    threading.Thread(
        target=lambda: state.set_sizes(layer_sizes(ref, platform)), daemon=True
    ).start()
    proc = subprocess.Popen(
        ["docker", "pull", ref],
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        errors="replace",
        env=env,
    )

    def reader() -> None:
        for line in proc.stdout or ():
            sys.stderr.write(line)
            state.feed(line.rstrip("\n"))
        sys.stderr.flush()

    thread = threading.Thread(target=reader, daemon=True)
    thread.start()
    emit(f"{label} ({state.detail()}, {elapsed(time.monotonic() - started)})")
    while True:
        thread.join(interval)
        if not thread.is_alive():
            break
        emit(f"{label} ({state.detail()}, {elapsed(time.monotonic() - started)})")
    return True if proc.wait() == 0 else state


# TASK-3233: disk an update's new layers take, per compressed byte downloaded.
# Measured 3.4x on a containerd image store (it keeps the compressed blob and
# the unpacked snapshot); rounded up, plus a fixed margin for the rest.
DISK_PER_DOWNLOADED_BYTE = 3.5
DISK_MARGIN = 1024**3


def estimate(lines: list[str], platform: tuple[str, str]) -> int | None:
    """Bytes of disk an update plan (``KEY FROM TO`` lines) is expected to need.

    Counts the compressed layers of each TO image that its FROM image doesn't
    already have. None when any TO manifest can't be read (offline, a bundle).
    """
    downloaded = 0
    for line in lines:
        parts = line.split()
        if len(parts) != 3:
            continue
        _key, old, new = parts
        new_layers = layer_sizes(new, platform)
        if not new_layers:
            return None
        old_layers = layer_sizes(old, platform) if old != "-" else {}
        downloaded += sum(
            n for layer, n in new_layers.items() if layer not in old_layers
        )
    if not downloaded:
        return 0
    return int(downloaded * DISK_PER_DOWNLOADED_BYTE) + DISK_MARGIN


def core_images(config: dict) -> list[str]:
    """Images of the services a chat-and-bots-only install still runs."""
    return sorted(
        {
            service["image"]
            for name, service in (config.get("services") or {}).items()
            if name not in OPTIONAL_SERVICES and service.get("image")
        }
    )


def is_core(ref: str) -> bool:
    """By digest when there is one: a release bundle serves the same image
    under another name."""

    def key(image: str) -> str:
        return image.rsplit("@", 1)[-1]

    core = os.environ.get("BAWTHUB_CORE_IMAGES", "").split()
    return key(ref) in {key(image) for image in core}


def report_core(ref: str, error: str) -> None:
    """Tell the installer a main part is missing, and why."""
    reason = re.sub(r"^Error response from daemon: ", "", error)
    reason = re.sub(r"@?sha256:[0-9a-f]{64}", "", reason) or "Docker gave no reason"
    reason = reason if len(reason) <= 240 else reason[:237] + "..."
    step = (
        "Free up some disk space"
        if "no space left" in reason.lower()
        else "Check your internet connection"
    )
    name = short_name(ref)
    sys.stderr.write(
        f"bootstrap: @core-download {name}\n"
        f"bootstrap: @failed A main part of BawtHub ({name}) could not be downloaded: {reason}\n"
        f"bootstrap: @failed-next {step}, then run the same command again; "
        "it keeps what it already downloaded.\n"
    )


def main(argv: list[str]) -> int:
    if argv[:1] == ["--core-images"]:
        print("\n".join(core_images(json.load(sys.stdin))))
        return 0
    if argv[:1] == ["--estimate"]:
        # Reads the update plan on stdin; prints bytes needed, or exits 2.
        need = estimate(sys.stdin.read().splitlines(), host_platform())
        if need is None:
            return 2
        print(need)
        return 0
    missing, title, refs = False, "Downloading", []
    args = iter(argv)
    for arg in args:
        if arg == "--missing":
            missing = True
        elif arg == "--title":
            title = next(args, title)
        else:
            refs.append(arg)
    try:
        interval = max(1.0, float(os.environ.get("BAWTHUB_PROGRESS_INTERVAL", "30")))
    except ValueError:
        interval = 30.0
    seen: set[str] = set()
    todo = []
    for ref in refs:
        if not ref or ref in seen:
            continue
        seen.add(ref)
        if missing and "@sha256:" in ref and present(ref):
            continue
        todo.append(ref)
    if not todo:
        return 0
    platform = host_platform()
    started = time.monotonic()
    for i, ref in enumerate(todo, 1):
        label = (
            f"{title} {i} of {len(todo)}: {short_name(ref)}"
            if len(todo) > 1
            else f"{title} {short_name(ref)}"
        )
        state = pull(ref, label, started, interval, platform)
        if state is not True:
            emit("")
            sys.stderr.write(f"bootstrap: cannot pull {ref}\n")
            if is_core(ref):
                report_core(ref, state.error)
            return 1
    emit("")
    sys.stderr.write(
        f"bootstrap: pulled {len(todo)} image(s) in {elapsed(time.monotonic() - started)}\n"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
