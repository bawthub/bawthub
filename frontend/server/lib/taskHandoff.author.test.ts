// TASK-2898: a bot assigning a card through the task API is a service caller
// with no request user, so the handoff is authored as the installation owner
// (else the only user). Without this every bot assignment failed with
// "No user to author the handoff delivery".
import assert from "node:assert/strict";
import test from "node:test";
import { handoffAuthor, ownerMayAuthor } from "./taskHandoff";

test("sign-in off or enroll lets a bearer-only bot assignment use the owner; enforced sign-in needs a service caller", () => {
  assert.equal(ownerMayAuthor(false, "off"), true);
  assert.equal(ownerMayAuthor(false, "enroll"), true);
  assert.equal(ownerMayAuthor(false, "none"), false);
  assert.equal(ownerMayAuthor(false, "user"), false);
  assert.equal(ownerMayAuthor(false, "unavailable"), false);
  assert.equal(ownerMayAuthor(true, "none"), true);
});

const ownerDb = (row: { state: string; entityId: string | null } | null) => ({
  authBootstrap: { findUnique: async () => row },
}) as never;
const directory = (ids: string[]) => ({ list: async () => ids });

test("the request's user always wins", async () => {
  assert.equal(await handoffAuthor("sample-user", true, { db: ownerDb({ state: "done", entityId: "owner-user" }) }), "sample-user");
});

test("a service caller's handoff is authored as the adopted owner", async () => {
  assert.equal(await handoffAuthor(null, true, { db: ownerDb({ state: "done", entityId: "owner-user" }), directory: directory(["a", "b"]) }), "owner-user");
});

test("no owner yet: the only user of a single-user install", async () => {
  assert.equal(await handoffAuthor(null, true, { db: ownerDb({ state: "pending", entityId: null }), directory: directory(["solo"]) }), "solo");
  assert.equal(await handoffAuthor(null, true, { db: ownerDb(null), directory: directory(["solo"]) }), "solo");
});

test("never guesses between several users, and a non-service request gets no fallback", async () => {
  assert.equal(await handoffAuthor(null, true, { db: ownerDb(null), directory: directory(["a", "b"]) }), null);
  assert.equal(await handoffAuthor(null, false, { db: ownerDb({ state: "done", entityId: "owner-user" }) }), null);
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
