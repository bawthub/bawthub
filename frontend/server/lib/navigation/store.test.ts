import assert from "node:assert/strict";
import test, { before, after, mock } from "node:test";

let store: typeof import("./store");
let seedReads = 0;
let menuReads = 0;
let failSeed = true;
before(async () => {
  mock.module("../../lib/prisma", { namedExports: { prisma: {
    navConfig: { findUnique: async ({ include }: { include?: unknown }) => {
      if (!include) {
        seedReads++;
        if (failSeed) { failSeed = false; throw new Error("temporary schema outage"); }
      } else menuReads++;
      return { version: 1, seenKeys: [], items: [] };
    } },
    navigationAdmin: { upsert: async () => ({}), findUnique: async () => null },
    userPreference: { findUnique: async () => null },
    navShortcut: { findMany: async () => [] },
    navCustomDestination: { findMany: async () => [] },
  } } });
  store = await import("./store");
});
after(() => mock.restoreAll());

test("navigation initialization retries failure, coalesces success and keeps payload reads fresh", async () => {
  await assert.rejects(store.loadNavigationPayload("fixture"), /temporary schema outage/);
  assert.equal(seedReads, 1);
  const payloads = await Promise.all([
    store.loadNavigationPayload("fixture"), store.loadNavigationPayload("other-user"),
  ]);
  assert.equal(seedReads, 4, "one retry must check all three menus exactly once");
  assert.deepEqual(payloads.map(payload => payload.entityId), ["fixture", "other-user"]);
  assert.equal(menuReads, 6);
  await store.loadNavigationPayload("fixture");
  assert.equal(seedReads, 4, "successful seed must not repeat on each GET");
  assert.equal(menuReads, 9, "navigation data must not be cached");
});
