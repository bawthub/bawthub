"""deploy/update-runner.sh (TASK-2924): the host side of Settings › Updates.

Stubs stand in for the network (curl serves a fixture release folder), Docker
(the installed frontend image's version label) and the installed release's
signature check, so each outcome is checked without a real install.
"""

import json
import os
import subprocess
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RUNNER = ROOT / "deploy" / "update-runner.sh"
FRONTEND_REF = "ghcr.io/example/frontend@sha256:" + "a" * 64

STUB_CURL = """#!/usr/bin/env bash
# Serves $STUB_RELEASE/<file> for .../download/v<version>/<file>; logs the URL.
out=""; url=""
while [[ $# -gt 0 ]]; do
  case "$1" in -o) out="$2"; shift 2 ;; --proto|--retry) shift 2 ;; -*) shift ;; *) url="$1"; shift ;; esac
done
echo "$url" >> "$STUB_LOG"
[[ "${STUB_CURL_FAIL:-0}" == 1 ]] && exit 22
cp "$STUB_RELEASE/${url##*/}" "$out" 2>/dev/null || exit 22
"""

STUB_DOCKER = """#!/usr/bin/env bash
# docker image inspect --format ... <ref>: the installed version label.
[[ "$1 $2" == "image inspect" && "${@: -1}" == "$STUB_FRONTEND_REF" ]] || exit 1
echo "$STUB_INSTALLED"
"""

# The installed release's installer: only its release-verify block is used.
INSTALLED_INSTALLER = """#!/usr/bin/env bash
echo "the runner must never run the installed installer" >&2; exit 99
# >>> release-verify
release_verify() {
  echo "verify $1 $2" >> "$STUB_LOG"
  [[ "${STUB_VERIFY_FAIL:-0}" == 1 ]] && { echo "install.sh is not signed"; return 1; }
  [[ -f "$1/release.sigstore.json" ]]
}
# <<< release-verify
"""

RELEASE_INSTALLER = """#!/usr/bin/env bash
RELEASE_SIGNER="bawthub/bawthub"
RELEASE_TAG="v{version}"
here="$(cd "$(dirname "${{BASH_SOURCE[0]}}")" && pwd)"
echo "release installer args: $*"
echo "installer dir: $BAWTHUB_DIR"
echo "manifest: $TENANT_ENV"
[[ -f "$here/source.tar" && -f "$here/SHA256SUMS" ]] && echo "release files beside it"
if [[ -n "${{STUB_RECEIPT:-}}" ]]; then
  mkdir -p "$BAWTHUB_DIR/deploy/.update"
  printf '%s\\n' "$STUB_RECEIPT" > "$BAWTHUB_DIR/deploy/.update/receipt-1.json"
fi
exit "${{STUB_RC:-0}}"
"""


class RunnerHarness(unittest.TestCase):
    def setUp(self):
        self._tmpdir = tempfile.TemporaryDirectory(prefix="update-runner-test-")
        self.tmp = Path(self._tmpdir.name)
        self.install = self.tmp / "install"
        (self.install / "deploy").mkdir(parents=True)
        (self.install / ".bawthub-source").write_text("release\n")
        (self.install / "deploy/install.sh").write_text(INSTALLED_INSTALLER)
        self.manifest = self.install / "deploy/tenant.env"
        self.manifest.write_text(
            f"MODE=prod\nTENANT_FRONTEND_IMAGE_REF={FRONTEND_REF}\n"
        )
        self.state = self.tmp / "state"
        for sub in ("spool/incoming", "spool/requests", "public"):
            (self.state / sub).mkdir(parents=True)
        self.release = self.tmp / "release"
        self.make_release("0.1.161")
        bin_dir = self.tmp / "bin"
        bin_dir.mkdir()
        for name, body in (("curl", STUB_CURL), ("docker", STUB_DOCKER)):
            (bin_dir / name).write_text(body)
            (bin_dir / name).chmod(0o755)
        self.stub_log = self.tmp / "stub.log"
        self.env = {
            **os.environ,
            "PATH": f"{bin_dir}:{os.environ['PATH']}",
            "STUB_LOG": str(self.stub_log),
            "STUB_RELEASE": str(self.release),
            "STUB_FRONTEND_REF": FRONTEND_REF,
            "STUB_INSTALLED": "0.1.160",
            "TMPDIR": str(self.tmp),
        }

    def tearDown(self):
        self._tmpdir.cleanup()

    def make_release(self, version: str):
        self.release.mkdir(exist_ok=True)
        (self.release / "install.sh").write_text(
            RELEASE_INSTALLER.format(version=version)
        )
        for f in (
            "release.txt",
            "source.tar",
            "published-pins",
            "release.sigstore.json",
        ):
            (self.release / f).write_text(f"{f}\n")
        (self.release / "SHA256SUMS").write_text("0" * 64 + "  install.sh\n")

    def request(self, body: str, name: str = "1-req"):
        (self.state / "spool/requests" / name).write_text(body)

    def run_runner(self, **env: str):
        return subprocess.run(
            [
                "bash",
                str(RUNNER),
                str(self.install),
                str(self.state),
                str(self.manifest),
            ],
            env={**self.env, **env},
            capture_output=True,
            text=True,
            timeout=30,
        )

    def status(self):
        return json.loads((self.state / "public/status.json").read_text())

    def log(self):
        return (self.state / "update.log").read_text()

    def urls(self):
        return (
            [u for u in self.stub_log.read_text().splitlines() if u.startswith("http")]
            if self.stub_log.exists()
            else []
        )


class UpdateRunnerTest(RunnerHarness):
    def test_success_verifies_then_runs_that_releases_installer(self):
        self.request("0.1.161\n")
        self.assertEqual(self.run_runner().returncode, 0)
        status = self.status()
        self.assertEqual(status["schema"], "bawthub.update-runner/v1")
        self.assertEqual(status["state"], "updated", self.log())
        self.assertEqual(status["version"], "0.1.161")
        self.assertEqual(status["exit_code"], 0)
        self.assertTrue(status["finished_at"])
        base = "https://github.com/bawthub/bawthub/releases/download/v0.1.161/"
        self.assertIn(base + "install.sh", self.urls())
        self.assertIn(base + "release.sigstore.json", self.urls())
        self.assertIn("verify ", self.stub_log.read_text())
        self.assertIn("bawthub/bawthub", self.stub_log.read_text())
        log = self.log()
        self.assertIn("from 0.1.160 to 0.1.161", log)
        self.assertIn("release installer args: update", log)
        self.assertIn("release files beside it", log)
        self.assertIn(f"installer dir: {self.install}", log)
        self.assertIn(f"manifest: {self.manifest}", log)
        self.assertNotIn("never run the installed installer", log)
        self.assertEqual(list((self.state / "spool/requests").iterdir()), [])
        self.assertFalse((self.state / ".running").exists())
        # The downloaded release is not left behind.
        self.assertEqual(list(self.tmp.glob("bawthub-release.*")), [])

    def test_a_mac_is_held_awake_before_the_release_downloads(self):
        bin_dir = self.tmp / "bin"
        held = self.tmp / "held"
        for name, body in (
            ("uname", "#!/bin/sh\necho Darwin\n"),
            (
                "caffeinate",
                f'#!/bin/sh\necho "$*" > "{held}.tmp"; mv "{held}.tmp" "{held}"\n',
            ),
            # The download waits for the hold, and fails if it never comes.
            (
                "curl",
                "#!/usr/bin/env bash\n"
                f'for _ in $(seq 100); do [[ -f "{held}" ]] && break; sleep 0.05; done\n'
                f'[[ -f "{held}" ]] || exit 22\n' + STUB_CURL.split("\n", 1)[1],
            ),
        ):
            (bin_dir / name).write_text(body)
            (bin_dir / name).chmod(0o755)
        self.request("0.1.161")
        self.run_runner()
        self.assertEqual(self.status()["state"], "updated", self.log())
        self.assertRegex(held.read_text(), r"\A-s -i -w [0-9]+\n\Z")

    def test_rollback_is_reported_with_the_receipt(self):
        receipt = {"schema": "bawthub.tenant-update/v1", "outcome": "update_failed"}
        self.request("v0.1.161")
        # An older receipt (an earlier update) is never reported for this run.
        old = self.install / "deploy/.update/receipt-0.json"
        old.parent.mkdir(parents=True)
        old.write_text('{"outcome":"old"}\n')
        os.utime(old, (time.time() - 3600, time.time() - 3600))
        self.run_runner(STUB_RC="3", STUB_RECEIPT=json.dumps(receipt))
        status = self.status()
        self.assertEqual(status["state"], "rolled_back")
        self.assertEqual(status["exit_code"], 3)
        self.assertEqual(status["receipt"], receipt)
        self.assertIn("went back", status["message"])

    def test_unsigned_or_mismatched_release_never_runs(self):
        self.request("0.1.161")
        self.run_runner(STUB_VERIFY_FAIL="1")
        self.assertEqual(self.status()["state"], "failed")
        self.assertIn("could not be verified", self.status()["message"])
        self.assertNotIn("release installer", self.log())
        # A signed installer from another release (a moved tag) is refused too.
        self.make_release("0.1.159")
        self.request("0.1.161")
        self.run_runner()
        self.assertEqual(self.status()["state"], "failed")
        self.assertIn("not the 0.1.161 release", self.status()["message"])
        self.assertNotIn("release installer", self.log())
        self.assertEqual(list(self.tmp.glob("bawthub-release.*")), [])

    def test_download_and_install_failures(self):
        self.request("0.1.161")
        self.run_runner(STUB_CURL_FAIL="1")
        self.assertEqual(self.status()["state"], "failed")
        self.assertIn("could not be downloaded", self.status()["message"])
        self.request("0.1.161")
        self.run_runner(STUB_RC="7")
        self.assertEqual(self.status()["state"], "failed")
        self.assertEqual(self.status()["exit_code"], 7)
        self.assertIsNone(self.status()["receipt"])

    def test_only_a_newer_release_than_the_installed_one(self):
        for body, installed in (
            ("0.1.160", "0.1.160"),  # same
            ("0.1.159", "0.1.160"),  # older
            ("0.1.161-rc.1", "0.1.161"),  # a preview of the installed release
            ("0.1.161", "dev"),  # installed version unknown
            ("0.1.161", ""),  # no image label
        ):
            self.request(body)
            self.run_runner(STUB_INSTALLED=installed)
            self.assertEqual(self.status()["state"], "refused", (body, installed))
        self.assertEqual(self.urls(), [])
        self.make_release("0.1.161-rc.2")
        self.request("0.1.161-rc.2")
        self.run_runner(STUB_INSTALLED="0.1.161-rc.1")
        self.assertEqual(self.status()["state"], "updated", self.log())

    def test_anything_but_a_version_is_refused_and_never_run(self):
        for body in ["latest", "0.1.161; touch /tmp/pwned", "$(id)", "../../x", ""]:
            self.request(body)
            self.run_runner()
            self.assertEqual(self.status()["state"], "refused", body)
            self.assertEqual(list((self.state / "spool/requests").iterdir()), [])
        self.assertEqual(self.urls(), [])

    def test_leftovers_never_keep_the_trigger_busy(self):
        requests = self.state / "spool/requests"
        (requests / ".half-written").write_text("0.1.161")
        (requests / "a-dir").mkdir()
        (requests / "a-link").symlink_to(self.install / "deploy/install.sh")
        old = self.state / "spool/incoming/abandoned"
        old.write_text("0.1.161")
        os.utime(old, (time.time() - 3600, time.time() - 3600))
        fresh = self.state / "spool/incoming/writing-now"
        fresh.write_text("0.1.161")
        self.run_runner()
        self.assertEqual(list(requests.iterdir()), [])
        self.assertEqual(
            [p.name for p in (self.state / "spool/incoming").iterdir()], ["writing-now"]
        )
        self.assertTrue((self.install / "deploy/install.sh").exists())
        self.assertFalse((self.state / "public/status.json").exists())

    def test_one_request_per_run_oldest_first_and_live_lock_respected(self):
        self.request("0.1.161", "1-a")
        self.request("0.1.161", "2-b")
        self.run_runner()
        self.assertEqual(self.status()["state"], "updated")
        self.assertEqual(
            [p.name for p in (self.state / "spool/requests").iterdir()], ["2-b"]
        )
        # A live run holds the lock: a second start leaves the request queued.
        lock = self.state / ".running"
        lock.mkdir()
        (lock / "pid").write_text(str(os.getpid()))
        self.run_runner()
        self.assertEqual(
            [p.name for p in (self.state / "spool/requests").iterdir()], ["2-b"]
        )
        # A lock left by a dead process does not wedge updates.
        (lock / "pid").write_text("999999")
        self.run_runner()
        self.assertEqual(list((self.state / "spool/requests").iterdir()), [])
        self.assertFalse(lock.exists())

    def test_git_checkouts_are_refused(self):
        (self.install / ".bawthub-source").unlink()
        (self.install / ".git").mkdir()
        self.request("0.1.161")
        self.run_runner()
        self.assertEqual(self.status()["state"], "refused")
        self.assertIn("Git checkout", self.status()["message"])
        self.assertEqual(self.urls(), [])


# The installed installer, run for a rename with `configure --name`.
RENAME_INSTALLER = """#!/usr/bin/env bash
echo "installed installer args: $*"
echo "noninteractive: $BAWTHUB_NONINTERACTIVE"
if [[ "${STUB_RC:-0}" != 0 ]]; then
  echo "managed HTTPS: $3 is already taken. Choose another name." >&2
  exit "$STUB_RC"
fi
printf 'HTTPS_DOMAIN=%s.names.example.test\\nHTTPS_PORT=8443\\n' "$3" >> "$TENANT_ENV"
"""


class RenameRequestTest(RunnerHarness):
    def setUp(self):
        super().setUp()
        (self.install / "deploy/install.sh").write_text(RENAME_INSTALLER)

    def test_rename_runs_the_installed_configure_and_reports_the_address(self):
        self.request("rename hub\n")
        self.run_runner()
        status = self.status()
        self.assertEqual(status["state"], "renamed")
        self.assertEqual(status["action"], "rename")
        self.assertEqual(status["name"], "https://hub.names.example.test:8443")
        self.assertIn("installed installer args: configure --name hub", self.log())
        self.assertIn("noninteractive: 1", self.log())
        self.assertEqual(self.urls(), [])

    def test_a_refused_name_reports_the_installers_reason(self):
        self.request("rename hub")
        self.run_runner(STUB_RC="1")
        status = self.status()
        self.assertEqual(status["state"], "failed")
        self.assertEqual(
            status["message"], "hub is already taken. Choose another name."
        )
        self.assertEqual(status["name"], "")

    def test_only_a_plain_label_is_accepted(self):
        for body in [
            "rename Hub",
            "rename hub; id",
            "rename ../x",
            "rename i-hub",
            "rename a--b",
            "rename",
        ]:
            self.request(body)
            self.run_runner()
            self.assertEqual(self.status()["state"], "refused", body)
        self.assertNotIn(
            "installed installer args",
            (self.state / "update.log").read_text()
            if (self.state / "update.log").exists()
            else "",
        )


if __name__ == "__main__":
    unittest.main()
