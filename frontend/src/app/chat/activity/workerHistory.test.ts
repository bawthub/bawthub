import assert from "node:assert/strict";
import test from "node:test";
import { ingestWorkersFromEvents, parseWorkerRecord } from "./workerHistory";
import { useChatStore } from "../useChatStore";

const PARENT = "call_006761bcab634a38ad4c727fc2913c56";
const record = {
  task_id: "a30643573b719fc2e", tool_use_id: PARENT, description: "Locate omitted bot identity callers",
  status: "completed", summary: "Found 3 callers", last_tool_name: "Grep", failure: null,
  usage: { total_tokens: 2000, tool_uses: 32, duration_ms: 302000, cumulative_tokens: 9000 },
  started_at: 100, updated_at: 140,
};

test("persisted single worker hydrates after reload and replay stays one entry", () => {
  const bot = "worker-history-test";
  ingestWorkersFromEvents(bot, [{ workers: [record] }]);
  ingestWorkersFromEvents(bot, [{ workers: [record] }]);
  const subs = useChatStore.getState().bots[bot].subagentsByToolUseId[PARENT];
  assert.equal(subs.length, 1);
  assert.equal(subs[0].status, "completed");
  assert.equal(subs[0].usage?.cumulative_tokens, 9000);
  assert.equal(subs[0].summary, "Found 3 callers");
});

test("history does not regress a newer live terminal state", () => {
  const bot = "worker-history-live";
  const store = useChatStore.getState();
  store.upsertSubagent(bot, PARENT, { taskId: record.task_id, description: "", status: "completed", updatedAt: 150 });
  ingestWorkersFromEvents(bot, [{ workers: [{ ...record, status: "running", updated_at: 120 }] }]);
  assert.equal(useChatStore.getState().bots[bot].subagentsByToolUseId[PARENT][0].status, "completed");
});

test("records without identity are ignored", () => {
  assert.equal(parseWorkerRecord({ ...record, tool_use_id: null }), null);
  assert.equal(parseWorkerRecord({ ...record, task_id: "" }), null);
});
