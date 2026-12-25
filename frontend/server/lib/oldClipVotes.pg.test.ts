// Real migrations. Set TENANT_PG_TEST_URL to a THROWAWAY cluster; skipped otherwise.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "./pgTestDatabase";

let db: PgTestDatabase | undefined;
let prisma: typeof import("./prisma")["prisma"];
let moveOldClipVotes: typeof import("./oldClipVotes")["moveOldClipVotes"];

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t3988votes");
  process.env.DATABASE_URL = db.url;
  ({ prisma } = await import("./prisma"));
  ({ moveOldClipVotes } = await import("./oldClipVotes"));
});
after(async () => {
  if (skip) return;
  await prisma.$disconnect();
  await db?.close();
});

test("old clip votes move into Feedback once, and a deleted one stays deleted", { skip }, async () => {
  const { feedbackToVote } = await import("../routes/avatar-clip-votes");
  const vote = { modelPath: "/models/A.vrm", clipId: "wave", clipLabel: "Wave", slot: "gesture", speed: 1.25, verdict: "down", userId: "alex" };
  const createdAt = new Date("2026-12-20T04:00:00Z");
  await prisma.avatarClipVote.createMany({ data: [
    { ...vote, id: "v1", reasons: ["too_fast"], note: "too quick", decisionId: "d1", speedStepped: true, createdAt },
    { ...vote, id: "v2", reasons: [], createdAt },
  ] });
  // v2 was already copied by hand, and has since been answered.
  await prisma.feedback.create({ data: { id: "v2", page: "/avatar", userId: "alex", status: "done", rating: "down" } });

  assert.equal(await moveOldClipVotes(), 1);
  assert.equal(await prisma.avatarClipVote.count(), 0);
  const moved = feedbackToVote(await prisma.feedback.findUniqueOrThrow({ where: { id: "v1" } }));
  assert.deepEqual(moved, {
    ...vote, id: "v1", reasons: ["too_fast"], note: "too quick", spokenText: null, decisionId: "d1",
    imageAssetId: null, speedStepped: true, botSlug: null, status: "open", fixNote: null, createdAt,
  });
  assert.equal((await prisma.feedback.findUniqueOrThrow({ where: { id: "v2" } })).status, "done");

  await prisma.feedback.delete({ where: { id: "v1" } });
  assert.equal(await moveOldClipVotes(), 0);
  assert.equal(await prisma.feedback.count({ where: { id: "v1" } }), 0);
});
