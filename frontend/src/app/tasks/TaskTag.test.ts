import assert from "node:assert/strict";
import test from "node:test";

import { taskStatusBadgeClass } from "./TaskTag";
import { STATUS_META } from "./taskStatus";

test("dim statuses get a legible label colour but keep their badge surface", () => {
  for (const status of ["QUEUED", "CANCELLED"] as const) {
    const cls = taskStatusBadgeClass(status).split(" ");
    assert.ok(cls.includes("text-white/60"), status);
    assert.equal(cls.filter((c) => c.startsWith("text-")).length, 1, `${status} has one text colour`);
    for (const surface of STATUS_META[status].badge.split(" ").filter((c) => !c.startsWith("text-"))) {
      assert.ok(cls.includes(surface), `${status} keeps ${surface}`);
    }
  }
  assert.doesNotMatch(taskStatusBadgeClass("CANCELLED"), /text-white\/30/);
});

test("already-legible statuses use the shared STATUS_META badge unchanged", () => {
  assert.equal(taskStatusBadgeClass("IN_PROGRESS"), STATUS_META.IN_PROGRESS.badge);
  assert.equal(taskStatusBadgeClass("REVIEW"), STATUS_META.REVIEW.badge);
});
