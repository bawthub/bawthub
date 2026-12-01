import assert from "node:assert/strict";
import { before, mock, test } from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { setRequestUser } from "../lib/identity/requestUser";

type Row = { entityId: string; key: string; value: string };
const rows: Row[] = [];
let app: Hono<AppEnv>;

before(async () => {
  mock.module("../lib/prisma", { namedExports: { prisma: {
    userPreference: {
      findMany: async ({ where }: { where: { entityId: string } }) => rows.filter(row => row.entityId === where.entityId),
      upsert: async ({ create, update }: { create: Row; update: { value: string } }) => {
        const row = rows.find(row => row.entityId === create.entityId && row.key === create.key);
        if (row) Object.assign(row, update);
        else rows.push({ ...create });
        return row ?? create;
      },
    },
    $transaction: async (writes: Promise<unknown>[]) => Promise.all(writes),
  } } });
  const { remainingRoutes } = await import("./remaining");
  app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    setRequestUser(c, { id: "preference-test-user", email: null, via: "session" });
    await next();
  });
  app.route("/", remainingRoutes);
});

test("actual preference PUT/GET accepts11 and existing12–16 through the JSON persistence contract", async () => {
  // Only Prisma is fake: no network or live database. This is not a DB roundtrip receipt.
  rows.push({ entityId: "another-user", key: "minimum-text-size", value: "16" });
  for (const minimum of [12, 11, 13, 14, 15, 16, 12]) {
    const put = await app.request("/api/preferences", {
      method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ "minimum-text-size": minimum }),
    });
    assert.equal(put.status, 200);
    assert.deepEqual(await put.json(), { ok: true });
    assert.equal(rows.find(row => row.entityId === "preference-test-user")?.value, String(minimum));
    const get = await app.request("/api/preferences");
    assert.equal(get.status, 200);
    assert.equal(get.headers.get("X-BawtHub-Preference-Owner"), "preference-test-user");
    assert.deepEqual(await get.json(), { "minimum-text-size": minimum });
  }
  assert.equal(rows.find(row => row.entityId === "another-user")?.value, "16");
});

test("legacy initialization is create-if-absent and cannot overwrite a newer explicit choice", async () => {
  const key = "chat-timeline-range-v1:bot-a";
  const request = (value: unknown, owner = "preference-test-user") => app.request("/api/preferences/initialize", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ key, value, owner }),
  });
  const first = await request({ kind: "recent", days: 90 });
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), { value: { kind: "recent", days: 90 } });
  await app.request("/api/preferences", {
    method: "PUT", headers: { "content-type": "application/json" },
    body: JSON.stringify({ [key]: { kind: "recent", days: 7 } }),
  });
  const stale = await request({ kind: "recent", days: 30 });
  assert.equal(stale.headers.get("X-BawtHub-Preference-Owner"), "preference-test-user");
  assert.deepEqual(await stale.json(), { value: { kind: "recent", days: 7 } });
  assert.equal((await request({ kind: "all" }, "another-user")).status, 409);
});

test("concurrent initializers keep one choice and initialization refuses anonymous owners", async () => {
  const key = "chat-timeline-range-v1:bot-concurrent";
  const initialize = (value: unknown) => app.request("/api/preferences/initialize", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ key, value, owner: "preference-test-user" }),
  });
  const results = await Promise.all([initialize({ kind: "recent", days: 7 }), initialize({ kind: "all" })]);
  assert.deepEqual(await results[0].json(), await results[1].json());
  assert.equal(rows.filter((r) => r.key === key).length, 1);
  const { remainingRoutes } = await import("./remaining");
  const anonymous = new Hono<AppEnv>().route("/", remainingRoutes);
  assert.equal((await anonymous.request("/api/preferences/initialize", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ key, value: { kind: "all" }, owner: "_anonymous" }),
  })).status, 409);
});

test("preference endpoint keeps rejecting malformed non-object bodies", async () => {
  for (const body of [null, 11, [11]]) {
    const put = await app.request("/api/preferences", {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    assert.equal(put.status, 400);
  }
});
