// TASK-2898: a bot assigning a card through the task API is a service caller
// with no request user, so the handoff is authored as the installation owner
// (else the only user). Without this every bot assignment failed with
// "No user to author the handoff delivery".
import assert from "node:assert/strict";
import test from "node:test";
import { handoffAuthor } from "./taskHandoff";

const ownerDb = (row: { state: string; entityId: string | null } | null) => ({
  authBootstrap: { findUnique: async () => row },
}) as never;
const directory = (ids: string[]) => ({ list: async () => ids });

test("a handoff no person asked for runs as the adopted owner", async () => {
  assert.equal(await handoffAuthor({ db: ownerDb({ state: "done", entityId: "owner-user" }), directory: directory(["a", "b"]) }), "owner-user");
});

test("no owner yet: the only user of a single-user install", async () => {
  assert.equal(await handoffAuthor({ db: ownerDb({ state: "pending", entityId: null }), directory: directory(["solo"]) }), "solo");
  assert.equal(await handoffAuthor({ db: ownerDb(null), directory: directory(["solo"]) }), "solo");
});

test("never guesses between several users", async () => {
  assert.equal(await handoffAuthor({ db: ownerDb(null), directory: directory(["a", "b"]) }), null);
});

test("TASK-3136: a handoff reads as whoever assigned the card", async () => {
  const { handoffSender, markerAssigner } = await import("./taskHandoff");
  assert.deepEqual(handoffSender({ actorType: "bot", actorId: "nyx" }), { authorBotId: "nyx" });
  assert.deepEqual(handoffSender({ actorType: "user", actorId: "operator" }), { systemNotice: true });
  assert.deepEqual(handoffSender({ actorType: "system", actorId: "task-dispatch" }), { systemNotice: true });
  assert.deepEqual(handoffSender(null), { systemNotice: true });
  assert.deepEqual(markerAssigner({ botId: "snark", assignedBy: { actorType: "bot", actorId: "nyx" } }), { actorType: "bot", actorId: "nyx" });
  assert.equal(markerAssigner({ botId: "snark" }), null);
});
