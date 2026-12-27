// TASK-4253: picking a release's code sorts cards by where their commits landed.
// Uses pgTestDatabase.ts: set TENANT_PG_TEST_URL to a THROWAWAY cluster; skipped otherwise.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "./pgTestDatabase";

let db: PgTestDatabase | undefined;
let prisma: typeof import("./prisma").prisma;
let releases: typeof import("./releases");
let boot: typeof import("./releaseBoot");

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t4253");
  process.env.DATABASE_URL = db.url;
  ({ prisma } = await import("./prisma"));
  releases = await import("./releases");
  boot = await import("./releaseBoot");
});

after(async () => {
  if (skip) return;
  await prisma.$disconnect();
  await db?.close();
});

const at = (hour: number) => new Date(Date.UTC(2026, 11, 2, hour));
const next = { name: "v0.1.11", targetAt: null };

async function card(n: number, status: "COMPLETED" | "IN_PROGRESS", completedAt?: Date) {
  const task = await prisma.agentTask.create({ data: { shortId: `TASK-${n}`, title: `Card ${n}`, status } });
  if (completedAt) await prisma.agentActivity.create({ data: { type: "task.status_changed", actorType: "BOT", taskId: task.id, meta: { to: "COMPLETED" }, createdAt: completedAt } });
}
const cardsOf = async (name: string) => (await prisma.taskRelease.findMany({ where: { release: { name } }, include: { task: true } }))
  .map((t) => [t.task.shortId, ...t.components].join(" ")).sort();

test("a card completed between pick and ship goes to the following release", { skip }, async () => {
  await boot.writeRecordUpdates(true);
  await prisma.release.create({ data: { name: "v0.1.9", status: "RELEASED", releasedAt: at(1) } });
  await card(1, "COMPLETED", at(2)); // in the picked code
  await card(2, "COMPLETED", at(5)); // landed after the pick
  await card(3, "IN_PROGRESS"); //      tagged early, nothing landed
  await card(4, "COMPLETED", at(2)); // finished without code here
  await card(5, "COMPLETED", at(2)); // finished without code, never tagged
  await card(6, "COMPLETED", at(5)); // same, but after the pick
  await card(7, "COMPLETED", at(5)); // landed after the pick, never tagged
  await card(8, "IN_PROGRESS"); //      in the picked code, still being checked
  await releases.createRelease({ name: "v0.1.10", targetAt: null, versions: [], tasks: [
    { task: "TASK-1", components: ["app"] }, { task: "TASK-2", components: ["frontend"] },
    { task: "TASK-3", components: [] }, { task: "TASK-4", components: [] },
  ] });

  const pick = { pickedAt: at(4), shipping: ["TASK-1", "TASK-8", "TASK-404"], later: ["TASK-1", "TASK-2", "TASK-7"], next };
  await releases.pickRelease("v0.1.10", pick);
  const picked = ["TASK-1 app", "TASK-4", "TASK-8"];
  const following = ["TASK-2 frontend", "TASK-3", "TASK-7"];
  assert.deepEqual([await cardsOf("v0.1.10"), await cardsOf("v0.1.11")], [picked, following]);

  await releases.pickRelease("v0.1.10", pick);
  assert.deepEqual([await cardsOf("v0.1.10"), await cardsOf("v0.1.11")], [picked, following], "repeating it changes nothing");

  await releases.pickRelease("v0.1.10", { ...pick, shipping: [...pick.shipping, "TASK-7"] });
  assert.deepEqual([await cardsOf("v0.1.10"), await cardsOf("v0.1.11")], [[...picked, "TASK-7"].sort(), ["TASK-2 frontend", "TASK-3"]], "a fix added to the picked code comes back");

  const info = { schema: 1, version: "0.1.10", sourceSha: "abc", workflowRunId: "", workflowRunAttempt: "", workflowRunUrl: "" };
  await boot.recordBootRelease(info, at(8));
  assert.deepEqual(await cardsOf("v0.1.10"), ["TASK-1 app", "TASK-4", "TASK-5", "TASK-7", "TASK-8"]);

  await boot.recordBootRelease({ ...info, version: "0.1.11" }, at(20));
  assert.deepEqual(await cardsOf("v0.1.11"), ["TASK-2 frontend", "TASK-3", "TASK-6"]);
});

test("a shipped release's list can be corrected", { skip }, async () => {
  await card(21, "COMPLETED");
  await card(22, "COMPLETED");
  await card(23, "IN_PROGRESS");
  await releases.createRelease({ name: "v0.1.20", targetAt: null, versions: [], tasks: ["TASK-21", "TASK-22", "TASK-23"].map((task) => ({ task, components: [] })) });
  await releases.shipRelease("v0.1.20", { releasedAt: at(8), versions: [], tasks: [], next: null });
  await releases.pickRelease("v0.1.20", { pickedAt: at(4), shipping: ["TASK-21"], later: ["TASK-22"], next: { name: "v0.1.21", targetAt: null } });
  assert.deepEqual([await cardsOf("v0.1.20"), await cardsOf("v0.1.21")], [["TASK-21", "TASK-23"], ["TASK-22"]]);
  await assert.rejects(releases.pickRelease("v0.1.21", { pickedAt: at(9), shipping: [], later: [], next: { name: "v0.1.20", targetAt: null } }), /already shipped/);
});

test("a list can still be corrected after the release that follows has shipped", { skip }, async () => {
  for (const n of [31, 32, 33, 34]) await card(n, "COMPLETED");
  await releases.createRelease({ name: "v0.1.30", targetAt: null, versions: [], tasks: ["TASK-31", "TASK-32", "TASK-33"].map((task) => ({ task, components: [] })) });
  await releases.shipRelease("v0.1.30", { releasedAt: at(8), versions: [], tasks: [], next: { name: "v0.1.31", targetAt: null } });
  await releases.shipRelease("v0.1.31", { releasedAt: at(20), versions: [], tasks: [], next: null });
  // 32 shipped in v0.1.31; 33 and the untagged 34 landed after both picks.
  await releases.pickRelease("v0.1.30", { pickedAt: at(4), shipping: ["TASK-31"], later: ["TASK-32", "TASK-33", "TASK-34"], next: { name: "v0.1.31", targetAt: null } });
  assert.deepEqual([await cardsOf("v0.1.30"), await cardsOf("v0.1.31")], [["TASK-31"], ["TASK-32", "TASK-33"]]);
  await releases.pickRelease("v0.1.31", { pickedAt: at(16), shipping: ["TASK-32"], later: ["TASK-33", "TASK-34"], next: { name: "v0.1.32", targetAt: null } });
  assert.deepEqual([await cardsOf("v0.1.31"), await cardsOf("v0.1.32")], [["TASK-32"], ["TASK-33", "TASK-34"]]);
});
