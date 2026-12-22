import assert from "node:assert/strict";
import test from "node:test";
import type { SubagentInfo, ToolActivityCall } from "../activity/agentActivity";
import { workerLifecycle } from "../activity/callLifecycle";
import { agentActivityLine, agentStatParts } from "./AgentSummaryCard";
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

test("a draft child tool shows only its name until its args are final (TASK-3670)", () => {
  const child = { name: "Bash", status: "pending", arguments: { command: "echo hi", description: "Say hi" } };
  const line = (c: object) => agentActivityLine({ active: true, subagents: [], lastTool: null,
    children: [c as unknown as ToolActivityCall] });
  assert.equal(line({ ...child, argsSeq: 2 }), "Bash");
  assert.match(line(child) ?? "", /Say hi/);
});
