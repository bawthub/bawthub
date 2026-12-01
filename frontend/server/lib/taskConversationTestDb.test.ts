import assert from "node:assert/strict";
import test from "node:test";

import { createTaskConversationTestDb } from "./taskConversationTestDb";

test("task association fake rolls back rejected transactions", async () => {
  const db = createTaskConversationTestDb();
  await assert.rejects(
    db.$transaction(async (tx) => {
      await tx.agentTask.create({ data: { shortId: "TASK-1", title: "temporary" } });
      throw new Error("abort");
    }),
    /abort/,
  );
  assert.equal(await db.agentTask.count(), 0);

  await db.$transaction(async (tx) => {
    await tx.agentTask.create({ data: { shortId: "TASK-2", title: "committed" } });
  });
  assert.equal(await db.agentTask.count(), 1);
});
