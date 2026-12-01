import assert from "node:assert/strict";
import test from "node:test";
import type { SubagentInfo, ToolActivityCall } from "../activity/agentActivity";
import { workerLifecycle } from "../toolBodies/AgentSubagentBody";
import { agentStatParts } from "./AgentSummaryCard";
import type { AgentDockEntry } from "./useAgentDock";

const worker = (status: SubagentInfo["status"], durationMs?: number): SubagentInfo => ({
  taskId: `w-${status}`, description: "w", status, updatedAt: 0,
  usage: durationMs == null ? null : { duration_ms: durationMs } as SubagentInfo["usage"],
});

test("container lifecycle follows its workers, live first (TASK-2367)", () => {
  assert.equal(workerLifecycle([]), null);
  assert.equal(workerLifecycle([worker("completed")]), null);
  assert.equal(workerLifecycle([worker("completed"), worker("running")]), "active");
  assert.equal(workerLifecycle([worker("started"), worker("failed")]), "active");
  assert.equal(workerLifecycle([worker("failed")]), "failed");
  assert.equal(workerLifecycle([worker("timed_out"), worker("stopped")]), "failed");
  assert.equal(workerLifecycle([worker("stopped"), worker("completed")]), "stopped");
});

test("finished elapsed uses the worker's run, not the async launch duration", () => {
  const entry = {
    call: {} as ToolActivityCall, active: false, toolCount: 3, activeWorkers: 0,
    createdAt: "2026-11-16T00:00:00Z", durationMs: 12, tokens: null, tokensPartial: false,
    subagents: [worker("completed", 300_000)],
  } as unknown as AgentDockEntry;
  assert.deepEqual(agentStatParts(entry, 0), ["3 tools", "5m 00s"]);
});
