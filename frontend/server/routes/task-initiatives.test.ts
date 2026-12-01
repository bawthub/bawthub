import assert from "node:assert/strict";
import test, { before, beforeEach, mock } from "node:test";

const calls: Array<{ name: string; input: unknown }> = [];
let acquireResult: unknown = { state: { generation: 0 }, leaseToken: "secret" };
let checkpointResult: unknown = { generation: 1 };
let getResult: unknown = { generation: 1 };
let eventsResult: unknown = [];
let conflictError: Error | null = null;

class FakeConflict extends Error {}
class FakeNotFound extends Error {}
class FakeHeld extends FakeConflict {
  heldBy = "operator";
  holdReason = "weekend";
}
class FakeDeferred extends FakeConflict {
  deferReason = "quota";
  deferUntil = new Date("2026-11-18T01:00:00Z");
  deferRef = null;
}

let routes: typeof import("./task-initiatives").internalInitiativeRoutes;

// TASK-1329: initiative scope comes from tags on fixture bots, never from a slug.
const fixtureBots: Record<string, Record<string, unknown>> = {
  loopy: { slug: "loopy", tags: [], include_in_global_search: true },
  "fixture-private": { slug: "fixture-private", tags: ["no_global_search", "private"], include_in_global_search: false },
  "fixture-legacy-private": { slug: "fixture-legacy-private", tags: [], include_in_global_search: false },
  "fixture-inactive": { slug: "fixture-inactive", tags: ["inactive"], include_in_global_search: true },
  "fixture-unreadable": { slug: "fixture-unreadable", tags: null, include_in_global_search: true },
};

before(async () => {
  mock.module("../lib/botInfo", {
    namedExports: { getBotInfo: async (slug: string) => fixtureBots[slug] ?? null },
  });
  mock.module("../lib/initiativeStore", {
    namedExports: {
      InitiativeConflictError: FakeConflict,
      InitiativeNotFoundError: FakeNotFound,
      InitiativeHeldError: FakeHeld,
      InitiativeDeferredError: FakeDeferred,
      setInitiativeHold: async (input: unknown) => {
        calls.push({ name: "hold", input });
        return { generation: 1 };
      },
      acquireInitiativeLease: async (input: unknown) => {
        calls.push({ name: "acquire", input });
        if (conflictError) throw conflictError;
        return acquireResult;
      },
      writeInitiativeCheckpoint: async (input: unknown) => {
        calls.push({ name: "checkpoint", input });
        if (conflictError) throw conflictError;
        return checkpointResult;
      },
      getInitiativeState: async (input: unknown) => {
        calls.push({ name: "get", input });
        return getResult;
      },
      listInitiativeEvents: async (input: unknown) => {
        calls.push({ name: "events", input });
        return eventsResult;
      },
    },
  });
  routes = (await import("./task-initiatives")).internalInitiativeRoutes;
});

beforeEach(() => {
  calls.length = 0;
  conflictError = null;
  acquireResult = { state: { generation: 0 }, leaseToken: "secret" };
  checkpointResult = { generation: 1 };
  getResult = { generation: 1 };
  eventsResult = [];
});

const run = {
  sessionId: "session-1",
  turnId: "turn-1",
  triggerMessageId: "message-1",
  botId: "loopy",
};
const snapshot = {
  mandateVersion: "v1",
  objective: "objective",
  acceptanceCriteria: "acceptance",
  currentTaskRef: "TASK-892",
  nextAction: "next",
};

test("acquire rejects missing trusted run fields before the store", async () => {
  const response = await routes.request("/internal/tasks/TASK-892/initiative/acquire", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ snapshot, run: { botId: "loopy" } }),
  });
  assert.equal(response.status, 400);
  assert.match((await response.json() as { error: string }).error, /run.sessionId/);
  assert.equal(calls.length, 0);
});

test("private, inactive, unreadable and unknown bots are rejected at the internal boundary", async () => {
  for (const botId of ["fixture-private", "fixture-legacy-private", "fixture-inactive", "fixture-unreadable", "fixture-unknown"]) {
    for (const path of ["acquire", "checkpoint"]) {
      const response = await routes.request(`/internal/tasks/TASK-892/initiative/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ snapshot, run: { ...run, botId }, runId: "run-1", leaseToken: "lease-1", expectedGeneration: 1 }),
      });
      assert.equal(response.status, 400, `${path} ${botId}`);
      assert.match((await response.json() as { error: string }).error, /private or inactive bot/, `${path} ${botId}`);
    }
  }
  assert.equal(calls.length, 0);
});

test("lease conflicts map to HTTP 409", async () => {
  conflictError = new FakeConflict("initiative lease is held");
  const response = await routes.request("/internal/tasks/TASK-892/initiative/acquire", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ snapshot, run }),
  });
  assert.equal(response.status, 409);
  assert.equal((await response.json() as { error: string }).error, "initiative lease is held");
});

test("held and deferred initiatives map to 423 and 429 with their reason (TASK-894)", async () => {
  for (const [error, status, code] of [[new FakeHeld("held"), 423, "held"], [new FakeDeferred("deferred"), 429, "deferred"]] as const) {
    conflictError = error;
    const response = await routes.request("/internal/tasks/TASK-894/initiative/acquire", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ run, resolvedRef: "approval-1" }),
    });
    assert.equal(response.status, status);
    const body = await response.json() as Record<string, unknown>;
    assert.equal(body.code, code);
  }
  const acquire = calls.find((call) => call.name === "acquire")!.input as Record<string, unknown>;
  assert.equal(acquire.snapshot, undefined, "an omitted snapshot resumes the stored plan");
  assert.equal(acquire.resolvedRef, "approval-1");
});

test("rejected defer input is a 400, not a 500 (TASK-894 review)", async () => {
  for (const message of ["defer.until must be omitted for approval", "defer.until is required for quota and failure", "defer.ref is required for approval"]) {
    conflictError = new Error(message);
    const response = await routes.request("/internal/tasks/TASK-894/initiative/checkpoint", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ snapshot, run, runId: "r", leaseToken: "t", expectedGeneration: 1, defer: { reason: "approval" } }),
    });
    assert.equal(response.status, 400, message);
  }
});

test("hold route forwards actor and reason; held must be boolean", async () => {
  const bad = await routes.request("/internal/tasks/TASK-894/initiative/hold", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ held: "yes", actor: "operator" }),
  });
  assert.equal(bad.status, 400);
  const ok = await routes.request("/internal/tasks/TASK-894/initiative/hold", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ held: true, actor: "operator", reason: "weekend" }),
  });
  assert.equal(ok.status, 200);
  assert.deepEqual(calls.at(-1), { name: "hold", input: { taskRef: "TASK-894", held: true, actor: "operator", reason: "weekend" } });
});

test("checkpoint forwards CAS and release fields", async () => {
  const response = await routes.request("/internal/tasks/TASK-892/initiative/checkpoint", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      snapshot,
      run,
      runId: "run-1",
      leaseToken: "lease-1",
      expectedGeneration: 2,
      releaseLease: true,
      event: { kind: "operation.reconciled", operationKey: "stable-key" },
    }),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { state: { generation: 1 } });
  assert.equal(calls[0].name, "checkpoint");
  assert.equal((calls[0].input as { expectedGeneration: number }).expectedGeneration, 2);
  assert.equal((calls[0].input as { releaseLease: boolean }).releaseLease, true);
});
