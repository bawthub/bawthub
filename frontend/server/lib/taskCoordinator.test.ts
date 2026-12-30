import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { requestedCoordinator, resolveCoordinator } from "./taskCoordinator";

const holders = (...slugs: string[]) => mock.fn(async (_capability: string) => slugs.map((slug) => ({ slug })) as never);
const bot = (actorId: string) => ({ actorType: "bot", actorId }) as never;
const person = { actorType: "user", actorId: "sample" } as never;

afterEach(() => mock.restoreAll());

describe("requestedCoordinator", () => {
  it("defaults to the assigning bot when it can coordinate", async () => {
    const lookup = holders("lead");
    assert.deepEqual(await requestedCoordinator(bot("lead"), undefined, "worker", null, lookup), { ok: true, request: { assigner: "lead" } });
    assert.deepEqual(lookup.mock.calls.map((call) => call.arguments), [["coordinate"]]);
  });

  it("sets nobody when the assigner can't coordinate, is a person, takes the card itself, or one is already set", async () => {
    const none = { ok: true, request: {} };
    assert.deepEqual(await requestedCoordinator(bot("coder"), undefined, "worker", null, holders("lead")), none);
    const unused = holders("lead");
    assert.deepEqual(await requestedCoordinator(person, undefined, "worker", null, unused), none);
    assert.deepEqual(await requestedCoordinator(bot("lead"), undefined, "lead", null, unused), none);
    assert.deepEqual(await requestedCoordinator(bot("lead"), undefined, undefined, null, unused), none);
    assert.deepEqual(await requestedCoordinator(bot("lead"), undefined, "worker", "other", unused), none);
    assert.equal(unused.mock.callCount(), 0);
  });

  it("replaces a coordinator who is being given the work", async () => {
    assert.deepEqual(await requestedCoordinator(bot("lead"), undefined, "other", "other", holders("lead")), { ok: true, request: { assigner: "lead" } });
  });

  it("accepts a named holder in any case, refuses anyone else, and clears on null", async () => {
    assert.deepEqual(await requestedCoordinator(person, " Lead ", undefined, null, holders("lead")), { ok: true, request: { named: "lead" } });
    assert.partialDeepStrictEqual(await requestedCoordinator(person, "coder", undefined, null, holders("lead")), { ok: false, status: 400 });
    assert.deepEqual(await requestedCoordinator(person, null, undefined, "lead", holders()), { ok: true, request: { named: null } });
  });

  it("refuses a named bot it can't check, but only skips the default", async () => {
    mock.method(console, "warn", () => {});
    const down = mock.fn(async () => { throw new Error("down"); });
    assert.partialDeepStrictEqual(await requestedCoordinator(person, "lead", undefined, null, down), { ok: false, status: 503 });
    assert.deepEqual(await requestedCoordinator(bot("lead"), undefined, "worker", null, down), { ok: true, request: {} });
  });
});

describe("resolveCoordinator", () => {
  const card = { agentBotId: "worker", status: "IN_PROGRESS" };

  it("keeps the card's coordinator over the assigner, and fills an empty one", () => {
    assert.deepEqual(resolveCoordinator("lead", card, { assigner: "other" }), { ok: true, coordinatorBotId: undefined });
    assert.deepEqual(resolveCoordinator(null, card, { assigner: "lead" }), { ok: true, coordinatorBotId: "lead" });
    assert.deepEqual(resolveCoordinator(null, card, {}), { ok: true, coordinatorBotId: undefined });
  });

  it("never lets a bot check its own work", () => {
    assert.partialDeepStrictEqual(resolveCoordinator("lead", card, { named: "worker" }), { ok: false });
    assert.deepEqual(resolveCoordinator("worker", card, {}), { ok: true, coordinatorBotId: null });
    assert.deepEqual(resolveCoordinator("worker", card, { assigner: "lead" }), { ok: true, coordinatorBotId: "lead" });
  });

  it("can be changed but not cleared during REVIEW", () => {
    const review = { ...card, status: "REVIEW" };
    assert.partialDeepStrictEqual(resolveCoordinator("lead", review, { named: null }), { ok: false });
    assert.deepEqual(resolveCoordinator("lead", review, { named: "other" }), { ok: true, coordinatorBotId: "other" });
    assert.deepEqual(resolveCoordinator("lead", card, { named: null }), { ok: true, coordinatorBotId: null });
  });
});
