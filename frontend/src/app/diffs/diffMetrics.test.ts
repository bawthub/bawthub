import assert from "node:assert/strict";
import test from "node:test";
import { measureDiff } from "./diffMetrics";

test("measures changed lines instead of full snapshot size", () => {
  const unchanged = Array.from({ length: 5_000 }, (_, index) => `line ${index + 1}`);
  const before = [...unchanged];
  const after = [...unchanged];
  before.splice(2_000, 5, "old one", "old two", "old three", "old four", "old five");
  after.splice(
    2_000,
    5,
    "new one",
    "new two",
    "new three",
    "new four",
    "new five",
    "new six",
    "new seven",
  );

  const metrics = measureDiff(before.join("\n"), after.join("\n"));

  assert.equal(metrics.changedLines, 12);
  assert.ok(metrics.snapshotLines > 4_000);
});

test("counts a genuinely large patch", () => {
  const before = Array.from({ length: 2_500 }, (_, index) => `old ${index}`).join("\n");
  const after = Array.from({ length: 2_500 }, (_, index) => `new ${index}`).join("\n");

  assert.equal(measureDiff(before, after).changedLines, 5_000);
});
