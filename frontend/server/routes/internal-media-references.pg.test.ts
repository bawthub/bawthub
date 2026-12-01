import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PrismaClient } from "@prisma/client";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "../lib/pgTestDatabase";

let db: PgTestDatabase | undefined;
let prisma: PrismaClient;
let mod: typeof import("./internal-media-references");

const id = (tag: string) => `ma_${tag.toUpperCase().padEnd(26, "0").slice(0, 26)}`;
const CARD = id("card");
const STEP_A = id("stepa");
const STEP_B = id("stepb");
const JSON_REF = id("jsonref");

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("mediarefs");
  process.env.DATABASE_URL = db.url;
  ({ prisma } = await import("../lib/prisma"));
  mod = await import("./internal-media-references");
  await prisma.$executeRawUnsafe(`CREATE TABLE "MediaRefProbe" ("imageUrls" text[], "Body" varchar(500), "Meta" jsonb)`);
  await prisma.$executeRawUnsafe(
    `INSERT INTO "MediaRefProbe" ("imageUrls", "Body", "Meta") VALUES ($1, $2, $3::jsonb)`,
    [`/api/chat/uploads/${CARD}`],
    `![a](/api/chat/uploads/${STEP_A}) then ![b](/api/chat/uploads/${STEP_B})`,
    JSON.stringify({ asset_id: JSON_REF }),
  );
});

after(async () => {
  if (skip) return;
  await prisma?.$disconnect();
  await db?.close();
});

test("sweep finds ids in arrays, text (several per value) and JSON, including real task columns", { skip }, async () => {
  const refs = await mod.collectReferencedAssetIds(prisma);
  assert.equal(refs.complete, true);
  for (const asset of [CARD, STEP_A, STEP_B, JSON_REF]) assert.ok(refs.ids.includes(asset), asset);
  const columns = await prisma.$queryRawUnsafe<{ n: number }[]>(
    `SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'AgentTask' AND column_name IN ('imageUrls', 'description', 'response', 'outcome')`,
  );
  assert.equal(columns[0].n, 4);
  assert.ok(refs.columns_scanned >= 7);
});

test("budget exceeded mid-sweep throws instead of returning a partial list", { skip }, async () => {
  let calls = 0;
  const clock = () => (calls++ < 3 ? 0 : 10_000_000);
  await assert.rejects(mod.collectReferencedAssetIds(prisma, 60_000, clock), /budget exceeded/);
});

test("last column finishing past the budget is not reported complete", { skip }, async () => {
  let total = 0;
  await mod.collectReferencedAssetIds(prisma, 60_000, () => (total++, 0));
  // Every clock read is on time except the final post-loop check.
  let calls = 0;
  const clock = () => (++calls < total ? 0 : 10_000_000);
  await assert.rejects(mod.collectReferencedAssetIds(prisma, 60_000, clock), /after the last column/);
});

test("route answers 500 complete=false when the sweep fails", async () => {
  const { createInternalMediaReferenceRoutes } = await import("./internal-media-references");
  const failing = createInternalMediaReferenceRoutes(async () => {
    throw new Error("column read failed");
  });
  const res = await failing.request("/internal/media/referenced-assets");
  assert.equal(res.status, 500);
  assert.deepEqual(await res.json(), { complete: false, error: "column read failed" });

  const ok = createInternalMediaReferenceRoutes(async () => ({ complete: true, columns_scanned: 2, ids: [CARD] }));
  const good = await ok.request("/internal/media/referenced-assets");
  assert.equal(good.status, 200);
  assert.deepEqual(await good.json(), { complete: true, columns_scanned: 2, ids: [CARD] });
});
