"""Tests for the public release test report (run: python3 -m pytest scripts)."""

import pytest

from scripts import release_tests_report as rtr

SHA, BACKEND = "a" * 40, "b" * 40
ENV = {
    "GITHUB_REPOSITORY": "o/r",
    "GITHUB_RUN_ID": "7",
    "GITHUB_SHA": SHA,
    "LLM_BAWT_SHA": BACKEND,
    "TAG": "v1.2.3",
}
NODE = 'run-strict-node-tests: 2 files, {"tests":5,"pass":5,"fail":0,"skipped":0}\n'
LOGS = {
    "frontend": NODE,
    "database": NODE + NODE.replace("strict-node", "pg"),
    "browser": "✓ 1440px page-chrome (3s)\n✓ 390px page-chrome (2s)\n",
    "python": "1200 passed, 3 warnings, 7 subtests passed in 61.02s (0:01:01)\n",
    "backend": "== 20 passed in 2.00s ==\n1 warning\n4 passed, 1 xfailed in 1.10s\n",
}


def needs(**results: str):
    return {job: {"result": results.get(job, "success")} for job in rtr.SUITES}


def test_all_suites_passing():
    summary, section, notices = rtr.report(needs(), LOGS, ENV)
    assert "## Tests for v1.2.3: all passed" in summary
    assert "| Backend (llm-bawt) | Passed | 25 | 0 | 0 |" in summary
    assert "| Voice services and installer | Passed | 1,200 | 0 | 0 |" in summary
    # Signed-out visitors see the notes, not the run's summary.
    for text in (summary, section):
        assert f"o/r/commit/{SHA}" in text and f"llm-bawt/commit/{BACKEND}" in text
    assert "All passed on this version: 1,242 passed, 0 failed, 0 skipped." in section
    assert "https://github.com/o/r/actions/runs/7" in section
    assert (
        "::notice title=Backend (llm-bawt): passed::25 passed, 0 failed, 0 skipped"
        in notices
    )


@pytest.mark.parametrize(
    ("result", "log", "row"),
    [
        ("failure", "2 failed, 9 passed, 1 error in 3.0s\n", "Failed | 9 | 3 | 0"),
        ("success", "9 passed, 2 skipped in 3.0s\n", "Incomplete | 9 | 0 | 2"),
        ("success", "9 passed, 2 deselected in 3.0s\n", "Incomplete | 9 | 0 | 2"),
        ("success", "", "Incomplete | 0 | 0 | 0"),
        ("cancelled", "", "Incomplete | 0 | 0 | 0"),
        ("failure", "", "Failed | 0 | 0 | 0"),
    ],
)
def test_anything_less_than_a_full_pass_is_never_called_one(
    result: str, log: str, row: str
):
    summary, section, _ = rtr.report(needs(python=result), {**LOGS, "python": log}, ENV)
    assert f"| Voice services and installer | {row} |" in summary
    assert "not all passed" in summary and "Not all passed" in section


def test_a_missing_log_is_not_a_pass():
    logs = {job: log for job, log in LOGS.items() if job != "backend"}
    assert "Not all passed" in rtr.report(needs(), logs, ENV)[1]


def test_a_second_run_replaces_the_first_result_and_keeps_the_notes():
    section = rtr.report(needs(), LOGS, ENV)[1]
    once = rtr.with_section("## New install\n\n**Full Changelog**: x", section)
    again = rtr.with_section(once, section.replace("runs/7", "runs/8"))
    assert again.startswith("## New install\n\n**Full Changelog**: x\n\n")
    assert again.count("## Tests") == 1
    assert "runs/8" in again and "runs/7" not in again
