// TASK-4682: a provider dropped from the product left its check behind, which
// then alerted for good, and each llm-bawt restart closed and reopened that
// alert. Uses pgTestDatabase.ts: set TENANT_PG_TEST_URL to a THROWAWAY cluster.
import assert from "node:assert/strict";
import { after, before, beforeEach, mock, test } from "node:test";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "./pgTestDatabase";

let db: PgTestDatabase | undefined;
let health: typeof import("./systemHealth");
const writer = process.env.BAWTHUB_MONITORS_WRITER;
/** What llm-bawt answers now; null while it restarts. */
let answer: { providers: { id: string; label: string; state: string }[]; complete?: boolean } | null = null;

const entry = (id: string, state = "ok") => ({ id, label: id, state });
const run = async () => (await health.runSystemHealth()).checks;
const sync = () => health.syncProviderChecks();
/** Runs once, after llm-bawt has read its providers and before its answer arrives. */
let beforeAnswer: (() => unknown) | null = null;
const slugs = async (sql: string): Promise<string[]> => (await db!.raw.query(sql)).rows.map((row: { slug: string }) => row.slug);
const checks = () => slugs(`SELECT slug FROM "HealthCheck" WHERE kind = 'provider' ORDER BY slug`);
const openAlerts = () => slugs(`SELECT slug FROM "MonitorEpisode" WHERE "openSlug" IS NOT NULL ORDER BY slug`);

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t4682");
  process.env.DATABASE_URL = db.url;
  process.env.BAWTHUB_MONITORS_WRITER = "1";
  health = await import("./systemHealth");
  health.setVerdictPublisher(async () => {});
  mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0]) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.endsWith("/v1/providers/health") || !answer) throw new Error("ECONNREFUSED");
    const response = Response.json(answer);
    const meanwhile = beforeAnswer;
    beforeAnswer = null;
    await meanwhile?.();
    return response;
  });
  await health.ensureHealthChecksSeeded();
  await db.raw.query(`UPDATE "HealthCheck" SET enabled = false`);
});

beforeEach(async () => {
  if (skip) return;
  health.resetIntervalResults();
  await db!.raw.query(`DELETE FROM "HealthCheck" WHERE kind = 'provider'`);
  await db!.raw.query(`DELETE FROM "MonitorState"`);
  await db!.raw.query(`DELETE FROM "MonitorEpisode"`);
  answer = { providers: [entry("alpha"), entry("claude-2"), entry("retired", "broken")], complete: true };
  await sync();
  for (let i = 0; i < 3; i += 1) await run();
  assert.deepEqual(await openAlerts(), ["provider.retired"]);
});

after(async () => {
  if (writer === undefined) delete process.env.BAWTHUB_MONITORS_WRITER;
  else process.env.BAWTHUB_MONITORS_WRITER = writer;
  if (skip) return;
  mock.restoreAll();
  health.setVerdictPublisher(null);
  const { prisma } = await import("./prisma");
  await prisma.$disconnect();
  await db?.close();
});

test("a provider gone from a complete report loses its check, state and open alert; the others keep theirs", { skip }, async () => {
  answer = { providers: [entry("alpha", "unconfigured"), entry("claude-2", "broken")], complete: true };
  await db!.raw.query(`UPDATE "HealthCheck" SET enabled = false WHERE slug = 'provider.retired'`);
  await db!.raw.query(
    `INSERT INTO "HealthCheck" (id, slug, name, kind, target) VALUES ('own', 'my.check', 'Mine', 'provider', 'retired')`);
  await sync();
  assert.deepEqual(await checks(), ["my.check", "provider.alpha", "provider.claude-2"], "disabled or not, only the synced row goes");
  assert.deepEqual(await openAlerts(), []);
  assert.deepEqual(await slugs(`SELECT slug FROM "MonitorState" WHERE slug = 'provider.retired'`), []);
  assert.deepEqual(await slugs(`SELECT slug FROM "MonitorEpisode" WHERE "closedAt" IS NOT NULL`), ["provider.retired"], "the outage stays in the history");
});

test("a failed, empty, partial or unreadable report deletes nothing, nor does a server that isn't the writer", { skip }, async () => {
  const before = await checks();
  const partial = [
    { providers: [], complete: true },
    { providers: [entry("alpha")] },
    { providers: [entry("alpha")], complete: false },
    { providers: [entry("alpha"), { id: "claude-2" } as ReturnType<typeof entry>], complete: true },
  ];
  for (const report of partial) {
    answer = report;
    await sync();
    assert.deepEqual(await checks(), before, JSON.stringify(report));
  }
  process.env.BAWTHUB_MONITORS_WRITER = "0";
  answer = { providers: [entry("alpha")], complete: true };
  await sync();
  process.env.BAWTHUB_MONITORS_WRITER = "1";
  assert.deepEqual(await checks(), before, "a server that doesn't own the monitor state");
  answer = null;
  await assert.rejects(sync());
  assert.deepEqual(await checks(), before);
});

test("a provider added while an older report is on its way keeps its check", { skip }, async () => {
  const withNew = { providers: [entry("alpha"), entry("claude-2"), entry("retired"), entry("claude-3")], complete: true };
  const added = ["provider.alpha", "provider.claude-2", "provider.claude-3", "provider.retired"];
  beforeAnswer = () => db!.raw.query(
    `INSERT INTO "HealthCheck" (id, slug, name, kind, target) VALUES ('new', 'provider.claude-3', 'New', 'provider', 'claude-3')`);
  await sync();
  assert.deepEqual(await checks(), added, "added by another server");

  // Removed, then added again: its old row predates the report that lacks it.
  let newer: Promise<number> | undefined;
  beforeAnswer = () => { answer = withNew; newer = sync(); };
  await sync();
  await newer;
  assert.deepEqual(await checks(), added, "the sync its change starts runs last");
});

test("a restart neither ends an open alert nor starts one", { skip }, async () => {
  const shown = async () => (await run()).filter((c) => c.kind === "provider").map((c) => [c.slug, c.status, c.episode ?? null, "unobserved" in c]);
  const before = await shown();
  for (const during of [null, { providers: [entry("alpha")] }]) {
    answer = during;
    for (let i = 0; i < 4; i += 1) assert.deepEqual(await shown(), before);
  }
  assert.deepEqual(await openAlerts(), ["provider.retired"]);
  assert.equal((await db!.raw.query(`SELECT count(*)::int AS n FROM "MonitorEpisode"`)).rows[0].n, 1);
  answer = { providers: [entry("alpha"), entry("claude-2"), entry("retired")], complete: true };
  for (let i = 0; i < 2; i += 1) await run();
  assert.deepEqual(await openAlerts(), [], "a real recovery still ends it");
});
