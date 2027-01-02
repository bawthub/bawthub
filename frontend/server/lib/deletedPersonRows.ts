/**
 * TASK-4766: remove what a person leaves in BawtHub's database when they
 * delete their account (accountDeletion.ts). llm-bawt removes its own half.
 *
 * Every column in schema.prisma that can name a person is classified in
 * PERSON_COLUMNS, and deletedPersonRows.test.ts fails when a new one isn't.
 *
 * - delete: rows that are the person's own.
 * - cascade: removed by the foreign key to the sign-in (AuthUser) row.
 * - redact: records of work and changes that stay. The person's id becomes
 *   GONE, and text they typed into the record goes.
 * - keep: never holds a person's id; the reason is beside it.
 *
 * Cards, projects and reviews are shared work and stay as written.
 */

import { Prisma } from "@prisma/client";

/** Replaces a deleted person's id on records that stay. The same word as llm-bawt's person_erasure/rules.py. */
export const GONE = "deleted-user";

export type PersonColumnAction = "delete" | "cascade" | "redact" | "keep";

/** `Model.field` for every column that names a person, or looks as if it might. */
export const PERSON_COLUMNS: Readonly<Record<string, PersonColumnAction>> = {
  "UserPreference.entityId": "delete",
  "NavigationAdmin.entityId": "delete",
  "NavShortcut.entityId": "delete",
  "WebPushSubscription.entityId": "delete",
  "BotReplyNotification.entityId": "delete",
  "VoiceProfile.userId": "delete",
  "CallLogEntry.userId": "delete",
  "AvatarClipVote.userId": "delete",
  "Feedback.userId": "delete",
  "AgentTaskSession.userId": "delete",
  "AgentConversationIdentity.userId": "delete",
  "AuthVerification.identifier": "delete",
  "AuthVerification.value": "delete",
  "AuthSession.impersonatedBy": "delete",
  "AuthUser.entityId": "delete",

  "AuthSession.userId": "cascade",
  "AuthAccount.userId": "cascade",
  "AuthPasskey.userId": "cascade",
  "AuthPersonalToken.userId": "cascade",
  "AuthOAuthClient.userId": "cascade",
  "AuthOAuthRefreshToken.userId": "cascade",
  "AuthOAuthAccessToken.userId": "cascade",
  "AuthOAuthConsent.userId": "cascade",
  "BotInspectionSession.ownerId": "cascade",

  "NavConfigRevision.authorId": "redact",
  "AgentTaskReview.actorId": "redact",
  "AgentTaskReviewFinding.resolvedByActorId": "redact",
  "AgentTaskTextRevision.actorId": "redact",
  "AgentActivity.actorId": "redact",
  "AgentActivity.meta": "redact",
  "AgentInitiativeState.heldBy": "redact",
  "AgentInitiativeEvent.outcome": "redact",
  "Feedback.fixedBy": "redact",
  "AuthSettings.homeNetwork": "redact",
  // Cleared or passed on with owner setup, under its lock (accountDeletion.ts).
  "AuthBootstrap.entityId": "redact",

  // A browser's name or a person's kind, never who they are.
  "WebPushSubscription.userAgent": "keep",
  "AuthSession.userAgent": "keep",
  "AgentTaskReview.actorType": "keep",
  "AgentTaskReviewFinding.resolvedByActorType": "keep",
  "AgentTaskTextRevision.actorType": "keep",
  "AgentActivity.actorType": "keep",
  // A bot, or the model it ran on.
  "ManagedWorkspace.ownerBotId": "keep",
  "AgentTaskReview.authorModel": "keep",
  "AgentTaskReview.authorProvider": "keep",
  // A random id for one run.
  "AgentInitiativeState.leaseOwner": "keep",
  // Ids of other records.
  "AgentTaskReviewFinding.resolvedByReviewId": "keep",
  "AuthOAuthRefreshToken.authorizationCodeId": "keep",
  "AuthOAuthAccessToken.authorizationCodeId": "keep",
  // Names of claims an app asked for, not their values.
  "AuthOAuthRefreshToken.requestedUserInfoClaims": "keep",
  "AuthOAuthAccessToken.requestedUserInfoClaims": "keep",
  "AuthOAuthConsent.requestedUserInfoClaims": "keep",
};

type Tx = Prisma.TransactionClient;

/** What people type into an activity entry; the rest of `meta` is ids, states and counts. */
const TYPED_META = ["title", "newTitle", "waitingReason", "blockedReason", "instruction"];

/** Keys of an activity entry's `meta` that can hold a person's id. */
const PERSON_META = ["userId", "assignedBy", "from", "to"];

const contains = (id: string) => `%${id.replace(/[\\%_]/g, "\\$&")}%`;

/**
 * In an order the foreign keys allow, the sign-in last. Every step finds
 * nothing when run again, so an interrupted deletion can start over.
 */
const STEPS: ReadonlyArray<[columns: string[], step: (tx: Tx, id: string) => Promise<unknown>]> = [
  [["UserPreference.entityId"], (tx, entityId) => tx.userPreference.deleteMany({ where: { entityId } })],
  [["NavigationAdmin.entityId"], (tx, entityId) => tx.navigationAdmin.deleteMany({ where: { entityId } })],
  [["NavShortcut.entityId"], (tx, entityId) => tx.navShortcut.deleteMany({ where: { entityId } })],
  [["WebPushSubscription.entityId"], (tx, entityId) => tx.webPushSubscription.deleteMany({ where: { entityId } })],
  [["BotReplyNotification.entityId"], (tx, entityId) => tx.botReplyNotification.deleteMany({ where: { entityId } })],
  [["VoiceProfile.userId"], (tx, userId) => tx.voiceProfile.deleteMany({ where: { userId } })],
  [["CallLogEntry.userId"], (tx, userId) => tx.callLogEntry.deleteMany({ where: { userId } })],
  [["AvatarClipVote.userId"], (tx, userId) => tx.avatarClipVote.deleteMany({ where: { userId } })],
  [["Feedback.userId"], (tx, userId) => tx.feedback.deleteMany({ where: { userId } })],
  // Links from cards to chats (and their turns, by cascade) before the chat's own row they Restrict on.
  [["AgentTaskSession.userId"], (tx, userId) => tx.agentTaskSession.deleteMany({ where: { OR: [{ userId }, { identity: { userId } }] } })],
  [["AgentConversationIdentity.userId"], (tx, userId) => tx.agentConversationIdentity.deleteMany({ where: { userId } })],

  [["NavConfigRevision.authorId"], (tx, authorId) => tx.navConfigRevision.updateMany({ where: { authorId }, data: { authorId: GONE } })],
  // Without the retry key, which is unique per person and card: two deleted people may share one.
  [["AgentTaskReview.actorId"], (tx, actorId) => tx.agentTaskReview.updateMany({
    where: { actorType: "user", actorId }, data: { actorId: GONE, idempotencyKey: null } })],
  [["AgentTaskReviewFinding.resolvedByActorId"], (tx, id) => tx.agentTaskReviewFinding.updateMany({
    where: { resolvedByActorType: "user", resolvedByActorId: id }, data: { resolvedByActorId: GONE } })],
  [["AgentTaskTextRevision.actorId"], (tx, actorId) => tx.agentTaskTextRevision.updateMany({
    where: { actorType: "user", actorId }, data: { actorId: GONE } })],
  [["AgentActivity.actorId"], (tx, id) => tx.$executeRaw`
    UPDATE "AgentActivity" SET "actorId" = ${GONE},
      meta = CASE WHEN jsonb_typeof(meta) = 'object' THEN meta - ${TYPED_META}::text[] ELSE meta END
    WHERE "actorType" = 'user' AND "actorId" = ${id}`],
  // Anyone's entries that name this person, such as who a card was handed to.
  [["AgentActivity.meta"], async (tx, id) => {
    for (const key of PERSON_META) {
      await tx.$executeRaw`
        UPDATE "AgentActivity" SET meta = jsonb_set(meta, ARRAY[${key}::text], to_jsonb(${GONE}::text))
        WHERE jsonb_typeof(meta) = 'object' AND meta->>${key}::text = ${id}`;
    }
  }],
  [["AgentInitiativeState.heldBy"], (tx, heldBy) => tx.agentInitiativeState.updateMany({
    where: { heldBy }, data: { heldBy: GONE, holdReason: null } })],
  [["AgentInitiativeEvent.outcome"], (tx, outcome) => tx.agentInitiativeEvent.updateMany({
    where: { kind: { startsWith: "control." }, outcome }, data: { outcome: GONE, detail: Prisma.DbNull } })],
  [["Feedback.fixedBy"], (tx, fixedBy) => tx.feedback.updateMany({ where: { fixedBy }, data: { fixedBy: GONE } })],

  // These name the sign-in row, not the person's id, so they run while it is still there.
  [["AuthVerification.identifier", "AuthVerification.value"], async (tx, entityId) => {
    const account = await tx.authUser.findUnique({ where: { entityId }, select: { id: true } });
    await tx.$executeRaw`
      DELETE FROM "AuthVerification"
      WHERE right(identifier, ${entityId.length + 1}::int) = ${`:${entityId}`}
        OR (${account?.id ?? null}::text IS NOT NULL AND value LIKE ${contains(account?.id ?? "")})`;
  }],
  [["AuthSession.impersonatedBy"], async (tx, entityId) => {
    const account = await tx.authUser.findUnique({ where: { entityId }, select: { id: true } });
    if (account) await tx.authSession.deleteMany({ where: { impersonatedBy: account.id } });
  }],
  [["AuthSettings.homeNetwork"], async (tx, entityId) => {
    const account = await tx.authUser.findUnique({ where: { entityId }, select: { id: true } });
    if (!account) return;
    await tx.$executeRaw`
      UPDATE "AuthSettings" SET revision = revision + 1, "updatedAt" = now(),
        "homeNetwork" = jsonb_set("homeNetwork", '{excludedUserIds}', ("homeNetwork"->'excludedUserIds') - ${account.id}::text)
      WHERE jsonb_typeof("homeNetwork"->'excludedUserIds') = 'array' AND ("homeNetwork"->'excludedUserIds') ? ${account.id}::text`;
  }],
  [["AuthUser.entityId"], (tx, entityId) => tx.authUser.deleteMany({ where: { entityId } })],
];

/** Delete or redact every row naming this person. Runs in the caller's transaction. */
export async function removeDeletedPersonRows(tx: Tx, entityId: string): Promise<void> {
  for (const [, step] of STEPS) await step(tx, entityId);
}

/** For the test: the columns STEPS handles. */
export const HANDLED_COLUMNS: readonly string[] = STEPS.flatMap(([columns]) => columns);
