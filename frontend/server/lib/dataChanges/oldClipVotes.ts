import type { Prisma } from "@prisma/client";

/**
 * Animation votes given before the feedback list existed (v0.1.213 to v0.1.216)
 * stayed in AvatarClipVote, which nothing reads. Move them into Feedback, in the
 * shape routes/avatar-clip-votes.ts writes. One statement, so a vote is never in
 * both tables or neither, and one the user deleted later never comes back.
 */
export async function moveOldClipVotes(tx: Prisma.TransactionClient): Promise<void> {
  await tx.$executeRaw`
    WITH moved AS (DELETE FROM "AvatarClipVote" RETURNING *)
    INSERT INTO "Feedback" ("id", "text", "page", "subjectKind", "subjectScope", "subjectId", "subjectLabel",
      "rating", "imageAssetId", "details", "botSlug", "userId", "createdAt", "updatedAt")
    SELECT "id", COALESCE("note", ''), '/avatar', 'avatar_clip', "modelPath", "clipId", "clipLabel",
      "verdict", "imageAssetId",
      jsonb_strip_nulls(jsonb_build_object('slot', "slot", 'speed', "speed", 'reasons', to_jsonb("reasons"),
        'spokenText', "spokenText", 'decisionId', "decisionId", 'speedStepped', "speedStepped")),
      "botSlug", "userId", "createdAt", "createdAt"
    FROM moved
    ON CONFLICT ("id") DO NOTHING`;
}
