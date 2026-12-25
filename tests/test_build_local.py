"""deploy/build-local.sh: the image tag must describe exactly what was built.

A fake `docker` captures the build context tar from stdin, so these tests run
without a Docker daemon (TASK-1292).
"""

import os
import re
import subprocess
import tarfile
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "deploy" / "build-local.sh"

FAKE_DOCKER = """#!/usr/bin/env python3
import os, sys
args = sys.argv[1:]
if args[:1] == ["build"] and args[-1] == "-":
    n = int(open(os.environ["FAKE_DOCKER_COUNTER"]).read() or 0) + 1
    open(os.environ["FAKE_DOCKER_COUNTER"], "w").write(str(n))
    with open(os.path.join(os.environ["FAKE_DOCKER_OUT"], f"ctx{n}.tar"), "wb") as fh:
        fh.write(sys.stdin.buffer.read())
    with open(os.path.join(os.environ["FAKE_DOCKER_OUT"], f"argv{n}.txt"), "w") as fh:
        fh.write("\\n".join(args))
elif args[:2] == ["image", "inspect"]:
    print(os.environ.get("FAKE_WORKER_IMAGE_ID", "sha256:" + "1" * 64))
sys.exit(0)
"""


def _git(repo: Path, *args: str) -> None:
    subprocess.run(["git", "-C", str(repo), *args], check=True, capture_output=True)


class BuildLocalWorktreeTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.repo = self.tmp / "bawthub"
        front = self.repo / "frontend"
        (front / "public").mkdir(parents=True)
        (front / "Dockerfile.vite").write_text("FROM scratch\nCOPY . /app\n")
        (front / "app.ts").write_text("export const v = 1;\n")
        (front / "gone.ts").write_text("deleted later\n")
        (self.repo / ".gitignore").write_text(
            "frontend/public/model-names.json\n.env*\n"
        )
        _git(self.repo, "init", "-q", "-b", "main")
        _git(self.repo, "add", "-A")
        _git(
            self.repo,
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@t",
            "commit",
            "-q",
            "-m",
            "init",
        )
        bindir = self.tmp / "bin"
        bindir.mkdir()
        (bindir / "docker").write_text(FAKE_DOCKER)
        (bindir / "docker").chmod(0o755)
        self.out = self.tmp / "out"
        self.out.mkdir()
        counter = self.tmp / "counter"
        counter.write_text("0")
        self.env = {
            **os.environ,
            "PATH": f"{bindir}:{os.environ['PATH']}",
            "BAWTHUB_DIR": str(self.repo),
            "FAKE_DOCKER_OUT": str(self.out),
            "FAKE_DOCKER_COUNTER": str(counter),
        }
        self.builds = 0

    def build(self, *args: str) -> tuple[str, set[str]]:
        result = subprocess.run(
            ["bash", str(SCRIPT), "--only", "frontend", *args],
            capture_output=True,
            text=True,
            env=self.env,
            timeout=60,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        match = re.search(r"^TENANT_FRONTEND_IMAGE_REF=(\S+)$", result.stdout, re.M)
        assert match is not None, result.stdout
        self.builds += 1
        with tarfile.open(self.out / f"ctx{self.builds}.tar") as tar:
            names = {m.name.removeprefix("./") for m in tar.getmembers()}
        return match.group(1), names

    def test_clean_worktree_builds_committed_tree_with_plain_sha_tag(self):
        (self.repo / "frontend/public/model-names.json").write_text("{}")
        ref, names = self.build("--worktree")
        self.assertRegex(ref, r"^localhost/bawthub/frontend:[0-9a-f]{12}$")
        self.assertNotIn("public/model-names.json", names)

    def test_ignored_files_never_enter_the_worktree_context(self):
        (self.repo / "frontend/app.ts").write_text("export const v = 2;\n")
        (self.repo / "frontend/public/model-names.json").write_text('{"a":1}')
        (self.repo / "frontend/.env.production").write_text("VITE_X=1\n")
        (self.repo / "frontend/gone.ts").unlink()
        (self.repo / "frontend/new.ts").write_text("untracked, not ignored\n")
        ref, names = self.build("--worktree")
        self.assertRegex(
            ref, r"^localhost/bawthub/frontend:[0-9a-f]{12}-dirty-[0-9a-f]{12}$"
        )
        self.assertIn("app.ts", names)
        self.assertIn("new.ts", names)
        self.assertNotIn("public/model-names.json", names)
        self.assertNotIn(".env.production", names)
        self.assertNotIn("gone.ts", names)

    def test_dirty_tag_tracks_every_built_byte_and_only_those(self):
        (self.repo / "frontend/app.ts").write_text("export const v = 2;\n")
        first, _ = self.build("--worktree")
        # Ignored-file churn is not a build input: same tag.
        (self.repo / "frontend/public/model-names.json").write_text('{"b":2}')
        second, _ = self.build("--worktree")
        self.assertEqual(first, second)
        # Any change to a built file moves the tag, including untracked ones.
        (self.repo / "frontend/new.ts").write_text("x\n")
        third, _ = self.build("--worktree")
        self.assertNotEqual(second, third)
        (self.repo / "frontend/new.ts").write_text("y\n")
        fourth, _ = self.build("--worktree")
        self.assertNotEqual(third, fourth)

    def test_committed_build_ignores_uncommitted_files(self):
        (self.repo / "frontend/app.ts").write_text("export const v = 2;\n")
        (self.repo / "frontend/new.ts").write_text("x\n")
        ref, names = self.build()
        self.assertRegex(ref, r"^localhost/bawthub/frontend:[0-9a-f]{12}$")
        self.assertNotIn("new.ts", names)

    def test_image_is_told_the_full_commit_it_was_built_from(self):
        head = subprocess.run(
            ["git", "-C", str(self.repo), "rev-parse", "HEAD"],
            check=True,
            capture_output=True,
            text=True,
        ).stdout.strip()
        (self.repo / "frontend/app.ts").write_text("export const v = 2;\n")
        self.build()
        self.build("--worktree")
        for n in (1, 2):
            argv = (self.out / f"argv{n}.txt").read_text().splitlines()
            self.assertIn(f"SOURCE_SHA={head}", argv)


class BuildLocalBridgeTests(unittest.TestCase):
    """--only bridge builds llm-bawt's Dockerfile.agent-bridge (TASK-1293)."""

    def setUp(self):
        self.tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.llm = self.tmp / "llm-bawt"
        self.llm.mkdir()
        (self.llm / "Dockerfile.agent-bridge").write_text("FROM scratch\n")
        (self.llm / "Dockerfile.app").write_text("FROM scratch\n")
        (self.llm / "docker").mkdir()
        (self.llm / "docker/Dockerfile.ops-worker").write_text("FROM scratch\n")
        (self.llm / "bridge.py").write_text("v = 1\n")
        _git(self.llm, "init", "-q", "-b", "master")
        _git(self.llm, "add", "-A")
        _git(
            self.llm,
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@t",
            "commit",
            "-q",
            "-m",
            "i",
        )
        self.sha = subprocess.run(
            ["git", "-C", str(self.llm), "rev-parse", "--short=12", "HEAD"],
            check=True,
            capture_output=True,
            text=True,
        ).stdout.strip()
        bindir = self.tmp / "bin"
        bindir.mkdir()
        (bindir / "docker").write_text(FAKE_DOCKER)
        (bindir / "docker").chmod(0o755)
        self.out = self.tmp / "out"
        self.out.mkdir()
        (self.tmp / "counter").write_text("0")
        self.env = {
            **os.environ,
            "PATH": f"{bindir}:{os.environ['PATH']}",
            "LLM_BAWT_DIR": str(self.llm),
            "FAKE_DOCKER_OUT": str(self.out),
            "FAKE_DOCKER_COUNTER": str(self.tmp / "counter"),
        }

    def test_bridge_ref_dockerfile_and_tenant_safe_vault_default(self):
        result = subprocess.run(
            ["bash", str(SCRIPT), "--only", "bridge"],
            capture_output=True,
            text=True,
            env=self.env,
            timeout=60,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        image = f"localhost/bawthub/agent-bridge:{self.sha}"
        self.assertIn(f"AGENT_BRIDGE_IMAGE_REF={image}", result.stdout.splitlines())
        self.assertNotIn("APP_IMAGE_REF=", result.stdout)
        argv = (self.out / "argv1.txt").read_text().splitlines()
        self.assertEqual(argv[argv.index("-f") + 1], "Dockerfile.agent-bridge")
        self.assertEqual(argv[argv.index("-t") + 1], image)
        # The image default points at the operator's own vault; tenants get
        # Bitwarden's public server instead.
        self.assertIn("BW_SERVER_URL=https://vault.bitwarden.com", argv)
        with tarfile.open(self.out / "ctx1.tar") as tar:
            self.assertIn("bridge.py", {m.name for m in tar.getmembers()})

    def test_ops_worker_uses_pinned_base_and_emits_local_image_id(self):
        (self.llm / "untracked.txt").write_text("must not enter the build context\n")
        result = subprocess.run(
            ["bash", str(SCRIPT), "--only", "ops-worker", "--app-ref", self.sha],
            capture_output=True,
            text=True,
            env=self.env,
            timeout=60,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(
            "OPS_WORKER_IMAGE_REF=sha256:" + "1" * 64, result.stdout.splitlines()
        )
        argv = (self.out / "argv1.txt").read_text().splitlines()
        self.assertEqual(argv[argv.index("-f") + 1], "docker/Dockerfile.ops-worker")
        self.assertEqual(
            argv[argv.index("-t") + 1], f"localhost/bawthub/ops-worker:{self.sha}"
        )
        self.assertRegex(
            "\n".join(argv), r"OPS_PYTHON_BASE=python:3\.12-slim@sha256:[0-9a-f]{64}\n"
        )
        with tarfile.open(self.out / "ctx1.tar") as tar:
            self.assertIn("docker/Dockerfile.ops-worker", tar.getnames())
            self.assertNotIn("untracked.txt", tar.getnames())

    def test_ops_worker_refuses_an_invalid_image_id(self):
        result = subprocess.run(
            ["bash", str(SCRIPT), "--only", "ops-worker"],
            capture_output=True,
            text=True,
            env={**self.env, "FAKE_WORKER_IMAGE_ID": "unexpected"},
            timeout=60,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("did not return a valid Ops worker image ID", result.stderr)
        self.assertNotIn("OPS_WORKER_IMAGE_REF=", result.stdout)

    def _app_dockerfile(self, *flags: str) -> str:
        result = subprocess.run(
            ["bash", str(SCRIPT), "--only", "app", *flags],
            capture_output=True,
            text=True,
            env=self.env,
            timeout=60,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        n = (self.tmp / "counter").read_text().strip()
        argv = (self.out / f"argv{n}.txt").read_text().splitlines()
        dockerfile = argv[argv.index("-f") + 1]
        # The chosen file must be in the context docker actually receives.
        with tarfile.open(self.out / f"ctx{n}.tar") as tar:
            names = {m.name.removeprefix("./") for m in tar.getmembers()}
        self.assertIn(dockerfile, names)
        return dockerfile

    def test_app_uses_the_renamed_dockerfile_and_older_refs_keep_the_old_name(self):
        """TASK-1815: Dockerfile.app became Dockerfile.app-cpu."""
        self.assertEqual(self._app_dockerfile(), "Dockerfile.app")
        _git(self.llm, "mv", "Dockerfile.app", "Dockerfile.app-cpu")
        # A rename in the working tree only counts for a --worktree build.
        self.assertEqual(self._app_dockerfile(), "Dockerfile.app")
        self.assertEqual(self._app_dockerfile("--worktree"), "Dockerfile.app-cpu")
        _git(
            self.llm,
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@t",
            "commit",
            "-q",
            "-m",
            "rename",
        )
        self.assertEqual(self._app_dockerfile(), "Dockerfile.app-cpu")
        self.assertEqual(self._app_dockerfile("--worktree"), "Dockerfile.app-cpu")
        # Codex r1: renamed back but uncommitted; a --worktree build ships the
        # working tree, so it must use the old name, a committed build the new.
        _git(self.llm, "mv", "Dockerfile.app-cpu", "Dockerfile.app")
        self.assertEqual(self._app_dockerfile("--worktree"), "Dockerfile.app")
        self.assertEqual(self._app_dockerfile(), "Dockerfile.app-cpu")

    def test_only_rejects_unknown_component(self):
        result = subprocess.run(
            ["bash", str(SCRIPT), "--only", "codex"],
            capture_output=True,
            text=True,
            env=self.env,
            timeout=60,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(
            "--only must be app, frontend, bridge, embed, docconv or ops-worker",
            result.stderr,
        )


if __name__ == "__main__":
    unittest.main()
