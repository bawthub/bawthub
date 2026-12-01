"""Pytest plugin: a run with any skipped test fails (TASK-1450).

A skipped test passes silently, which is how a broken test once got through
every local check. CI and the local gate load this with
``-p scripts.pytest_fail_on_skip`` (``make ci-backend-unit``). Expected
failures (xfail) are not skips and are left alone.
"""

from __future__ import annotations

import pytest

_skipped: list[str] = []


def pytest_runtest_logreport(report: pytest.TestReport) -> None:
    if report.skipped and not hasattr(report, "wasxfail"):
        _skipped.append(report.nodeid)


def pytest_collectreport(report: pytest.CollectReport) -> None:
    if report.skipped:
        _skipped.append(report.nodeid or "<module>")


def pytest_sessionfinish(session: pytest.Session, exitstatus: int) -> None:
    if _skipped and exitstatus == pytest.ExitCode.OK:
        session.exitstatus = pytest.ExitCode.TESTS_FAILED


def pytest_terminal_summary(terminalreporter: pytest.TerminalReporter) -> None:
    if _skipped:
        terminalreporter.write_line(
            f"pytest_fail_on_skip: {len(_skipped)} skipped test(s) fail this run: "
            + ", ".join(sorted(set(_skipped))),
            red=True,
        )
