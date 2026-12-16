// TASK-3288: a per-bot preference write changes only its own entry, so a
// window holding a stale copy can't drop entries it never saw. Uses
// pgTestDatabase.ts: set TENANT_PG_TEST_URL to a THROWAWAY cluster; skipped otherwise.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "./pgTestDatabase";

let db: PgTestDatabase | undefined;
let entries: typeof import("./preferenceEntry");
const KEY = "chat-streaming-voice-by-bot";

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t3288");
  process.env.DATABASE_URL = db.url;
  entries = await import("./preferenceEntry");
});

after(async () => {
  if (skip) return;
  const { prisma } = await import("./prisma");
  await prisma.$disconnect();
  await db?.close();
});

beforeEach(async () => {
  if (skip) return;
  await db!.raw.query(`DELETE FROM "UserPreference"`);
});

async function saved(): Promise<unknown> {
  const { rows } = await db!.raw.query(`SELECT "value" FROM "UserPreference" WHERE "entityId" = 'user-a' AND "key" = $1`, [KEY]);
  return rows[0] ? JSON.parse(rows[0].value) : undefined;
}

test("turning one bot on keeps every other bot's entry", { skip }, async () => {
  await db!.raw.query(`INSERT INTO "UserPreference" ("entityId","key","value","updatedAt") VALUES ('user-a',$1,$2,now())`,
    [KEY, JSON.stringify({ "bot-x": true })]);
  assert.deepEqual(await entries.patchPreferenceEntry("user-a", KEY, "bot-y", true), { "bot-x": true, "bot-y": true });
  assert.deepEqual(await saved(), { "bot-x": true, "bot-y": true });
});

test("removing one entry leaves the rest, and a first write creates the map", { skip }, async () => {
  assert.deepEqual(await entries.patchPreferenceEntry("user-a", KEY, "bot-x", true), { "bot-x": true });
  await entries.patchPreferenceEntry("user-a", KEY, "bot-y", true);
  assert.deepEqual(await entries.patchPreferenceEntry("user-a", KEY, "bot-x", null), { "bot-y": true });
  assert.deepEqual(await entries.patchPreferenceEntry("user-a", KEY, "bot-z", null), { "bot-y": true });
});

test("concurrent writers to different entries both land", { skip }, async () => {
  await Promise.all(["a", "b", "c", "d", "e", "f"].map((bot) => entries.patchPreferenceEntry("user-a", KEY, bot, true)));
  assert.deepEqual(Object.keys(await saved() as object).sort(), ["a", "b", "c", "d", "e", "f"]);
});

test("stale entries are removed in place", { skip }, async () => {
  await entries.patchPreferenceEntry("user-a", KEY, "gone", true);
  await entries.patchPreferenceEntry("user-a", KEY, "kept", true);
  assert.deepEqual(await entries.removePreferenceEntries("user-a", KEY, ["gone"]), { kept: true });
});

test("only bots missing from a non-empty roster are stale, never the entry just written", () => {
  // Pure; runs without a database.
  return import("./preferenceEntry").then(({ staleBotEntries }) => {
    const map = { live: true, gone: true, fresh: true };
    assert.deepEqual(staleBotEntries(map, new Set(["live"]), "fresh"), ["gone"]);
    assert.deepEqual(staleBotEntries(map, new Set(), "fresh"), []);
  });
});
