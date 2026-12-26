import assert from "node:assert/strict";
import test, { before, after, mock } from "node:test";

let store: typeof import("./store");
let seedReads = 0;
let menuReads = 0;
let failSeed = true;
before(async () => {
  mock.module("../../lib/prisma", { namedExports: { prisma: {
    dataChange: { findUnique: async ({ where }: { where: { name: string } }) => where },
    navConfig: { findUnique: async ({ include }: { include?: unknown }) => {
      if (!include) {
        seedReads++;
        if (failSeed) { failSeed = false; throw new Error("temporary schema outage"); }
      } else menuReads++;
      return { version: 1, seenKeys: [], items: [] };
    } },
    navigationAdmin: { upsert: async () => ({}), findUnique: async () => null },
    authUser: { findUnique: async ({ where }: { where: { entityId: string } }) =>
      where.entityId === "owner" ? { role: "admin", banned: false }
        : where.entityId === "banned-admin" ? { role: "admin", banned: true }
          : where.entityId === "member" ? { role: "user", banned: false } : null },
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
  assert.equal(seedReads, 3, "one retry must check both menus exactly once");
  assert.deepEqual(payloads.map(payload => payload.entityId), ["fixture", "other-user"]);
  assert.equal(menuReads, 4);
  await store.loadNavigationPayload("fixture");
  assert.equal(seedReads, 3, "successful seed must not repeat on each GET");
  assert.equal(menuReads, 6, "navigation data must not be cached");
});

test("an admin-role account administers navigation without a NavigationAdmin row", async () => {
  const canAdmin = async (entityId: string) => (await store.loadNavigationPayload(entityId)).canAdmin;
  assert.equal(await canAdmin("owner"), true);
  assert.equal(await canAdmin("member"), false);
  assert.equal(await canAdmin("banned-admin"), false);
  assert.equal(await canAdmin("no-account"), false);
});

test("the catalog leaves out pages this install has no feature for, and the menus keep their rows", async () => {
  const keys = async () => new Set((await store.loadNavigationPayload("fixture")).catalog.map((page) => page.key));
  const saved = process.env.BAWTHUB_OPS;
  try {
    delete process.env.BAWTHUB_OPS;
    const full = await keys();
    assert.ok(full.has("ops.services"));
    assert.ok(full.has("settings.name-service"), "an unreadable connection must not hide the page");
    process.env.BAWTHUB_OPS = "0";
    const without = await store.loadNavigationPayload("fixture");
    assert.deepEqual([...full].filter((key) => !without.catalog.some((page) => page.key === key)), ["ops.services"]);
    assert.match(JSON.stringify(without.main), /"ops\.services"/);
  } finally {
    if (saved === undefined) delete process.env.BAWTHUB_OPS; else process.env.BAWTHUB_OPS = saved;
  }
});
