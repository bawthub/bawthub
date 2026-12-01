import assert from "node:assert/strict";
import test from "node:test";

import { MutationObserver, QueryClient } from "@tanstack/react-query";
import { PENDING_SKILL_WRITES, SKILL_WRITE_KEY, skillWriteRef } from "./useSkills";

// The guard every skills control reads: a held write stays visible as pending
// for its skill until it settles, including when it rejects (the 409 case).
const pendingRefs = (client: QueryClient) =>
  client.getMutationCache().findAll(PENDING_SKILL_WRITES).map(skillWriteRef);

function held() {
  let settle!: { resolve: () => void; reject: (error: Error) => void };
  const promise = new Promise<void>((resolve, reject) => { settle = { resolve, reject }; });
  return { promise, ...settle };
}

test("a pending global write locks its skill until it rejects", async () => {
  const client = new QueryClient();
  const gate = held();
  const write = new MutationObserver(client, { mutationKey: SKILL_WRITE_KEY, mutationFn: () => gate.promise });
  const run = write.mutate({ ref: "git-commits", mode: "disable" } as never).catch(() => undefined);
  await Promise.resolve();
  assert.deepEqual(pendingRefs(client), ["git-commits"]);
  gate.reject(new Error("409"));
  await run;
  assert.deepEqual(pendingRefs(client), []);
});

test("put/remove writes are keyed by skill_ref; other skills stay unlocked", async () => {
  const client = new QueryClient();
  const gate = held();
  const write = new MutationObserver(client, { mutationKey: SKILL_WRITE_KEY, mutationFn: () => gate.promise });
  const run = write.mutate({ scope_type: "tag", scope_id: "coder", skill_ref: "peer-review" } as never);
  await Promise.resolve();
  assert.deepEqual(pendingRefs(client), ["peer-review"]);
  assert.ok(!pendingRefs(client).includes("git-commits"));
  gate.resolve();
  await run;
  assert.deepEqual(pendingRefs(client), []);
});
