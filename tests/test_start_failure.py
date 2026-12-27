"""TASK-4405: a failed start names the part, its own reason and the next step."""

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "deploy/start_failure.py"
MISMATCH = (
    "the job image was built from aaaa, this ops service from bbbb; "
    "build both from one commit and repin OPS_WORKER_IMAGE"
)
FAKE_DOCKER = """#!/usr/bin/env python3
import json, os, sys
a, parts = sys.argv[1:], json.loads(os.environ["PARTS"])
if a[0] == "ps": print("\\n".join(parts))
elif a[0] == "inspect":
    print(json.dumps([{"Id": n, "RestartCount": parts[n].get("restarts", 0),
        "State": parts[n]["state"],
        "Config": {"Labels": {"com.docker.compose.service": n}}} for n in a[1:]]))
elif a[0] == "logs":
    since = int(a[a.index("--since") + 1])
    print("\\n".join(text for at, text in parts[a[-1]].get("logs", []) if at >= since))
elif a[0] == "exec":
    if "ops" not in parts[a[1]]: sys.exit(1)
    print(parts[a[1]]["ops"])
"""


BEFORE, DURING = "1970-01-01T00:00:50.123456789Z", "1970-01-01T00:02:00.123456789Z"


def running(health: str) -> dict:
    return {"Status": "running", "ExitCode": 0, "Health": {"Status": health}}


class StartFailureTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.bin = Path(tmp.name)
        docker = self.bin / "docker"
        docker.write_text(FAKE_DOCKER)
        docker.chmod(0o755)

    def explain(self, error: str = "", **parts: dict) -> tuple[list[str], str, str]:
        """(reasons, next step, everything else) for a run that began at 100."""
        parts = {name.replace("_", "-"): part for name, part in parts.items()}
        result = subprocess.run(
            [sys.executable, "-I", str(SCRIPT), "sample", "100", *parts],
            env=dict(
                os.environ,
                PATH=f"{self.bin}:{os.environ['PATH']}",
                PARTS=json.dumps(parts),
                BAWTHUB_START_ERROR=error,
            ),
            text=True,
            capture_output=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        reasons, step, rest = [], "", []
        for line in result.stderr.splitlines():
            if line.startswith("bootstrap: @failed "):
                reasons.append(line.removeprefix("bootstrap: @failed "))
            elif line.startswith("bootstrap: @failed-next "):
                step = line.removeprefix("bootstrap: @failed-next ")
            else:
                rest.append(line)
        return reasons, step, "\n".join(rest)

    def test_a_version_mismatch_is_named_and_not_worth_a_rerun(self):
        reasons, step, _ = self.explain(
            ops_reconciler={"state": running("unhealthy"), "ops": MISMATCH},
            frontend={"state": running("starting")},
            app={"state": running("healthy")},
        )
        (reason,) = reasons  # the web page only waits; it is not to blame
        self.assertIn("The maintenance service (ops-reconciler) did not start", reason)
        self.assertIn("two different BawtHub versions", reason)
        self.assertIn("Running this again won't help", step)
        self.assertNotIn("run the same command again", step.lower())

    def test_a_crash_gives_its_last_error_from_this_run(self):
        state = {"Status": "restarting", "ExitCode": 1}
        reasons, step, details = self.explain(
            app={
                "state": state,
                "logs": [
                    [50, "ValueError: from an earlier run"],
                    [120, "2026-12-26 09:16:01 KeyError: 'DB_HOST'"],
                    [121, "INFO shutting down after error"],
                ],
            }
        )
        self.assertEqual(
            reasons, ["BawtHub's main service (app) did not start: KeyError: 'DB_HOST'"]
        )
        self.assertIn("Run the same command again. If you get the same", step)
        self.assertIn("INFO shutting down", details)
        self.assertNotIn("earlier run", details)

    def test_a_rerun_without_new_lines_does_not_reuse_old_ones(self):
        reasons, _, details = self.explain(
            app={"state": running("unhealthy"), "logs": [[50, "ValueError: old"]]}
        )
        self.assertIn("it is running but does not answer", reasons[0])
        self.assertIn("(none)", details)
        self.assertNotIn("old", details)

    def test_an_earlier_crash_or_stop_is_not_blamed(self):
        error = "Error response from daemon: no such network"
        old = dict(running("starting"), StartedAt=BEFORE, OOMKilled=True)
        for state in (
            dict(running("healthy"), StartedAt=DURING, OOMKilled=True),
            old,
            {"Status": "running", "ExitCode": 0, "StartedAt": BEFORE},
            {"Status": "exited", "ExitCode": 137, "FinishedAt": BEFORE},
        ):
            with self.subTest(state):
                reasons, _, _ = self.explain(
                    error,
                    postgres={"state": state, "restarts": 1},
                    frontend={"state": running("starting")},
                )
                self.assertEqual(reasons, [f"Docker could not start BawtHub: {error}"])

    def test_a_restart_during_this_run_counts(self):
        state = dict(running("starting"), StartedAt=DURING)
        reasons, _, _ = self.explain(app={"state": state, "restarts": 2})
        self.assertIn("(app) did not start: it keeps stopping", reasons[0])

    def test_known_causes_say_what_to_do(self):
        exited = {"Status": "exited", "ExitCode": 1, "FinishedAt": DURING}
        port = "Bind for 0.0.0.0:3000 failed: port is already allocated"
        cases = (
            (
                {"state": dict(exited, OOMKilled=True)},
                "ran out of memory",
                "more memory",
            ),
            (
                {"state": {"Status": "created", "Error": port}},
                "0.0.0.0:3000",
                "uses that port",
            ),
            (
                {
                    "state": exited,
                    "logs": [[100, "write failed: No space left on device"]],
                },
                "No space left",
                "Free up some disk space",
            ),
        )
        for part, reason, step in cases:
            with self.subTest(reason):
                reasons, advice, _ = self.explain(postgres=part)
                self.assertIn(reason, reasons[0])
                self.assertIn(step, advice)

    def test_a_stopped_part_that_cannot_start_again_gives_dockers_error(self):
        # Docker keeps the old stop time and the last health in this state.
        port = (
            "failed to set up container networking: driver failed programming "
            f"external connectivity on endpoint sample-frontend ({'e8' * 32}): "
            "failed to bind host port 0.0.0.0:3000/tcp: address already in use"
        )
        stopped = {
            "Status": "exited",
            "ExitCode": 128,
            "Error": port,
            "FinishedAt": BEFORE,
            "Health": {"Status": "unhealthy"},
        }
        reasons, step, _ = self.explain(
            f"Error response from daemon: {port}", frontend={"state": stopped}
        )
        (reason,) = reasons
        self.assertIn("The web page (frontend) did not start: failed to set", reason)
        self.assertTrue(reason.endswith("0.0.0.0:3000/tcp: address already in use"))
        self.assertIn("uses that port", step)
        # The same state left by an earlier run is not why this one failed.
        other = "Error response from daemon: no such network"
        reasons, _, _ = self.explain(other, frontend={"state": stopped})
        self.assertEqual(reasons, [f"Docker could not start BawtHub: {other}"])

    def test_a_password_in_an_address_is_not_shown(self):
        logs = [[100, "could not connect to postgres://bot:hunter2@db/x"]]
        reasons, _, _ = self.explain(
            app={
                "state": {"Status": "exited", "ExitCode": 1, "FinishedAt": DURING},
                "logs": logs,
            }
        )
        self.assertIn("postgres://db/x", reasons[0])
        self.assertNotIn("hunter2", reasons[0])

    def test_only_waiting_parts_say_so_unless_docker_gave_an_error(self):
        app = {"state": running("starting")}
        reasons, step, _ = self.explain(app=app)
        self.assertIn("had not finished starting", reasons[0])
        self.assertIn("carries on", step)
        reasons, _, _ = self.explain(
            "Error response from daemon: no such network", app=app
        )
        self.assertEqual(
            reasons,
            [
                "Docker could not start BawtHub: Error response from daemon: no such network"
            ],
        )


if __name__ == "__main__":
    unittest.main()
