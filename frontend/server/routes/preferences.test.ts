import assert from "node:assert/strict";
import { before, mock, test } from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { setRequestUser } from "../lib/identity/requestUser";

type Row = { entityId: string; key: string; value: string };
const rows: Row[] = [];
let app: Hono<AppEnv>;
const published: unknown[][] = [];

before(async () => {
  mock.module("../lib/prisma", { namedExports: { prisma: {
    userPreference: {
      findMany: async ({ where }: { where: { entityId: string } }) => rows.filter(row => row.entityId === where.entityId),
      findUnique: async ({ where }: { where: { entityId_key: { entityId: string; key: string } } }) =>
        rows.find(row => row.entityId === where.entityId_key.entityId && row.key === where.entityId_key.key) ?? null,
      deleteMany: async ({ where }: { where: { entityId: string; key: string } }) => {
        for (let i = rows.length - 1; i >= 0; i--) if (rows[i].entityId === where.entityId && rows[i].key === where.key) rows.splice(i, 1);
        return { count: 0 };
      },
      upsert: async ({ create, update }: { create: Row; update: { value: string } }) => {
        const row = rows.find(row => row.entityId === create.entityId && row.key === create.key);
        if (row) Object.assign(row, update);
        else rows.push({ ...create });
        return row ?? create;
      },
    },
    $transaction: async (writes: Promise<unknown>[]) => Promise.all(writes),
  } } });
  mock.module("../lib/taskWrites/publish", { namedExports: { publishAvatarModelChanged: async (...args: unknown[]) => { published.push(args); } } });
  mock.module("../lib/preferenceEntry", { namedExports: {
    PREFERENCE_ENTRY_PRUNERS: {},
    patchPreferenceEntry: async (_owner: string, _key: string, entry: string, value: unknown) => ({ other: "/models/c.vrm", ...(value === null ? {} : { [entry]: value }) }),
  } });
  const { preferenceRoutes } = await import("./preferences");
  app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    setRequestUser(c, { id: "preference-test-user", email: null, via: "session" });
    await next();
  });
  app.route("/", preferenceRoutes);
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

test("concurrent initializers keep one choice", async () => {
  const key = "chat-timeline-range-v1:bot-concurrent";
  const initialize = (value: unknown) => app.request("/api/preferences/initialize", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ key, value, owner: "preference-test-user" }),
  });
  const results = await Promise.all([initialize({ kind: "recent", days: 7 }), initialize({ kind: "all" })]);
  assert.deepEqual(await results[0].json(), await results[1].json());
  assert.equal(rows.filter((r) => r.key === key).length, 1);
});

test("a page's late save never undoes its newer one, whichever arrives or finishes first", async () => {
  const put = (order: string, body: Record<string, unknown>) => app.request("/api/preferences", {
    method: "PUT", headers: { "content-type": "application/json", "X-BawtHub-Preference-Order": order }, body: JSON.stringify(body),
  });
  const stored = (key: string) => rows.find((row) => row.entityId === "preference-test-user" && row.key === key)?.value;

  // The newer save lands first: only the setting it changed is protected.
  await put("page-1:2", { "order-voice": "B" });
  assert.equal((await put("page-1:1", { "order-voice": "A", "order-other": 1 })).status, 200);
  assert.equal(stored("order-voice"), '"B"');
  assert.equal(stored("order-other"), "1");

  // A late save can't bring back a removed setting.
  await app.request("/api/preferences?key=order-voice", { method: "DELETE", headers: { "X-BawtHub-Preference-Order": "page-1:4" } });
  await put("page-1:3", { "order-voice": "C" });
  assert.equal(stored("order-voice"), undefined);

  // The older save arrives first but its write is slow.
  const { prisma } = await import("../lib/prisma");
  const real = prisma.$transaction;
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  let calls = 0;
  const upserts: string[] = [];
  const upsert = prisma.userPreference.upsert;
  Object.assign(prisma.userPreference, { upsert: (args: { create: Row }) => async () => { upserts.push(args.create.value); return upsert(args as never); } });
  Object.assign(prisma, { $transaction: async (writes: (() => Promise<unknown>)[]) => {
    if (calls++ === 0) await held;
    return Promise.all(writes.map((write) => write()));
  } });
  try {
    const older = put("page-2:1", { "order-slow": "old" });
    const newer = put("page-2:2", { "order-slow": "new" });
    await new Promise((resolve) => setTimeout(resolve, 10));
    release();
    await Promise.all([older, newer]);
  } finally {
    Object.assign(prisma, { $transaction: real });
    Object.assign(prisma.userPreference, { upsert });
  }
  assert.deepEqual(upserts, ['"old"', '"new"']);
  assert.equal(stored("order-slow"), '"new"');

  // Another page's or an unstamped save is unaffected.
  await put("page-3:1", { "order-slow": "other page" });
  assert.equal(stored("order-slow"), '"other page"');
});

test("a failed save doesn't block the ones after it", async () => {
  const { writeInOrder } = await import("../lib/preferenceOrder");
  const seen: string[][] = [];
  await assert.rejects(writeInOrder("u", "p:2", ["k"], async () => { throw new Error("down"); }));
  await writeInOrder("u", "p:1", ["k"], async (keys) => { seen.push(keys); });
  await writeInOrder("u", undefined, ["k"], async (keys) => { seen.push(keys); });
  assert.deepEqual(seen, [["k"], ["k"]]);
});

test("preference endpoint keeps rejecting malformed non-object bodies", async () => {
  for (const body of [null, 11, [11]]) {
    const put = await app.request("/api/preferences", {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    assert.equal(put.status, 400);
  }
});

test("a bot-driven browser reads the user's preferences but its writes are not saved (TASK-3314)", async () => {
  const owner = "preference-test-user";
  rows.push(
    { entityId: owner, key: "bawthub-selected-bot", value: JSON.stringify("assistant") },
    { entityId: owner, key: "chat-voice-override", value: JSON.stringify({ assistant: "voice-a" }) },
  );
  const snapshot = () => JSON.stringify(rows.filter(row => row.entityId === owner).sort((a, b) => a.key.localeCompare(b.key)));
  const before = snapshot();
  const bot = { cookie: "bawthub-automation=1", "content-type": "application/json" };

  const get = await app.request("/api/preferences", { headers: bot });
  assert.equal(((await get.json()) as Record<string, unknown>)["bawthub-selected-bot"], "assistant");

  const put = await app.request("/api/preferences", {
    method: "PUT", headers: bot, body: JSON.stringify({ "bawthub-selected-bot": "throwaway", "avatar-model-path": "/models/x.vrm" }),
  });
  assert.deepEqual(await put.json(), { ok: true });

  const patch = await app.request("/api/preferences/entry", {
    method: "PATCH", headers: bot, body: JSON.stringify({ key: "chat-voice-override", entry: "throwaway", value: "voice-b" }),
  });
  assert.deepEqual(await patch.json(), { ok: true, stored: false });

  const init = await app.request("/api/preferences/initialize", {
    method: "POST", headers: bot, body: JSON.stringify({ key: "never-set", value: 3, owner }),
  });
  assert.deepEqual(await init.json(), { value: 3 });

  const del = await app.request("/api/preferences?key=bawthub-selected-bot", { method: "DELETE", headers: bot });
  assert.equal(del.status, 200);

  assert.equal(snapshot(), before);

  // A person's browser (no marker) still saves.
  await app.request("/api/preferences", {
    method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ "bawthub-selected-bot": "chosen" }),
  });
  assert.equal(rows.find(row => row.entityId === owner && row.key === "bawthub-selected-bot")?.value, JSON.stringify("chosen"));
});

test("pinning an avatar to a bot, or unpinning it, tells open viewers which bot (TASK-4741)", async () => {
  published.length = 0;
  for (const value of ["/models/b.vrm", null]) {
    const saved = await app.request("/api/preferences/entry", {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: "avatar-bot-pins", entry: "ada", value }),
    });
    assert.equal(saved.status, 200);
  }
  assert.deepEqual(published, [
    ["preference-test-user", "/models/b.vrm", { scope: "pin", bot: "ada" }],
    ["preference-test-user", null, { scope: "pin", bot: "ada" }],
  ]);
});
