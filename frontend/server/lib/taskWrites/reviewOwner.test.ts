import assert from "node:assert/strict";
import test from "node:test";
import { patchTask, type PatchTaskInput } from "./patch";
import type { WriteScope, ScopedActivity } from "./scope";

const links = [{ label: "Preview", path: "/tasks", steps: ["Check preview"] }];

async function run(owner: string | null, fields: PatchTaskInput["fields"] = {}, fallback = true, currentStatus = "IN_PROGRESS") {
  const row = {
    id: "task-1", status: currentStatus, agentBotId: owner, modelId: "model-b",
    projectId: null, position: 0, focusRank: null, archivedAt: null,
    checkLinks: links, imageUrls: [], title: "test", description: null, outcome: null,
    response: null, priority: "MEDIUM", planned: false, blockedReason: null,
    waitingOn: null, waitingReason: null,
  };
  const events: string[] = [];
  const audits: ScopedActivity[] = [];
  const writes: Record<string, unknown>[] = [];
  const scope = {
    actor: { actorType: "bot", actorId: "bot-a" },
    tx: {
      $queryRaw: async (sql: TemplateStringsArray) => {
        assert.match(sql.join("?"), /FOR UPDATE/);
        events.push("lock");
        // This is B's committed assignment after A saw an unowned row.
        return [{ ...row }];
      },
      agentTask: {
        update: async ({ data }: { data: Record<string, unknown> }) => {
          events.push("update");
          writes.push(data);
          Object.assign(row, data);
          return row;
        },
        findUniqueOrThrow: async () => row,
      },
    },
    touch: () => {},
    content: () => {},
    moved: () => {},
    record: async (...entries: ScopedActivity[]) => { audits.push(...entries); },
  } as unknown as WriteScope;
  const result = await patchTask(scope, {
    taskId: row.id, fields: { status: "REVIEW", checkLinks: links, ...fields },
    ...(fallback && { ownerFallback: { botId: "bot-a", modelId: "model-a" } }),
  });
  assert.deepEqual(events, ["lock", "update"]);
  return { result, audits, writes };
}

test("REVIEW fallback preserves a competing assignment and its model under the lock", async () => {
  const { result, audits, writes } = await run("bot-b");
  assert.equal(result.task.agentBotId, "bot-b");
  assert.equal(result.task.modelId, "model-b");
  assert.equal("agentBotId" in writes[0], false);
  assert.equal("modelId" in writes[0], false);
  assert.equal(audits.some((a) => a.type === "task.assigned"), false);
});

test("unowned REVIEW claims the fallback owner and model and audits the actual claim", async () => {
  const { result, audits } = await run(null);
  assert.equal(result.task.agentBotId, "bot-a");
  assert.equal(result.task.modelId, "model-a");
  assert.deepEqual(audits.find((a) => a.type === "task.assigned")?.meta, { botId: "bot-a", from: null });
});

test("fallback repairs an already-REVIEW unowned row without a status-change audit", async () => {
  const { result, audits } = await run(null, {}, true, "REVIEW");
  assert.equal(result.task.agentBotId, "bot-a");
  assert.equal(result.task.modelId, "model-a");
  assert.equal(audits.some((a) => a.type === "task.status_changed"), false);
  assert.equal(audits.filter((a) => a.type === "task.assigned").length, 1);
});

test("explicit reassignment still wins over the fallback", async () => {
  const { result, audits } = await run("bot-b", { agentBotId: "bot-c" });
  assert.equal(result.task.agentBotId, "bot-c");
  assert.deepEqual(audits.find((a) => a.type === "task.assigned")?.meta, { botId: "bot-c", from: "bot-b" });
});

test("explicit model remains authoritative when the fallback claims", async () => {
  const { result } = await run(null, { modelId: "chosen-model" });
  assert.equal(result.task.agentBotId, "bot-a");
  assert.equal(result.task.modelId, "chosen-model");
});

test("explicit unassignment entering REVIEW is not rescued by the fallback", async () => {
  await assert.rejects(run("bot-b", { agentBotId: null }), /without an assigned bot/);
});

test("an owner removed before the lock cannot leave a new REVIEW unowned", async () => {
  await assert.rejects(run(null, {}, false), /without an assigned bot/);
});

test("starting work claims an unowned row, and never one a competing write just assigned", async () => {
  const unowned = await run(null, { status: "IN_PROGRESS" }, true, "QUEUED");
  assert.equal(unowned.result.task.agentBotId, "bot-a");
  assert.equal(unowned.result.task.modelId, "model-a");
  const taken = await run("bot-b", { status: "IN_PROGRESS" }, true, "QUEUED");
  assert.equal(taken.result.task.agentBotId, "bot-b");
  assert.equal(taken.audits.some((a) => a.type === "task.assigned"), false);
});
