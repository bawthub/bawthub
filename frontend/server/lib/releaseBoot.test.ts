import assert from "node:assert/strict";
import test from "node:test";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { nextReleaseName, recordBootRelease, releaseName } from "./releaseBoot";
import type { ReleaseInfo } from "./releaseInfo";

const info = (version: string): ReleaseInfo =>
  ({ schema: 1, version, sourceSha: "abc", workflowRunId: "", workflowRunAttempt: "", workflowRunUrl: "" });

type Row = { id: string; name: string; status: "PLANNED" | "RELEASED"; releasedAt: Date | null; pickedAt?: Date | null };

function fakeDb(rows: Row[], landed: string[], setting: string | null = "true") {
  const calls: unknown[] = [];
  const db = {
    userPreference: { findUnique: async () => (setting === null ? null : { value: setting }) },
    release: {
      findUnique: async ({ where }: { where: { name: string } }) => rows.find((r) => r.name === where.name) ?? null,
      findFirst: async ({ where }: { where: { status: string } }) => {
        const list = rows.filter((r) => r.status === where.status);
        return where.status === "RELEASED" ? list.sort((a, b) => +b.releasedAt! - +a.releasedAt!)[0] ?? null : list.sort((a, b) => Number(!a.pickedAt) - Number(!b.pickedAt))[0] ?? null;
      },
      update: async ({ where, data }: { where: { id: string }; data: { name: string } }) => {
        const r = rows.find((x) => x.id === where.id)!; r.name = data.name; calls.push(["rename", data.name]); return r;
      },
      create: async ({ data }: { data: { name: string } }) => {
        const r: Row = { id: data.name, name: data.name, status: "PLANNED", releasedAt: null }; rows.push(r); calls.push(["create", data.name]); return r;
      },
    },
    agentActivity: {
      findMany: async (args: unknown) => { calls.push(["completions", args]); return landed.map((shortId) => ({ taskId: shortId })); },
    },
    agentTask: {
      findMany: async (args: unknown) => { calls.push(["landed", args]); return landed.map((shortId) => ({ shortId })); },
    },
  } as unknown as PrismaClient;
  const shipped: unknown[] = [];
  const ship = (async (name: string, input: unknown) => { shipped.push([name, input]); return { shipped: { name }, next: null }; }) as never;
  return { db, calls, shipped, ship };
}

const NOW = new Date("2026-12-02T20:00:00Z");

test("names follow the tag and the next one bumps the patch", () => {
  assert.equal(releaseName("0.1.143"), "v0.1.143");
  assert.equal(releaseName("v0.1.143"), "v0.1.143");
  assert.equal(releaseName("dev"), null);
  assert.equal(nextReleaseName("v0.1.143"), "v0.1.144");
});

test("dev (no release.json) and an already recorded release do nothing", async () => {
  const f = fakeDb([{ id: "a", name: "v0.1.143", status: "RELEASED", releasedAt: NOW }], []);
  assert.equal(await recordBootRelease(null, NOW, f.db, f.ship), null);
  assert.equal(await recordBootRelease(info("0.1.143"), NOW, f.db, f.ship), null);
  assert.deepEqual(f.shipped, []);
});

test("an install that never turned it on, or turned it off, records nothing (TASK-3985)", async () => {
  for (const setting of [null, "false"]) {
    const f = fakeDb([{ id: "mine", name: "Spring cleaning", status: "PLANNED", releasedAt: null }], ["task-7"], setting);
    assert.equal(await recordBootRelease(info("0.1.144"), NOW, f.db, f.ship), null);
    assert.deepEqual(f.calls, []);
    assert.deepEqual(f.shipped, []);
  }
});

test("the planned release becomes this one, landed cards are tagged and the next is planned", async () => {
  const prev = new Date("2026-12-01T20:00:00Z");
  const f = fakeDb([
    { id: "old", name: "v0.1.142", status: "RELEASED", releasedAt: prev },
    { id: "plan", name: "v0.1.143", status: "PLANNED", releasedAt: null },
  ], ["task-7"]);
  await recordBootRelease(info("0.1.144"), NOW, f.db, f.ship);
  assert.deepEqual(f.calls[0], ["rename", "v0.1.144"]);
  const where = (f.calls[1] as [string, { where: { createdAt: { gt: Date } } }])[1].where;
  assert.equal(where.createdAt.gt, prev);
  assert.deepEqual(f.shipped, [["v0.1.144", {
    releasedAt: NOW, versions: [{ component: "frontend", version: "0.1.144" }],
    tasks: [{ task: "TASK-7", components: [] }], next: { name: "v0.1.145", targetAt: null },
  }]]);
});

test("the picked release ships, and only cards completed between the two picks are added (TASK-4253)", async () => {
  const [lastPick, pick] = [new Date("2026-12-01T15:00:00Z"), new Date("2026-12-02T15:00:00Z")];
  const rows: Row[] = [
    { id: "old", name: "v0.1.142", status: "RELEASED", releasedAt: new Date("2026-12-01T20:00:00Z"), pickedAt: lastPick },
    { id: "later", name: "v0.1.144", status: "PLANNED", releasedAt: null },
    { id: "picked", name: "v0.1.143", status: "PLANNED", releasedAt: null, pickedAt: pick },
  ];
  const f = fakeDb(rows, []);
  await recordBootRelease(info("0.1.143"), NOW, f.db, f.ship);
  const where = (f.calls[0] as [string, { where: { createdAt: unknown } }])[1].where;
  assert.deepEqual(where.createdAt, { gt: lastPick, lte: pick });
  assert.deepEqual(rows.map((r) => r.name), ["v0.1.142", "v0.1.144", "v0.1.143"]);
});

test("picked code that ships under the next number keeps its cards (TASK-4253)", async () => {
  const pick = new Date("2026-12-02T15:00:00Z");
  const rows: Row[] = [
    { id: "later", name: "v0.1.144", status: "PLANNED", releasedAt: null },
    { id: "picked", name: "v0.1.143", status: "PLANNED", releasedAt: null, pickedAt: pick },
  ];
  const f = fakeDb(rows, []);
  await recordBootRelease(info("0.1.144"), NOW, f.db, f.ship);
  assert.deepEqual(Object.fromEntries(rows.map((r) => [r.id, r.name])), { later: "v0.1.145", picked: "v0.1.144" });
  assert.equal((f.shipped[0] as [string])[0], "v0.1.144");
});

test("the landed-card queries validate against the real Prisma schema (TASK-2743)", async () => {
  // No database: a query that fits the schema fails on connect, one that
  // names a missing field fails Prisma validation first.
  const real = new PrismaClient({ adapter: new PrismaPg({ connectionString: "postgresql://u:p@127.0.0.1:1/none" }) });
  const prev = new Date("2026-12-01T20:00:00Z");
  const release = {
    findUnique: async () => null,
    findFirst: async ({ where }: { where: { status: string } }) =>
      where.status === "RELEASED" ? { id: "o", name: "v0.1.1", status: "RELEASED", releasedAt: prev } : null,
    create: async () => ({}),
  };
  const db = new Proxy(real, { get: (t, k) => (k === "release" ? release : k === "userPreference" ? { findUnique: async () => ({ value: "true" }) } : Reflect.get(t, k)) }) as PrismaClient;
  const err = await recordBootRelease(info("0.1.2"), NOW, db, (async () => null) as never).then(() => null, (e: Error) => e);
  try {
    assert.ok(err, "expected the unreachable database to fail");
    assert.notEqual(err.constructor.name, "PrismaClientValidationError", err.message);
  } finally {
    await real.$disconnect().catch(() => {});
  }
});
