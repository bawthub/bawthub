import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { requestedCoordinator, resolveCoordinator } from "./taskCoordinator";

const holders = (...slugs: string[]) => mock.fn(async (_capability: string) => slugs.map((slug) => ({ slug })) as never);

afterEach(() => mock.restoreAll());

describe("requestedCoordinator", () => {
  it("offers every bot that can coordinate when the write may pick, and looks nothing up when it may not", async () => {
    const lookup = holders("lead", "backup");
    assert.deepEqual(await requestedCoordinator(undefined, true, null, lookup), { ok: true, request: { holders: ["lead", "backup"] } });
    assert.deepEqual(lookup.mock.calls.map((call) => call.arguments), [["coordinate"]]);
    assert.deepEqual(await requestedCoordinator(undefined, false, null, lookup), { ok: true, request: {} });
    assert.equal(lookup.mock.callCount(), 1);
  });

  it("accepts a named holder in any case, refuses anyone else, and picks again on null", async () => {
    assert.deepEqual(await requestedCoordinator(" Lead ", true, null, holders("lead")), { ok: true, request: { named: "lead" } });
    assert.partialDeepStrictEqual(await requestedCoordinator("coder", false, null, holders("lead")), { ok: false, status: 400 });
    assert.deepEqual(await requestedCoordinator(null, false, "lead", holders("lead")), { ok: true, request: { named: null, holders: ["lead"] } });
  });

  it("refuses a request about the coordinator it can't check, but only skips a pick nobody asked for", async () => {
    mock.method(console, "warn", () => {});
    const down = mock.fn(async () => { throw new Error("down"); });
    for (const named of ["lead", null]) {
      assert.partialDeepStrictEqual(await requestedCoordinator(named, true, null, down), { ok: false, status: 503 });
    }
    assert.deepEqual(await requestedCoordinator(undefined, true, null, down), { ok: true, request: {} });
  });
});

describe("resolveCoordinator", () => {
  const card = { agentBotId: "worker", status: "QUEUED" };
  const stored = (...args: Parameters<typeof resolveCoordinator>) => {
    const result = resolveCoordinator(...args);
    assert.ok(result.ok);
    return result.coordinatorBotId;
  };

  it("a named bot always wins, unless it does the work", () => {
    assert.equal(stored("lead", card, "lead", undefined), undefined, "already set");
    assert.equal(stored("lead", card, "other", ["lead"]), "other");
    assert.partialDeepStrictEqual(resolveCoordinator("lead", card, "worker", undefined), { ok: false });
  });

  it("fills an empty card with the first in line and keeps the one it has", () => {
    assert.equal(stored(null, card, undefined, ["lead", "backup"]), "lead");
    assert.equal(stored("backup", card, undefined, ["lead", "backup"]), undefined);
    assert.equal(stored("backup", card, null, ["lead", "backup"]), "lead", "automatic picks again");
  });

  it("replaces one that can't coordinate any more or was given the work", () => {
    assert.equal(stored("gone", card, undefined, ["lead"]), "lead");
    assert.equal(stored("gone", card, undefined, []), null);
    assert.equal(stored("worker", card, undefined, ["worker", "lead"]), "lead");
    assert.equal(stored("worker", card, undefined, ["worker"]), null, "the only coordinator does the work");
    assert.equal(stored("worker", card, undefined, undefined), null);
  });

  it("picks only for a card a bot has and that is still open", () => {
    assert.equal(stored(null, { agentBotId: null, status: "QUEUED" }, undefined, ["lead"]), undefined);
    assert.equal(stored(null, { agentBotId: "worker", status: "COMPLETED" }, undefined, ["lead"]), undefined);
    assert.equal(stored("gone", { agentBotId: "worker", status: "COMPLETED" }, undefined, ["lead"]), undefined);
    for (const status of ["IN_PROGRESS", "WAITING", "REVIEW", "BLOCKED"]) {
      assert.equal(stored(null, { agentBotId: "worker", status }, undefined, ["lead"]), "lead");
    }
    assert.equal(stored(null, card, undefined, undefined), undefined, "the bots couldn't be read");
  });
});
