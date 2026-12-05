import assert from "node:assert/strict";
import test from "node:test";
import type { OpsJob } from "../(app)/(dashboard)/tools/approvals/_lib/types";
import { opsJobDetail } from "./opsStrip";

const job = (operation: string, args: Record<string, unknown>) => ({ operation, args } as unknown as OpsJob);

test("ops strip detail shows the job's repo and real args", () => {
  assert.deepEqual(opsJobDetail(job("llm-bawt.test-run", { commit: "a19eacf0b8c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5", suite: "full" })), ["llm-bawt", "full tests", "a19eacf0"]);
  assert.deepEqual(opsJobDetail(job("llm-bawt.test-run", { suite: "focused", tests: ["tests/test_ops_test_run.py"] })), ["llm-bawt", "focused tests", "test_ops_test_run.py"]);
  assert.deepEqual(opsJobDetail(job("llm-bawt.restart-bridge", { allow_dirty: false, bridge: "claude-code-bridge" })), ["llm-bawt", "claude-code-bridge"]);
  assert.deepEqual(opsJobDetail(job("bawthub.release-prod", { bump: "patch", release_task: "TASK-9" })), ["bawthub", "patch"]);
  assert.deepEqual(opsJobDetail(job("llm-bawt.operation-sequence", { steps: [{}, {}] })), ["llm-bawt", "2 steps"]);
});
