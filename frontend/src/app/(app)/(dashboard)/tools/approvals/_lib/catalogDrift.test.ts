import test from "node:test";
import assert from "node:assert/strict";
import { driftRows, formatValue, type DriftReport } from "./catalogDrift";

const entry = (slug: string, status: DriftReport["operations"][number]["status"], missing: string[] = []) =>
  ({ slug, status, differences: [], missing_paths: missing });

test("TASK-1861: clean rows are hidden and rows lacking seeded keys come first", () => {
  const report: DriftReport = {
    operations: [entry("b", "operator_override"), entry("a", "clean"), entry("c", "seed_changed", ["command_script.x"]),
      entry("a2", "missing")],
    live_only: [], counts: {}, rows_missing_seeded_keys: 1,
  };
  assert.deepEqual(driftRows(report).map((e) => e.slug), ["c", "a2", "b"]);
});

test("TASK-1861: values render compactly and absent values show a dash", () => {
  assert.equal(formatValue(undefined), "—");
  assert.equal(formatValue({ a: 1 }), '{"a":1}');
  assert.equal(formatValue("x".repeat(200)).length, 158);
});
