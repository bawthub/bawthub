"""Which failed pulls the installer tries again (TASK-3302, TASK-3985)."""

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "deploy/pull_progress.py"

# Fails like Docker Desktop over SSH while config.json names a creds store;
# succeeds once DOCKER_CONFIG points at a config without one.
FAKE_DOCKER = """#!/bin/sh
cfg="${DOCKER_CONFIG:-$HOME/.docker}/config.json"
echo "$*" >> "$CALLS"
case "$1" in
  pull)
    if grep -q credsStore "$cfg" 2>/dev/null; then
      echo "error getting credentials - err: exit status 1, out: keychain cannot be accessed"
      exit 1
    fi
    if [ -n "$DROPS" ]; then
      [ "$(grep -c ^pull "$CALLS")" -le "$DROPS" ] || { echo done; exit 0; }
      echo "failed to extract layer: Unavailable: error reading from server: EOF"
      exit 1
    fi
    [ -L "$DOCKER_CONFIG/contexts" ] || { echo "contexts missing"; exit 1; }
    grep -q '"currentContext": "desktop-linux"' "$cfg" || { echo "context lost"; exit 1; }
    echo "done"; exit 0 ;;
  *) exit 1 ;;
esac
"""


class PullRetryTest(unittest.TestCase):
    def run_pull(self, config: dict, drops: str = ""):
        holder = tempfile.TemporaryDirectory()
        self.addCleanup(holder.cleanup)
        tmp = Path(holder.name)
        home = tmp / "home"
        (home / ".docker/contexts").mkdir(parents=True)
        (home / ".docker/config.json").write_text(json.dumps(config))
        bin_dir = tmp / "bin"
        bin_dir.mkdir()
        docker = bin_dir / "docker"
        docker.write_text(FAKE_DOCKER)
        docker.chmod(0o755)
        env = {
            **os.environ,
            "HOME": str(home),
            "PATH": f"{bin_dir}:{os.environ['PATH']}",
            "CALLS": str(tmp / "calls"),
            "DROPS": drops,
            "BAWTHUB_PULL_RETRY_WAITS": "0 0 0",
            "BAWTHUB_PROGRESS_INTERVAL": "1",
        }
        env.pop("DOCKER_CONFIG", None)
        result = subprocess.run(
            [sys.executable, str(SCRIPT), "ghcr.io/example/app:1"],
            env=env,
            capture_output=True,
            text=True,
            timeout=60,
        )
        pulls = [
            c for c in (tmp / "calls").read_text().splitlines() if c.startswith("pull")
        ]
        return result, pulls

    def test_unreadable_login_retries_without_it_and_keeps_the_context(self):
        result, pulls = self.run_pull(
            {
                "credsStore": "osxkeychain",
                "currentContext": "desktop-linux",
                "auths": {"ghcr.io": {}},
            }
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(len(pulls), 2)
        self.assertIn("retrying without it", result.stderr)
        self.assertNotIn("Run the installer in a Terminal", result.stderr)

    def test_an_interrupted_download_is_resumed(self):
        # containerd restarting mid-pull must not cost an install its voice.
        result, pulls = self.run_pull({}, drops="2")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(len(pulls), 3)
        self.assertIn("was interrupted; trying again", result.stderr)

    def test_a_connection_that_stays_down_gives_up(self):
        result, pulls = self.run_pull({}, drops="99")
        self.assertEqual(result.returncode, 1)
        self.assertEqual(len(pulls), 4)

    def test_other_failures_do_not_retry(self):
        result, pulls = self.run_pull({"currentContext": "other"})
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(len(pulls), 1)


if __name__ == "__main__":
    unittest.main()
