#!/usr/bin/env python3
"""TASK-1275: prove worktree portability across two aliases of a shared mount.

Creates and deletes only a disposable Git repository under --local-root. It does
not register a workspace or change the real repository's format/configuration.
A failure is a hard gate: never activate a real worktree on an untested method.
"""

from __future__ import annotations

import argparse
import os
import shlex
import subprocess
import tempfile
from pathlib import Path


def git(cwd: Path, *args: str) -> str:
    return subprocess.check_output(["git", "-C", str(cwd), *args], text=True).strip()


def peer_git(host: str, cwd: Path, *args: str) -> str:
    # ssh passes a command string to the remote shell; quote EACH argument.
    command = " ".join(shlex.quote(part) for part in ("git", "-C", str(cwd), *args))
    return subprocess.check_output(["ssh", "-T", host, command], text=True).strip()


def repo_format(repo: Path) -> str:
    result = subprocess.run(
        [
            "git",
            "-C",
            str(repo),
            "config",
            "--local",
            "--get-regexp",
            r"^(core\.repositoryformatversion|extensions\.)",
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    if result.returncode not in (0, 1):
        raise RuntimeError(result.stderr.strip())
    return result.stdout


def probe(local_root: Path, peer_root: Path, peer_host: str, method: str) -> None:
    if (
        not local_root.is_dir()
        or local_root.is_symlink()
        or not peer_root.is_absolute()
    ):
        raise ValueError("supply an existing local root and an absolute peer root")
    with tempfile.TemporaryDirectory(
        prefix=".workspace-portability-", dir=local_root
    ) as temp:
        fixture = Path(temp)
        canonical = fixture / "canonical"
        workspace = fixture / "workspace"
        canonical.mkdir()
        git(canonical, "init", "-b", "master")
        git(
            canonical,
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=fixture@example.invalid",
            "commit",
            "--allow-empty",
            "-m",
            "fixture",
        )
        baseline = repo_format(canonical)
        head = git(canonical, "rev-parse", "HEAD")
        peer_fixture = peer_root / fixture.name
        if method == "extension":
            # Only a disposable repo can enable this extension until every Git
            # client understands it. Older Git rejects even the main checkout.
            peer_git(
                peer_host,
                peer_fixture / "canonical",
                "worktree",
                "add",
                "--relative-paths",
                "-b",
                "fixture-checkpoint",
                str(peer_fixture / "workspace"),
                "HEAD",
            )
            if (
                peer_git(
                    peer_host,
                    peer_fixture / "canonical",
                    "config",
                    "--local",
                    "--get",
                    "extensions.relativeworktrees",
                )
                != "true"
            ):
                raise AssertionError(
                    "peer did not enable the expected fixture extension"
                )
            print(
                "peer fixture enables relativeworktrees; verifying local Git compatibility",
                flush=True,
            )
        else:
            git(
                canonical,
                "-c",
                "worktree.useRelativePaths=false",
                "worktree",
                "add",
                "-b",
                "fixture-checkpoint",
                str(workspace),
                "HEAD",
            )
            if repo_format(canonical) != baseline:
                raise AssertionError(
                    "ordinary worktree add changed shared repository format"
                )
            admin = Path(git(workspace, "rev-parse", "--git-dir")).resolve()
            pointer = workspace / ".git"
            back_pointer = admin / "gitdir"
            if not pointer.is_file() or not back_pointer.is_file():
                raise AssertionError("expected linked worktree pointers")
            # Only per-worktree pointers change; worktree list/prune still must
            # accept them from both views, or this candidate is rejected.
            pointer.write_text(f"gitdir: {os.path.relpath(admin, workspace)}\n")
            back_pointer.write_text(f"{os.path.relpath(pointer, admin)}\n")
        for view, canonical_view, workspace_view in (
            ("peer", peer_fixture / "canonical", peer_fixture / "workspace"),
            ("local", canonical, workspace),
        ):
            run = (
                git
                if view == "local"
                else lambda cwd, *args: peer_git(peer_host, cwd, *args)
            )
            if run(canonical_view, "rev-parse", "HEAD") != head:
                raise AssertionError(f"{view}: canonical HEAD differs")
            if run(workspace_view, "rev-parse", "HEAD") != head:
                raise AssertionError(f"{view}: workspace HEAD differs")
            if run(workspace_view, "branch", "--show-current") != "fixture-checkpoint":
                raise AssertionError(f"{view}: workspace branch differs")
            if run(canonical_view, "status", "--porcelain") or run(
                workspace_view, "status", "--porcelain"
            ):
                raise AssertionError(f"{view}: expected clean worktree")
            listed = run(canonical_view, "worktree", "list", "--porcelain")
            if f"worktree {workspace_view}" not in listed or "prunable" in listed:
                raise AssertionError(
                    f"{view}: registered worktree is missing or prunable; got {listed!r}"
                )
            print(f"{view}: both roots open; linked worktree is registered", flush=True)
        peer_git(peer_host, peer_fixture / "canonical", "worktree", "prune")
        listed = peer_git(
            peer_host, peer_fixture / "canonical", "worktree", "list", "--porcelain"
        )
        if (
            f"worktree {peer_fixture / 'workspace'}" not in listed
            or "prunable" in listed
        ):
            raise AssertionError("peer prune removed or damaged the live worktree")
        if git(workspace, "rev-parse", "HEAD") != head:
            raise AssertionError("peer prune destroyed the worktree")
        if method == "manual" and repo_format(canonical) != baseline:
            raise AssertionError("pointer rewrites changed shared repository format")
        print("safe in disposable fixture; no real repository changed")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--local-root", type=Path, required=True)
    parser.add_argument("--peer-root", type=Path, required=True)
    parser.add_argument("--peer-ssh", required=True)
    parser.add_argument("--method", choices=("manual", "extension"), default="manual")
    args = parser.parse_args()
    probe(args.local_root.resolve(), args.peer_root, args.peer_ssh, args.method)


if __name__ == "__main__":
    main()
