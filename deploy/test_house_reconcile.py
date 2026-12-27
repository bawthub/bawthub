"""House lifecycle regressions; stdlib-only, no Docker or network needed."""

from __future__ import annotations

import unittest
from dataclasses import replace
from typing import Any

from house_reconcile import Change, House, apply, desired_ids, plan


def house(number, **kwargs):
    name = f"h{number}"
    return replace(
        House(
            name, f"id-{name}", "fixture", f"house-{name}", f"hash-{name}", True, True
        ),
        **kwargs,
    )


def snapshot(number, **kwargs):
    return {
        "house": f"h{number}",
        "configured": True,
        "reasons": [],
        "reservation": None,
        "live": ["claude-code"],
        **kwargs,
    }


def hashes(count):
    return {f"house-h{i}": f"hash-h{i}" for i in range(1, count + 1)}


class Recorder:
    def __init__(self, fail=None):
        self.calls = []
        self.fail = fail

    def __getattr__(self, name):
        def call(*args):
            self.calls.append((name, *args))
            if name == self.fail:
                raise OSError("fixture failure")

        return call


class ReconcileTests(unittest.TestCase):
    def test_grow_adopts_existing_definitions_and_creates_only_missing(self):
        changes = plan(3, "fixture", [house(1), house(2)], hashes(3), {})
        self.assertEqual([c.action for c in changes], ["adopt", "adopt", "create"])
        backend: Any = Recorder()
        apply(changes, backend)
        self.assertEqual(
            [c for c in backend.calls if c[0] == "start"], [("start", "h3")]
        )
        self.assertFalse(any(c[0] in {"remove", "reserve"} for c in backend.calls))

    def test_matching_rerun_has_no_container_mutations(self):
        changes = plan(2, "fixture", [house(1), house(2)], hashes(2), {})
        backend: Any = Recorder()
        apply(changes, backend)
        self.assertTrue(all(c.action == "adopt" for c in changes))
        self.assertFalse(
            any(
                c[0] in {"start", "remove", "reserve", "release"} for c in backend.calls
            )
        )

    def test_drift_refuses_entire_apply_before_any_write(self):
        changes = plan(2, "fixture", [house(1, config_hash="old")], hashes(2), {})
        backend: Any = Recorder()
        with self.assertRaises(ValueError):
            apply(changes, backend)
        self.assertEqual(backend.calls, [])

    def test_changed_definition_replaces_only_free_houses(self):
        old = [house(1, config_hash="old")]
        for reasons in (
            ["assigned"],
            ["live_or_pending_work"],
            ["another_reconcile"],
        ):
            runtime = {"houses": [snapshot(1, reasons=reasons)]}
            change = plan(1, "fixture", old, hashes(1), runtime)[0]
            self.assertEqual(change.action, "refuse")
        tenant = plan(
            1,
            "fixture",
            old,
            hashes(1),
            {"houses": [snapshot(1, reasons=["assigned"])]},
        )[0]
        self.assertIn("move it out", tenant.reason)
        changes = plan(1, "fixture", old, hashes(1), {"houses": [snapshot(1)]})
        self.assertEqual([c.action for c in changes], ["replace"])
        backend: Any = Recorder()
        apply(changes, backend)
        self.assertEqual(
            [c[0] for c in backend.calls],
            ["reserve", "edge", "replace", "cancel", "publish", "verify"],
        )
        self.assertEqual(backend.calls[0], ("reserve", ["h1"]))
        self.assertEqual(backend.calls[3], ("cancel", ["h1"]))

    def test_resumed_run_continues_its_own_replacement_hold_only(self):
        old = [house(1, config_hash="old")]
        runtime = {"houses": [snapshot(1, reservation="run-a")]}
        resumed = plan(1, "fixture", old, hashes(1), runtime, run_id="run-a")
        self.assertEqual([c.action for c in resumed], ["replace"])
        for run_id in (None, "run-b"):
            other = plan(1, "fixture", old, hashes(1), runtime, run_id=run_id)
            self.assertEqual([c.action for c in other], ["refuse"])

    def test_resume_cancels_hold_on_house_this_run_already_upgraded(self):
        runtime = {
            "houses": [
                snapshot(1, reservation="run-a"),
                snapshot(2, reservation="run-a"),
            ]
        }
        inventory = [house(1), house(2, config_hash="old")]
        changes = plan(2, "fixture", inventory, hashes(2), runtime, run_id="run-a")
        self.assertEqual([c.action for c in changes], ["adopt", "replace"])
        backend: Any = Recorder()
        apply(changes, backend)
        cancels = [c for c in backend.calls if c[0] == "cancel"]
        self.assertEqual(cancels, [("cancel", ["h2"]), ("cancel", ["h1"])])
        names = [c[0] for c in backend.calls]
        # h1's hold is lifted after publication, before it is verified.
        self.assertLess(names.index("publish"), backend.calls.index(("cancel", ["h1"])))
        self.assertLess(backend.calls.index(("cancel", ["h1"])), names.index("verify"))

    def test_failed_replace_stops_before_publication(self):
        changes = plan(
            1,
            "fixture",
            [house(1, config_hash="old")],
            hashes(1),
            {"houses": [snapshot(1)]},
        )
        backend: Any = Recorder(fail="replace")
        with self.assertRaises(OSError):
            apply(changes, backend)
        names = [c[0] for c in backend.calls]
        self.assertNotIn("publish", names)
        self.assertNotIn("release", names)  # reservation survives the failure

    def test_surplus_requires_known_empty_runtime(self):
        for runtime in (
            {},
            {"houses": [snapshot(3, reasons=["assigned"])]},
            {"houses": [snapshot(3, reasons=["live_or_pending_work"])]},
        ):
            changes = plan(
                2, "fixture", [house(1), house(2), house(3)], hashes(2), runtime
            )
            self.assertEqual(changes[-1].action, "refuse")
        changes = plan(
            2,
            "fixture",
            [house(1), house(2), house(3)],
            hashes(2),
            {"houses": [snapshot(3)]},
        )
        backend: Any = Recorder()
        apply(changes, backend)
        names = [c[0] for c in backend.calls]
        self.assertLess(names.index("reserve"), names.index("remove"))
        self.assertLess(names.index("remove"), names.index("publish"))
        self.assertLess(names.index("publish"), names.index("release"))

    def test_zero_removes_only_exact_project_and_house_services(self):
        changes = plan(
            0,
            "fixture",
            [house(1), house(2, project="other"), house(3, service="app")],
            {},
            {"houses": [snapshot(1)]},
        )
        self.assertEqual(changes, [Change("h1", "remove")])

    def test_resume_finishes_removed_but_still_advertised_house(self):
        changes = plan(
            0, "fixture", [], {}, {"houses": [snapshot(1, reservation="run")]}
        )
        self.assertEqual(changes, [Change("h1", "remove")])

    def test_failure_leaves_reservation_and_does_not_report_success(self):
        backend: Any = Recorder(fail="publish")
        with self.assertRaises(OSError):
            apply([Change("h1", "remove")], backend)
        self.assertFalse(any(c[0] == "release" for c in backend.calls))

    def test_malformed_occupancy_and_duplicate_identity_fail_closed(self):
        for rows in ([{"house": "h1"}], [snapshot(1), snapshot(1)]):
            with self.assertRaises(ValueError):
                plan(0, "fixture", [house(1)], {}, {"houses": rows})
        with self.assertRaises(ValueError):
            plan(1, "fixture", [house(1), house(1)], hashes(1), {})

    def test_counts_are_bounded_and_boolean_is_not_a_count(self):
        bad: list[Any] = [-1, 17, True, "3"]
        for count in bad:
            with self.assertRaises(ValueError):
                desired_ids(count)
        self.assertEqual(desired_ids(3), ["h1", "h2", "h3"])


if __name__ == "__main__":
    unittest.main()
