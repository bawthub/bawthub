import assert from "node:assert/strict";
import test from "node:test";
import type { OpsJob } from "../(app)/(dashboard)/tools/approvals/_lib/types";
import { groupByRepo, opsJobDetail, opsJobFacts, opsStripCounts, opsStripRow } from "./opsStrip";

const job = (operation: string, args: Record<string, unknown>) => ({ operation, args } as unknown as OpsJob);

test("ops strip detail shows the job's repo and real args", () => {
  assert.deepEqual(opsJobDetail(job("llm-bawt.test-run", { commit: "a19eacf0b8c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5", suite: "full" })), ["llm-bawt", "full tests", "a19eacf0"]);
  assert.deepEqual(opsJobDetail(job("llm-bawt.test-run", { suite: "focused", tests: ["tests/test_ops_test_run.py"] })), ["llm-bawt", "focused tests", "test_ops_test_run.py"]);
  assert.deepEqual(opsJobDetail(job("llm-bawt.restart-bridge", { allow_dirty: false, bridge: "claude-code-bridge" })), ["llm-bawt", "claude-code-bridge"]);
  assert.deepEqual(opsJobDetail(job("bawthub.release-prod", { bump: "patch", release_task: "TASK-9" })), ["bawthub", "patch"]);
  assert.deepEqual(opsJobDetail(job("llm-bawt.operation-sequence", { steps: [{}, {}] })), ["llm-bawt", "2 steps"]);
});

const row = (operation: string, args: Record<string, unknown> = {}, extra: Partial<OpsJob> = {}) =>
  opsStripRow({ id: operation, operation, args, state: "running", terminal: false, ...extra } as unknown as OpsJob);

test("a test run leads with what it tests; other operations lead with their name", () => {
  const commit = "a19eacf0b8c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5";
  assert.deepEqual(opsJobFacts(row("llm-bawt.test-run", { commit, suite: "focused", tests: ["a.py", "b.py"] })),
    { repo: "llm-bawt", what: "2 tests", suite: "Focused tests", meta: ["a19eacf0"] });
  assert.deepEqual(opsJobFacts(row("llm-bawt.test-run", { commit, suite: "full" })),
    { repo: "llm-bawt", what: "Full tests", suite: null, meta: ["a19eacf0"] });
  assert.deepEqual(opsJobFacts(row("bawthub.release-prod", { bump: "patch" })),
    { repo: "bawthub", what: "Release prod", suite: null, meta: ["patch"] });
  assert.deepEqual(opsJobFacts(row("cleanup", { target: "cache" })),
    { repo: null, what: "Cleanup", suite: null, meta: ["cache"] });
});

test("jobs group by project and count by state, with a failure's error kept apart from its phase", () => {
  const failed = row("llm-bawt.test-run", {}, { state: "failed", terminal: true, error_text: "exit 1" });
  const rows = [row("llm-bawt.test-run"), row("bawthub.test-run"), row("llm-bawt.build"), row("bawthub.build", {}, { state: "queued" }), failed];
  assert.deepEqual(groupByRepo(rows).map((group) => [group.repo, group.rows.length]), [["llm-bawt", 3], ["bawthub", 2]]);
  assert.deepEqual(opsStripCounts(rows), { running: 3, waiting: 1, failed: 1, passed: 0 });
  assert.deepEqual([failed.phase, failed.error], ["failed", "exit 1"]);
});
