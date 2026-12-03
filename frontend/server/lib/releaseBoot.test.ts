import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { nextReleaseName, recordBootRelease, releaseName } from "./releaseBoot";
import type { ReleaseInfo } from "./releaseInfo";

const info = (version: string): ReleaseInfo =>
  ({ schema: 1, version, sourceSha: "abc", workflowRunId: "", workflowRunAttempt: "", workflowRunUrl: "" });

type Row = { id: string; name: string; status: "PLANNED" | "RELEASED"; releasedAt: Date | null };

function fakeDb(rows: Row[], landed: string[]) {
  const calls: unknown[] = [];
  const db = {
    release: {
      findUnique: async ({ where }: { where: { name: string } }) => rows.find((r) => r.name === where.name) ?? null,
      findFirst: async ({ where }: { where: { status: string } }) => {
        const list = rows.filter((r) => r.status === where.status);
        return where.status === "RELEASED" ? list.sort((a, b) => +b.releasedAt! - +a.releasedAt!)[0] ?? null : list[0] ?? null;
      },
      update: async ({ where, data }: { where: { id: string }; data: { name: string } }) => {
        const r = rows.find((x) => x.id === where.id)!; r.name = data.name; calls.push(["rename", data.name]); return r;
      },
      create: async ({ data }: { data: { name: string } }) => {
        const r: Row = { id: data.name, name: data.name, status: "PLANNED", releasedAt: null }; rows.push(r); calls.push(["create", data.name]); return r;
      },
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

test("the planned release becomes this one, landed cards are tagged and the next is planned", async () => {
  const prev = new Date("2026-12-01T20:00:00Z");
  const f = fakeDb([
    { id: "old", name: "v0.1.142", status: "RELEASED", releasedAt: prev },
    { id: "plan", name: "v0.1.143", status: "PLANNED", releasedAt: null },
  ], ["task-7"]);
  await recordBootRelease(info("0.1.144"), NOW, f.db, f.ship);
  assert.deepEqual(f.calls[0], ["rename", "v0.1.144"]);
  const where = (f.calls[1] as [string, { where: { completedAt: { gt: Date } } }])[1].where;
  assert.equal(where.completedAt.gt, prev);
  assert.deepEqual(f.shipped, [["v0.1.144", {
    releasedAt: NOW, versions: [{ component: "frontend", version: "0.1.144" }],
    tasks: [{ task: "TASK-7", components: [] }], next: { name: "v0.1.145", targetAt: null },
  }]]);
});
