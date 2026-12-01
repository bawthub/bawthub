import assert from "node:assert/strict";
import test from "node:test";
import { sortBacklog } from "./backlogSort";

const row = (id: string, priority: string, created: string, updated: string, project?: string) => ({
  id,
  priority,
  createdAt: `2026-11-${created}T00:00:00Z`,
  updatedAt: `2026-11-${updated}T00:00:00Z`,
  project: project ? { name: project } : null,
});

const rows = [
  row("lowNew", "LOW", "10", "10", "Zeta"),
  row("highOld", "HIGH", "01", "02", "Alpha"),
  row("highNewer", "HIGH", "03", "09"),
  row("med", "MEDIUM", "05", "05", "Alpha"),
];
const ids = (list: { id: string }[]) => list.map((r) => r.id);

test("priority (default): highest first, then most recently updated", () => {
  assert.deepEqual(ids(sortBacklog(rows, "priority")), ["highNewer", "highOld", "med", "lowNew"]);
});

test("newest and oldest go by creation", () => {
  assert.deepEqual(ids(sortBacklog(rows, "newest")), ["lowNew", "med", "highNewer", "highOld"]);
  assert.deepEqual(ids(sortBacklog(rows, "oldest")), ["highOld", "highNewer", "med", "lowNew"]);
});

test("project groups by name, urgent first within one, no project last; input untouched", () => {
  const before = ids(rows);
  assert.deepEqual(ids(sortBacklog(rows, "project")), ["highOld", "med", "lowNew", "highNewer"]);
  assert.deepEqual(ids(rows), before);
});
