"""Results of the public "Release tests" workflow, from the logs its jobs saved.

    python3 scripts/release_tests_report.py LOGS_DIR REPORT.md NOTES.md

Reads the job results (`NEEDS`, the workflow's `toJSON(needs)`) and each job's
log (LOGS_DIR/<job>/<job>.log). Writes the table for the run's summary, and the
section for the release's notes: NOTES.md holds the current notes on entry and
the same notes with this run's result on exit. Prints each suite's counts as a
GitHub notice too: signed-out visitors see a run's notices, not its summary. A suite passes only if its job
succeeded, its log has a count, and nothing in it failed or was skipped.
"""

from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path
from typing import NamedTuple

SUITES = {
    "frontend": "App and API",
    "database": "App database",
    "browser": "App in a browser",
    "python": "Voice services and installer",
    "backend": "Backend (llm-bawt)",
}
NOT_RUN = (
    "Not run here: code style checks, the Android and Windows apps' own tests, and "
    "tests for parts that aren't in the public source: the iPhone app and our own "
    "release and hosting tools."
)
START, END = "<!-- release-tests -->", "<!-- /release-tests -->"

# The last line of a pytest run: "3 failed, 21 passed, 2 skipped in 4.10s".
PYTEST = re.compile(r"^=* ?(\d+ \w+.*) in [\d.]+s\b", re.M)
# The totals line of run-strict-node-tests.mjs and run-pg-tests.mjs.
NODE = re.compile(r"^run-(?:strict-node|pg)-tests: \d+ files, (\{.*\})$", re.M)
# One line per browser check and width.
BROWSER = re.compile(r"^([✓✗]) ", re.M)


class Counts(NamedTuple):
    passed: int = 0
    failed: int = 0
    skipped: int = 0


def count(log: str) -> Counts:
    passed = failed = skipped = 0
    for line in PYTEST.findall(log):
        found = {word: int(n) for n, word in re.findall(r"(\d+) (\w+)", line)}
        passed += found.get("passed", 0) + found.get("xfailed", 0)
        failed += found.get("failed", 0) + found.get("error", 0)
        failed += found.get("errors", 0) + found.get("xpassed", 0)
        skipped += found.get("skipped", 0) + found.get("deselected", 0)
    for totals in map(json.loads, NODE.findall(log)):
        passed += totals["pass"] or 0
        failed += totals["fail"] or 0
        skipped += totals["skipped"] or 0
    marks = BROWSER.findall(log)
    return Counts(passed + marks.count("✓"), failed + marks.count("✗"), skipped)


def report(needs: dict, logs: dict[str, str], env: dict) -> tuple[str, str, list[str]]:
    """The run summary, the section for the release notes, and the notices."""
    notices = []
    rows, totals, passing = [], Counts(), True
    for job, title in SUITES.items():
        counts = count(logs.get(job, ""))
        result = needs[job]["result"]
        ok = result == "success" and counts.passed > 0
        ok = ok and not counts.failed and not counts.skipped
        word = (
            "Passed"
            if ok
            else "Failed"
            if result == "failure" or counts.failed
            else "Incomplete"
        )
        passing = passing and ok
        totals = Counts(*(a + b for a, b in zip(totals, counts, strict=True)))
        numbers = "{:,} passed, {:,} failed, {:,} skipped".format(*counts)
        notices.append(f"::notice title={title}: {word.lower()}::{numbers}")
        rows.append(
            f"| {title} | {word} | " + " | ".join(f"{n:,}" for n in counts) + " |"
        )
    server = "https://github.com"
    app, backend = env["GITHUB_SHA"], env["LLM_BAWT_SHA"]
    source = (
        f"Source tested: [app {app[:12]}]({server}/{env['GITHUB_REPOSITORY']}/commit/{app})"
        f" and [backend {backend[:12]}]({server}/bawthub/llm-bawt/commit/{backend})."
    )
    verdict = "All passed" if passing else "Not all passed"
    numbers = f"{totals.passed:,} passed, {totals.failed:,} failed, {totals.skipped:,} skipped"
    summary = "\n".join(
        [
            f"## Tests for {env['TAG']}: {verdict.lower()}",
            "",
            f"{numbers}. {source}",
            "",
            "| Tests | Result | Passed | Failed | Skipped |",
            "|---|---|---:|---:|---:|",
            *rows,
            "",
            NOT_RUN,
            "",
        ]
    )
    run = f"{server}/{env['GITHUB_REPOSITORY']}/actions/runs/{env['GITHUB_RUN_ID']}"
    section = (
        f"{START}\n## Tests\n\n{verdict} on this version: {numbers}. "
        f"[See the results]({run}). {source}\n{END}"
    )
    notices.append(f"::notice title=Not run here::{NOT_RUN.split(': ', 1)[1]}")
    return summary, section, notices


def with_section(notes: str, section: str) -> str:
    """`notes` ending with `section`, in place of an earlier run's."""
    kept = re.sub(rf"\s*{re.escape(START)}.*?{re.escape(END)}", "", notes, flags=re.S)
    return f"{kept.rstrip()}\n\n{section}\n"


def main(logs_dir: str, report_path: str, notes_path: str) -> None:
    logs = {
        path.stem: path.read_text(errors="replace")
        for path in Path(logs_dir).glob("*/*.log")
    }
    needs = json.loads(os.environ["NEEDS"])
    summary, section, notices = report(needs, logs, dict(os.environ))
    print("\n".join(notices))
    Path(report_path).write_text(summary)
    notes = Path(notes_path)
    notes.write_text(with_section(notes.read_text(), section))


if __name__ == "__main__":
    main(*sys.argv[1:])
