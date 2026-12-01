import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import type { PrismaClient } from "@prisma/client";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "./pgTestDatabase";

let db: PgTestDatabase | undefined;
let prisma: PrismaClient;
let listInitiatives: typeof import("./initiativeInspector").listInitiatives;
let rosterAvailable = true;

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("initiative_inspector");
  process.env.DATABASE_URL = db.url;
  mock.module("./botInfo", { namedExports: {
    listBots: async () => {
      if (!rosterAvailable) throw new Error("roster unavailable");
      return [
        { slug: "fixture-visible", tags: [] },
        { slug: "fixture-private", tags: ["private"] },
        { slug: "fixture-unreadable", tags: null },
      ];
    },
  } });
  ({ prisma } = await import("./prisma"));
  ({ listInitiatives } = await import("./initiativeInspector"));
  for (const [sessionId, userId, botId] of [
    ["session-a", "user-a", "fixture-visible"],
    ["session-b", "user-b", "fixture-visible"],
    ["session-private", "user-a", "fixture-private"],
    ["session-unreadable", "user-a", "fixture-unreadable"],
  ]) {
    await prisma.agentConversationIdentity.create({ data: { sessionId, userId, botId } });
  }
  let seq = 0;
  for (const [id, session, owner] of [
    ["visible-a", "session-a", null], ["visible-b", "session-a", null],
    ["other-user", "session-b", null], ["private", "session-private", null],
    ["unreadable", "session-unreadable", null], ["unknown", "session-unknown", null],
    ["mismatched-owner", "session-a", "fixture-private"],
  ]) {
    await prisma.agentTask.create({ data: { id: id!, shortId: `TASK-${95000 + seq++}`, title: id! } });
    await prisma.agentInitiativeState.create({ data: {
      taskId: id!, runSessionId: session, leaseOwner: owner, leaseTokenHash: "never-public",
      mandateVersion: "fixture-v1", objective: "Fixture objective", acceptanceCriteria: "Fixture acceptance",
      currentTaskRef: "TASK-95000", nextAction: "Fixture next step",
    } });
  }
  for (let i = 0; i < 41; i++) {
    await event(`a-${String(i).padStart(2, "0")}`, "visible-a", "session-a", "2026-11-16T04:00:00Z");
  }
  await event("b-old", "visible-b", "session-a", "2026-11-15T04:00:00Z");
  await event("b-new", "visible-b", "session-a", "2026-11-15T05:00:00Z");
  await event("b-other-user", "visible-b", "session-b", "2026-11-16T05:00:00Z");
  await event("b-private", "visible-b", "session-private", "2026-11-16T05:00:00Z");
  await event("b-unreadable", "visible-b", "session-unreadable", "2026-11-16T05:00:00Z");
  await event("b-unknown", "visible-b", "session-unknown", "2026-11-16T05:00:00Z");
});

async function event(id: string, taskId: string, sessionId: string, at: string) {
  await prisma.agentInitiativeEvent.create({ data: {
    id, taskId, sessionId, runId: "fixture-run", generation: 1, kind: "fixture.checkpoint",
    turnId: `turn-${id}`, triggerMessageId: `message-${id}`,
    detail: { secretUnusedDetail: "not for the inspector" }, createdAt: new Date(at),
  } });
}

after(async () => { if (!skip) { await prisma?.$disconnect(); await db?.close(); } });

test("public snapshot and every event are user/visible-bot scoped, without secrets or unused detail", { skip }, async () => {
  const rows = await listInitiatives("user-a");
  assert.deepEqual(rows.map((row) => row.taskId).sort(), ["visible-a", "visible-b"]);
  assert.deepEqual(rows.find((row) => row.taskId === "visible-b")!.events.map((e) => e.id), ["b-new", "b-old"]);
  const json = JSON.stringify(rows);
  assert.doesNotMatch(json, /never-public|leaseTokenHash|secretUnusedDetail|triggerMessageId|sessionId/);
  assert.deepEqual((await listInitiatives("user-b")).map((row) => row.taskId), ["other-user"]);
  assert.deepEqual(await listInitiatives("user-no-links"), []);
});

test("history is bounded per initiative with deterministic same-time ordering and explicit truncation", { skip }, async () => {
  const rows = await listInitiatives("user-a");
  const a = rows.find((row) => row.taskId === "visible-a")!;
  const b = rows.find((row) => row.taskId === "visible-b")!;
  assert.equal(a.events.length, 20);
  assert.equal(a.events[0].id, "a-40");
  assert.equal(a.events[19].id, "a-21");
  assert.equal(a.historyTruncated, true);
  assert.equal(b.events.length, 2);
  assert.equal(b.historyTruncated, false);
});

test("a failed visibility read fails closed rather than exposing cached rows", { skip }, async () => {
  rosterAvailable = false;
  try { await assert.rejects(listInitiatives("user-a"), /roster unavailable/); }
  finally { rosterAvailable = true; }
});
