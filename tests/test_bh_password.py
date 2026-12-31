"""bh reset-password: a locked-out owner sets a new password (TASK-4886)."""

import json
import os
import pty
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DOCKER = r"""#!/usr/bin/env python3
import json, os, sys
home, args = os.environ["FAKE_HOME"], sys.argv[1:]
open(home + "/calls", "a").write(json.dumps(args) + "\n")
if args == ["context", "show"]:
    print("default")
elif args[0] == "ps" and "--all" not in args:
    print(os.environ.get("FAKE_WEB", ""))
elif args[0] == "exec":
    open(home + "/stdin", "w").write(sys.stdin.read())
    print("Password changed.")
    sys.exit(int(os.environ.get("FAKE_EXIT", "0")))
"""


class ResetPasswordTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        (self.home / "bin").mkdir()
        (self.home / "deploy").mkdir()
        docker = self.home / "bin/docker"
        docker.write_text(DOCKER)
        docker.chmod(0o755)
        self.bh = self.home / "deploy/bh"
        shutil.copy(ROOT / "deploy/bh", self.bh)
        (self.home / "deploy/bootstrap.sh").write_text("echo PROJECT=sample\n")
        (self.home / "deploy/tenant.env").write_text("COMPOSE_PROJECT_NAME=sample\n")
        self.env = {
            "PATH": f"{self.home}/bin:{os.environ['PATH']}",
            "HOME": str(self.home),
            "FAKE_HOME": str(self.home),
            "FAKE_WEB": "web1",
        }

    def command(self):
        return ["bash", str(self.bh), "--dir", str(self.home), "reset-password"]

    def run_bh(self, stdin: str, **env: str):
        return subprocess.run(
            self.command(),
            input=stdin,
            env={**self.env, **env},
            capture_output=True,
            text=True,
            timeout=30,
        )

    def calls(self):
        path = self.home / "calls"
        return (
            [json.loads(x) for x in path.read_text().splitlines()]
            if path.exists()
            else []
        )

    def execs(self):
        return [c for c in self.calls() if c[0] == "exec"]

    def test_password_goes_in_on_stdin_and_never_as_an_argument(self):
        done = self.run_bh("new secret pass\n")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual((self.home / "stdin").read_text(), "new secret pass\n")
        self.assertEqual(self.execs()[0][:3], ["exec", "-i", "web1"])
        self.assertNotIn("new secret pass", json.dumps(self.calls()))
        self.assertNotIn("new secret pass", done.stdout + done.stderr)

    def test_a_refusal_inside_the_container_fails_the_command(self):
        self.assertEqual(self.run_bh("whatever-1\n", FAKE_EXIT="1").returncode, 1)

    def test_a_stopped_install_or_no_password_changes_nothing(self):
        stopped = self.run_bh("whatever-1\n", FAKE_WEB="")
        self.assertNotEqual(stopped.returncode, 0)
        self.assertIn("bh start", stopped.stderr)
        self.assertNotEqual(self.run_bh("").returncode, 0)
        self.assertEqual(self.execs(), [])

    def test_the_prompt_hides_typing_and_asks_again_until_both_match(self):
        main, side = pty.openpty()
        proc = subprocess.Popen(
            self.command(),
            stdin=side,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            env=self.env,
        )
        os.close(side)
        os.write(main, b"short\nlong-enough\nlong-enuogh\nlong-enough\nlong-enough\n")
        out = proc.communicate(timeout=30)[0].decode()
        os.close(main)
        self.assertEqual(proc.returncode, 0, out)
        self.assertIn("too short", out)
        self.assertIn("don't match", out)
        self.assertNotIn("long-enough", out)
        self.assertEqual((self.home / "stdin").read_text(), "long-enough\n")


if __name__ == "__main__":
    unittest.main()
