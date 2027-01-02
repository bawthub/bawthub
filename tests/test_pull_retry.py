"""Which failed pulls the installer tries again (TASK-3302, TASK-3985, TASK-5140)."""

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
    if [ -n "$MISSING" ]; then
      [ "$(grep -c ^pull "$CALLS")" -le "$MISSING" ] || { echo done; exit 0; }
      echo "Error response from daemon: failed to resolve reference \\"$2\\": $2: not found"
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
    PINNED = "ghcr.io/example/app@sha256:" + "a" * 64

    def run_pull(
        self,
        config: dict,
        drops: str = "",
        missing: str = "",
        ref: str = "ghcr.io/example/app:1",
        core: str = "",
    ):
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
            "MISSING": missing,
            "BAWTHUB_CORE_IMAGES": core,
            "BAWTHUB_PULL_RETRY_WAITS": "0 0 0",
            "BAWTHUB_PROGRESS_INTERVAL": "1",
        }
        env.pop("DOCKER_CONFIG", None)
        result = subprocess.run(
            [sys.executable, str(SCRIPT), ref],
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

    def test_a_pinned_image_the_registry_briefly_denies_is_tried_again(self):
        result, pulls = self.run_pull(
            {}, missing="1", ref=self.PINNED, core=self.PINNED
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(len(pulls), 2)
        self.assertIn("did not find app; trying again", result.stderr)
        self.assertNotIn("@core-download", result.stderr)

    def test_a_missing_tag_is_not_tried_again(self):
        result, pulls = self.run_pull({}, missing="99")
        self.assertEqual(result.returncode, 1)
        self.assertEqual(len(pulls), 1)

    def test_only_a_main_part_that_stays_missing_is_reported_as_one(self):
        mirrored = "127.0.0.1:5000/bawthub/app@sha256:" + "a" * 64
        for core, reported in (
            (self.PINNED, True),
            (mirrored, True),
            ("ghcr.io/example/other@sha256:" + "b" * 64, False),
        ):
            with self.subTest(core):
                result, pulls = self.run_pull(
                    {}, missing="99", ref=self.PINNED, core=core
                )
                self.assertEqual(result.returncode, 1)
                self.assertEqual(len(pulls), 4)
                found = "bootstrap: @core-download app\n" in result.stderr
                self.assertEqual(found, reported, result.stderr)
                self.assertEqual("bootstrap: @failed " in result.stderr, reported)
        # The reason is Docker's own, without the long digest.
        result, _ = self.run_pull({}, missing="99", ref=self.PINNED, core=self.PINNED)
        line = next(x for x in result.stderr.splitlines() if "@failed " in x)
        self.assertIn("(app) could not be downloaded: failed to resolve", line)
        self.assertIn("not found", line)
        self.assertNotIn("sha256", line)

    def test_core_images_are_what_stays_with_voice_and_tools_off(self):
        services = {
            "app": {"image": "app-image"},
            "house-h1": {"image": "bridge-image"},
            "inspection-renderer": {"image": "browser-image"},
            "playwright-mcp": {"image": "browser-image"},
            "voice-backend": {"image": "voice-image"},
            "crawl4ai": {"image": "reader-image"},
            "https-edge": {"image": "edge-image"},
            "built-here": {"build": {}},
        }
        result = subprocess.run(
            [sys.executable, str(SCRIPT), "--core-images"],
            input=json.dumps({"services": services}),
            capture_output=True,
            text=True,
            check=True,
        )
        self.assertEqual(
            result.stdout.split(), ["app-image", "bridge-image", "browser-image"]
        )

    def test_other_failures_do_not_retry(self):
        result, pulls = self.run_pull({"currentContext": "other"})
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(len(pulls), 1)


if __name__ == "__main__":
    unittest.main()
