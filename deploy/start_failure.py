#!/usr/bin/env python3
"""Say which part of BawtHub did not start, and why (TASK-4405).

Usage: start_failure.py PROJECT SINCE SERVICE...

Run by bootstrap.sh after a failed start. SINCE is when this run began (Unix
seconds): older log lines belong to an earlier run and are never used. Writes
to stderr:

  bootstrap: @failed <part> did not start: <its own reason>   (one per part)
  bootstrap: @failed-next <what to do about it>               (once)

install.sh shows those two; the parts' own log lines follow as details for its
log file. BAWTHUB_START_ERROR is Docker's own error line, used when no part
of BawtHub has a problem of its own.
"""

from __future__ import annotations

import calendar
import json
import os
import re
import subprocess
import sys
import time

ISSUES = "https://github.com/bawthub/bawthub/issues"
NAMES = {
    "postgres": "The database",
    "redis": "The message queue",
    "app": "BawtHub's main service",
    "frontend": "The web page",
    "agent-bridge": "The bot runner",
    "workspace": "The bots' workspace",
    "local-model-bridge": "The local model service",
    "ops-reconciler": "The maintenance service",
    "voice-backend": "The voice service",
    "pocket-tts": "The spoken replies service",
    "tts": "The spoken replies service",
    "cpu-stt": "The microphone service",
    "stt": "The microphone service",
    "stt-final": "The microphone service",
    "crawl4ai": "The web page reader",
    "playwright-mcp": "The bots' web browser",
    "docconv": "The document converter",
    "https-acme": "The HTTPS certificate service",
    "https-edge": "The HTTPS service",
}
# What the maintenance service checks before it calls itself ready. Its public
# health answer hides the reason, so ask inside the container (read-only).
OPS_REASON = (
    "from llm_bawt.ops.executor import DockerExecutor; "
    "print(DockerExecutor().readiness() or '')"
)
ERROR = re.compile(
    r"error|fatal|exception|panic|denied|failed|cannot|can't|could not|unable to"
    r"|no space left|refused|not found|address already in use",
    re.I,
)
ROUTINE = re.compile(r"\b(TRACE|DEBUG|INFO|NOTICE|WARN|WARNING)\b|^Traceback|^\s+at ")

# Next steps, most specific first: the first one any failed part calls for wins.
NEXT = {
    "release": "Running this again won't help: the fault is in this BawtHub version. "
    f"Install a newer version when there is one, or report it at {ISSUES} "
    "with the message above.",
    "disk": "Free up some disk space, then run the same command again.",
    "memory": "Close other apps or give Docker more memory, then run the same command again.",
    "port": "Close the program that uses that port, then run the same command again.",
    "other": "Run the same command again. If you get the same message, "
    f"report it at {ISSUES} with the message above.",
    "starting": "Run the same command again; it carries on where it stopped.",
}


def docker(*args: str, timeout: int = 20) -> str:
    """Docker's output, or "" when it fails or hangs."""
    try:
        done = subprocess.run(
            ["docker", *args],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            timeout=timeout,
        )
    except (OSError, subprocess.TimeoutExpired):
        return ""
    return done.stdout.decode("utf-8", "replace") if done.returncode == 0 else ""


def one_line(text: str) -> str:
    text = re.sub(r"\x1b\[[0-9;?]*[A-Za-z]", "", text)
    text = re.sub(r"(://)[^/\s@]+@", r"\1", text)  # a password in an address
    # Docker's long container ids push the cause past the cut below.
    text = re.sub(r" ?\(?\b[0-9a-f]{64}\b\)?", "", text)
    # Leading times and level tags are for the log, not for the reader.
    text = re.sub(
        r"^\s*\[?\d{4}-\d\d-\d\d[T ][\d:.,]+(Z|[+-]\d\d:?\d\d| [A-Z]{3,4})?\]?\s*",
        "",
        text,
    )
    text = " ".join(text.split())
    return text if len(text) <= 240 else text[:237] + "..."


def kind_of(reason: str) -> str:
    low = reason.lower()
    if "no space left" in low or "disk is full" in low:
        return "disk"
    if "out of memory" in low:
        return "memory"
    if (
        "port is already allocated" in low
        or "address already in use" in low
        or "ports are not available" in low
    ):
        return "port"
    return "other"


def ops_reason(container: str) -> tuple[str, str] | None:
    out = docker("exec", container, "python", "-c", OPS_REASON).strip()
    if not out:
        return None
    reason = one_line(out.splitlines()[-1])
    if reason.startswith("the job image was built from"):
        return (
            "release",
            f"its files come from two different BawtHub versions ({reason})",
        )
    return kind_of(reason), reason


def happened_since(when: str | None, since: int) -> bool:
    """Whether Docker's UTC time ("" or year 1 when never) is in this run."""
    try:
        return (
            calendar.timegm(time.strptime((when or "")[:19], "%Y-%m-%dT%H:%M:%S"))
            >= since
        )
    except ValueError:
        return False


def explain(
    service: str, info: dict, logs: list[str], since: int, run_error: str
) -> tuple[str, str] | None:
    """(kind, reason) for a part with a problem of its own, else None.

    A restart or exit before this run is history (a crash since recovered, a
    reboot), so it says nothing about why this start failed. A part that was
    already stopped and could not be started keeps its old stop time, so its
    error counts when Docker reported the same one in this run (run_error).
    """
    state = info.get("State") or {}
    status, code = state.get("Status"), state.get("ExitCode") or 0
    health = (state.get("Health") or {}).get("Status")
    # A stopped part keeps the health it had when it last ran.
    unhealthy = health == "unhealthy" and status != "exited"
    exited = (
        status == "exited"
        and code != 0
        and happened_since(state.get("FinishedAt"), since)
    )
    restarted = (
        status == "running"
        and health != "healthy"
        and (info.get("RestartCount") or 0) > 0
        and happened_since(state.get("StartedAt"), since)
    )
    crashed = status in ("restarting", "dead") or exited or restarted
    if state.get("OOMKilled") and (unhealthy or crashed):
        return "memory", "it ran out of memory"
    if state.get("Error"):
        reason = one_line(state["Error"])
        confirmed = status == "exited" and reason in run_error
        if status == "created" or crashed or confirmed:
            return kind_of(reason), reason
    if not (unhealthy or crashed):
        return None
    if service == "ops-reconciler" and status == "running":
        found = ops_reason(info["Id"])
        if found:
            return found
    errors = [line for line in logs if ERROR.search(line) and not ROUTINE.search(line)]
    if errors:
        reason = one_line(errors[-1])
        return kind_of(reason), reason
    if crashed:
        verb = "stopped" if status == "exited" else "keeps stopping"
        return "other", f"it {verb} (exit code {code})" if code else f"it {verb}"
    return "other", "it is running but does not answer"


def main(project: str, since: str, services: list[str]) -> None:
    ids = docker(
        "ps", "-aq", "--filter", f"label=com.docker.compose.project={project}"
    ).split()
    try:
        found = json.loads(docker("inspect", *ids) or "[]") if ids else []
    except ValueError:
        found = []
    parts = {}
    for info in found:
        labels = (info.get("Config") or {}).get("Labels") or {}
        if labels.get("com.docker.compose.oneoff") != "True":
            parts[labels.get("com.docker.compose.service")] = info

    error = one_line(os.environ.get("BAWTHUB_START_ERROR", ""))
    failed, starting, details = [], [], []
    for service in services:
        info = parts.get(service)
        if info is None:
            continue
        state = info.get("State") or {}
        out = docker("logs", "--since", since, "--tail", "200", info["Id"])
        logs = [line for line in out.splitlines() if line.strip()]
        problem = explain(service, info, logs, int(since), error)
        name = f"{NAMES.get(service, 'A part of BawtHub')} ({service})"
        if problem:
            failed.append((problem[0], f"{name} did not start: {problem[1]}"))
        elif (state.get("Health") or {}).get("Status") == "starting":
            starting.append(("starting", f"{name} had not finished starting."))
        else:
            continue
        details.append(
            f"bootstrap: {service} did not become healthy. Its last log lines from this run:"
        )
        details += [f"  {line}" for line in logs[-15:]] or ["  (none)"]

    if not failed and error:
        failed = [(kind_of(error), f"Docker could not start BawtHub: {error}")]
    shown = failed or starting
    # Details first: the reason is then also the last thing in the log file.
    for line in details:
        print(line, file=sys.stderr)
    for _, text in shown:
        print(f"bootstrap: @failed {text}", file=sys.stderr)
    if shown:
        kinds = {kind for kind, _ in shown}
        advice = next(text for kind, text in NEXT.items() if kind in kinds)
        print(f"bootstrap: @failed-next {advice}", file=sys.stderr)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2], sys.argv[3:])
