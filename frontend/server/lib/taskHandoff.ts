/**
 * TASK-2898: assigning a card to a bot hands it over.
 *
 * When a write gives a card a new agent bot (create or reassign) and the
 * assigner isn't that bot and didn't ask to hold it, the write records
 * `task.handoff_pending` with itself. After the commit, `pumpHandoffs` sends
 * the bot one durable delivery for it: right away when the bot has no other
 * IN_PROGRESS/PLANNING card (the card moves to IN_PROGRESS), otherwise when
 * that card leaves IN_PROGRESS. Nothing else dispatches queued cards, so a
 * coordinator never needs a separate message and never double-sends.
 *
 * State lives in activity rows, latest wins per task and bot:
 *   task.handoff_pending  assigned, not yet delivered
 *   task.handoff_held     assigned with hold: parked on purpose
 *   task.handoff_claimed  the assignee picked it up itself first
 *   task.handed_off       sent (meta.triggerMessageId keys the delivery, and is the card's dispatch claim)
 * Only a card whose latest marker is pending is a candidate, so a card queued
 * before this existed, or held, never starts on its own. A per-bot advisory
 * lock and the handed_off row written before the delivery make it exactly once.
 * The delivery's receipt is the one every dispatch keeps (taskDispatchDelivery.ts):
 * refused or never started, the card goes back to QUEUED with the reason. A
 * send that provably never arrived is pending again and goes out once more.
 *
 * TASK-4789: a bot already on the card gets no notice. Its running turn is on
 * it: nothing is sent. Its turn links to it while a notice waits (say, one the
 * assigner's own message started): the notice is withdrawn. A message still on
 * its way settles nothing, since it may be cancelled or never start work.
 */

import { randomUUID } from "node:crypto";
import type { TaskPriority } from "@prisma/client";
import { priorityOrder } from "@/lib/taskStatuses";
import type { Actor } from "./agentActivity";
import { prisma } from "./prisma";
import { llmFetch } from "./llmFetch";
import { resolveLlmUrl } from "./llmUrl";
import { publicErrorText } from "./publicError";
import { recordQueuedTaskDispatch, recordRefusedDispatch, reconcileTaskDispatchDelivery, submitTaskDispatchDelivery, SYSTEM_AUTHOR } from "./taskDispatchDelivery";
import { onTaskMoved, TaskUpdateHandler, type TaskStanding, type TaskWriteContext } from "./taskWrites/handler";
import { runningTurnCard, type LlmTarget } from "./turnTasks";
import { OWNER_ROW } from "./auth/bootstrap";
import { userDirectory, UserDirectoryUnavailable, type UserDirectory } from "./identity/userDirectory";

export const HANDOFF_ACTOR: Actor = { actorType: "system", actorId: "task-handoff" };

type AuthorDeps = {
  db?: Pick<typeof prisma, "authBootstrap">;
  directory?: Pick<UserDirectory, "list">;
};

/**
 * Whose conversation a handoff runs in when no person assigned the card (a bot
 * or job writing through the task API carries no user): the installation's
 * owner, else the only user of a single-user install. Never guessed between
 * several users.
 */
export async function handoffAuthor(deps: AuthorDeps = {}): Promise<string | null> {
  const db = deps.db ?? prisma;
  const owner = await db.authBootstrap.findUnique({ where: { id: OWNER_ROW }, select: { state: true, entityId: true } }).catch(() => null);
  if (owner?.state === "done" && owner.entityId) return owner.entityId;
  try {
    const users = await (deps.directory ?? userDirectory).list();
    return users.length === 1 ? users[0] : null;
  } catch (err) {
    if (err instanceof UserDirectoryUnavailable) return null;
    throw err;
  }
}

const MARKERS = ["task.handoff_pending", "task.handoff_held", "task.handoff_claimed", "task.handed_off"] as const;
type Marker = typeof MARKERS[number];

/** Statuses an assignment can hand over; anything else is the assigner's explicit choice. */
const HANDOFF_STATUSES = new Set(["QUEUED", "IN_PROGRESS"]);
/** A bot holding one of these is busy; WAITING, REVIEW, NEEDS_USER and BLOCKED don't count. */
const ACTIVE_STATUSES = new Set(["IN_PROGRESS", "PLANNING"]);
/** Which waiting card a freed bot gets first: highest priority, then longest waiting. */
export function byHandoffOrder(a: { priority: TaskPriority; updatedAt: Date }, b: { priority: TaskPriority; updatedAt: Date }): number {
  return priorityOrder(a.priority) - priorityOrder(b.priority) || a.updatedAt.getTime() - b.updatedAt.getTime();
}

export type HandoffResult =
  | { state: "delivered"; botId: string; deliveryId: string }
  | { state: "queued_behind"; botId: string; behind: string }
  | { state: "held"; botId: string }
  /** No notice needed: the bot's running turn is on the card. */
  | { state: "already_on_it"; botId: string }
  | { state: "failed"; botId: string; reason: string };

export interface AssignmentChange {
  taskId: string;
  projectId: string | null;
  fromBotId: string | null;
  toBotId: string | null;
  status: string;
  /** The card's status before this write; omitted for a new card. */
  fromStatus?: string | null;
}

/**
 * A card brought back to live work for the bot that already owns it (a
 * reopened COMPLETED card, REVIEW sent back, BLOCKED cleared): its owner
 * isn't working it, so it is handed over like a new assignment.
 */
function returnsToOwner(change: AssignmentChange): boolean {
  const from = change.fromStatus;
  return !!from && !HANDOFF_STATUSES.has(from) && !ACTIVE_STATUSES.has(from);
}

/**
 * Inside the assigning write's run: mark the new assignment pending or held.
 * Returns the bot to pump after commit, or null when this write hands nothing over.
 */
export async function markAssignment(
  ctx: TaskWriteContext, change: AssignmentChange, hold: boolean, userId: string | null = null,
): Promise<{ botId: string; held: boolean } | null> {
  const { toBotId } = change;
  if (!toBotId) return null;
  if (toBotId === change.fromBotId && !returnsToOwner(change)) {
    // TASK-3969: the same owner, but this caller messages it itself. A handoff
    // still waiting for the bot to be free would arrive as a second message.
    if (!hold || await latestMarker(ctx.tx, change.taskId, toBotId) !== "task.handoff_pending") return null;
  }
  // The bot assigning itself is already holding the card.
  if (ctx.actor.actorType === "bot" && ctx.actor.actorId === toBotId) return null;
  if (!HANDOFF_STATUSES.has(change.status)) return null;
  await ctx.record({
    type: hold ? "task.handoff_held" : "task.handoff_pending",
    taskId: change.taskId, projectId: change.projectId,
    // TASK-3136: who assigned it, so a later pump still authors it as them,
    // in the conversation of the person whose request it was.
    meta: { botId: toBotId, assignedBy: { actorType: ctx.actor.actorType, actorId: ctx.actor.actorId }, ...(userId ? { userId } : {}) },
  });
  return { botId: toBotId, held: hold };
}

/** Inside the assignee's own write: a pending handoff it picked up itself needs no delivery. */
export async function markClaimedByAssignee(ctx: TaskWriteContext, taskId: string, ownerBotId: string | null): Promise<void> {
  if (!ownerBotId || ctx.actor.actorType !== "bot" || ctx.actor.actorId !== ownerBotId) return;
  await settlePendingHandoff(ctx, taskId, ownerBotId);
}

/** The bot has this card by another way (it started it, or a dispatch did): its waiting handoff must not follow. */
export async function settlePendingHandoff(ctx: TaskWriteContext, taskId: string, botId: string): Promise<void> {
  if (await latestMarker(ctx.tx, taskId, botId) !== "task.handoff_pending") return;
  await ctx.record({ type: "task.handoff_claimed", taskId, meta: { botId } });
}

type Db = Pick<typeof prisma, "agentActivity">;

async function latestMarkerRow(db: Db, taskId: string, botId: string) {
  return db.agentActivity.findFirst({
    where: { taskId, type: { in: [...MARKERS] }, meta: { path: ["botId"], equals: botId } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { type: true, meta: true },
  });
}

async function latestMarker(db: Db, taskId: string, botId: string): Promise<Marker | null> {
  return ((await latestMarkerRow(db, taskId, botId))?.type as Marker | undefined) ?? null;
}

/** The assigner a pending marker recorded; null on markers written before TASK-3136. */
export function markerAssigner(meta: unknown): Actor | null {
  const by = (meta as { assignedBy?: { actorType?: unknown; actorId?: unknown } } | null)?.assignedBy;
  if (!by || typeof by.actorType !== "string") return null;
  return { actorType: by.actorType as Actor["actorType"], actorId: typeof by.actorId === "string" ? by.actorId : null };
}

interface Chosen {
  id: string; shortId: string; title: string; projectId: string | null; status: string; triggerMessageId: string;
  assigner: Actor | null; userId: string | null;
}

type Waiting = { id: string; shortId: string };
type Decision = { kind: "deliver"; task: Chosen } | { kind: "busy"; behind: string; focus: Waiting } | { kind: "none" };

/** Pick and claim this bot's next handoff under the bot's advisory lock. */
async function claimNext(botId: string, ownerId: string | null, focusTaskId?: string): Promise<Decision> {
  return TaskUpdateHandler.run(HANDOFF_ACTOR, async (ctx) => {
    await ctx.tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`task-handoff:${botId}`}))`;
    const cards = await ctx.tx.agentTask.findMany({
      where: { agentBotId: botId, status: { in: ["QUEUED", "IN_PROGRESS", "PLANNING"] } },
      select: { id: true, shortId: true, title: true, projectId: true, status: true, priority: true, updatedAt: true, dispatchClaimId: true },
    });
    const pending: typeof cards = [];
    const busy: typeof cards = [];
    const markers = new Map<string, unknown>();
    for (const card of cards) {
      const marker = await latestMarkerRow(ctx.tx, card.id, botId);
      if (marker?.type === "task.handoff_pending") {
        pending.push(card);
        markers.set(card.id, marker.meta);
      } else if (ACTIVE_STATUSES.has(card.status)) busy.push(card);
    }
    if (pending.length === 0) return { kind: "none" } as const;
    // A card assigned straight into IN_PROGRESS is already the bot's current work.
    let next = pending.find((c) => c.status === "IN_PROGRESS");
    if (!next) {
      if (busy.length > 0) {
        const focus = pending.find((c) => c.id === focusTaskId);
        return focus
          ? { kind: "busy", behind: busy[0].shortId, focus } as const
          : { kind: "none" } as const;
      }
      next = [...pending].sort(byHandoffOrder)[0];
    }
    const triggerMessageId = randomUUID();
    const started = await ctx.writeStatus({
      taskId: next.id, data: { status: "IN_PROGRESS", dispatchClaimId: triggerMessageId },
      guard: { status: next.status, agentBotId: botId, dispatchClaimId: next.dispatchClaimId },
      reason: "handoff",
    });
    if (!started) return { kind: "none" } as const;
    const meta = markers.get(next.id);
    const assigner = markerAssigner(meta);
    const marked = (meta as { userId?: unknown } | null)?.userId;
    const userId = typeof marked === "string" ? marked : ownerId;
    await ctx.record({
      type: "task.handed_off", taskId: next.id, projectId: next.projectId,
      meta: { botId, triggerMessageId, authorBotId: handoffSender(assigner).authorBotId ?? SYSTEM_AUTHOR, ...(userId ? { userId } : {}) },
    });
    return { kind: "deliver", task: { ...next, triggerMessageId, assigner, userId } } as const;
  });
}

export function handoffMessage(task: { shortId: string; title: string }, assignedBy: string): string {
  return [
    `${task.shortId} "${task.title}" is assigned to you by ${assignedBy}, and it's yours now.`,
    "Read the card, link this turn to it and start.",
    "Assignment is the handoff: no separate message is coming.",
  ].join(" ");
}

/** TASK-4789: whether the bot's running turn is on this card. False when llm-bawt can't be read: an extra notice beats a card nobody told the bot about. */
async function turnIsOn(botId: string, card: Waiting, target: LlmTarget): Promise<boolean> {
  const { ref } = await runningTurnCard(botId, target);
  return ref === card.shortId || ref === card.id;
}

/** Drop the claim a handoff took, if the card still holds it: the bot has the card, so no dead delivery may requeue it. */
async function releaseHandoffClaim(ctx: TaskWriteContext, taskId: string, botId: string, claimId: string): Promise<void> {
  await ctx.writeStatus({
    taskId, data: { status: "IN_PROGRESS", dispatchClaimId: null },
    guard: { status: "IN_PROGRESS", agentBotId: botId, dispatchClaimId: claimId },
  });
}

export interface PumpOptions {
  /** The card this write assigned, so its result is reported even while it waits. */
  focusTaskId?: string;
  llmUrl?: string;
  fetchImpl?: typeof fetch;
  /** Stands in for the installation owner in tests. */
  ownerId?: string;
}

/**
 * Hand this bot its next pending card, if it's free. Called after the commit
 * of an assignment or of a write that took a card out of IN_PROGRESS.
 * Returns the focus card's result (or the delivered card's when no focus).
 */
export async function pumpHandoffs(botId: string, options: PumpOptions = {}): Promise<HandoffResult | null> {
  const decision = await claimNext(botId, options.ownerId ?? await handoffAuthor(), options.focusTaskId);
  if (decision.kind === "none") return null;
  const target = { llmUrl: options.llmUrl, fetchImpl: options.fetchImpl };
  if (decision.kind === "busy") {
    if (!await turnIsOn(botId, decision.focus, target)) return { state: "queued_behind", botId, behind: decision.behind };
    await TaskUpdateHandler.run({ actorType: "bot", actorId: botId }, async (ctx) => {
      await settlePendingHandoff(ctx, decision.focus.id, botId);
      await ctx.startWork(decision.focus.id);
    });
    return { state: "already_on_it", botId };
  }
  const { task } = decision;
  if (await turnIsOn(botId, task, target)) {
    await TaskUpdateHandler.run(HANDOFF_ACTOR, async (ctx) => {
      await releaseHandoffClaim(ctx, task.id, botId, task.triggerMessageId);
      await ctx.record({ type: "task.handoff_claimed", taskId: task.id, projectId: task.projectId, meta: { botId } });
    });
    return options.focusTaskId && options.focusTaskId !== task.id
      ? { state: "queued_behind", botId, behind: task.shortId }
      : { state: "already_on_it", botId };
  }
  const { userId, triggerMessageId } = task;
  // TASK-3136: authored by whoever assigned this card (recorded on its marker),
  // not by the write that happened to free the bot.
  const by = handoffSender(task.assigner);
  const refused = async (reason: string): Promise<HandoffResult> => {
    await TaskUpdateHandler.run(HANDOFF_ACTOR, (ctx) => recordRefusedDispatch(ctx, task.id, {
      botId, userId: userId ?? "", triggerMessageId, authorBotId: by.authorBotId ?? SYSTEM_AUTHOR,
      origin: "handoff", claimId: triggerMessageId, reason,
    }));
    return { state: "failed", botId, reason };
  };
  if (!userId) return refused("No user to author the handoff delivery");
  const submission = await submitTaskDispatchDelivery(options.llmUrl ?? await resolveLlmUrl(), {
    botId, userId, triggerMessageId,
    message: handoffMessage(task, task.assigner ? assignedByLabel(task.assigner) : "the task board"), origin: "handoff",
    ...by,
    taskShortId: task.shortId, projectId: task.projectId ?? undefined,
  }, { fetchImpl: options.fetchImpl });
  if (submission.kind === "not_durable") return refused("The bot takes no durable agent turns");
  if (submission.kind === "rejected") return refused(submission.reason);
  // It may have been admitted: keep the claim; sweepTaskDispatches (or a read) settles it.
  if (submission.kind === "uncertain") return { state: "failed", botId, reason: submission.reason };
  await recordQueuedTaskDispatch(task.id, { ...submission.receipt, claimId: triggerMessageId });
  const result: HandoffResult = { state: "delivered", botId, deliveryId: submission.receipt.deliveryId };
  if (options.focusTaskId && options.focusTaskId !== task.id) {
    // The bot was free for an older pending card first; the focus card waits behind it.
    return { state: "queued_behind", botId, behind: task.shortId };
  }
  return result;
}

/** TASK-2898: the result of the handoff this write's assignment asked for, if any. */
export async function handoffAfterAssignment(
  mark: { botId: string; held: boolean } | null, taskId: string,
): Promise<HandoffResult | null> {
  if (!mark) return null;
  if (mark.held) return { state: "held", botId: mark.botId };
  try {
    return await pumpHandoffs(mark.botId, { focusTaskId: taskId });
  } catch (err) {
    console.error("[task-handoff] assignment handoff failed", { taskId, botId: mark.botId, err });
    return { state: "failed", botId: mark.botId, reason: publicErrorText(err, "task handoff", "Handoff failed") };
  }
}

/** The request's `hold` value: absent or a boolean; anything else is an error message. */
export function parseHold(value: unknown): { ok: true; hold: boolean } | { ok: false; error: string } {
  if (value === undefined || value === null) return { ok: true, hold: false };
  if (typeof value === "boolean") return { ok: true, hold: value };
  return { ok: false, error: "hold must be true or false" };
}

/**
 * Who a handoff delivery reads as. A bot's assignment is that bot's. Anything
 * else is System: nobody typed this text, so it never reads as a person's own
 * message (TASK-3851); it names who assigned the card.
 */
export function handoffSender(assigner: Actor | null): { authorBotId?: string; systemNotice?: boolean } {
  if (assigner?.actorType === "bot" && assigner.actorId) return { authorBotId: assigner.actorId };
  return { systemNotice: true };
}

/** How the handoff message names the assigner. */
export function assignedByLabel(actor: Actor): string {
  if (actor.actorType === "bot" && actor.actorId) return actor.actorId;
  if (actor.actorType === "user" && actor.actorId) return actor.actorId;
  return "the task board";
}

/**
 * The bot whose current work this write ended (its IN_PROGRESS/PLANNING card
 * left that status or moved to another bot), so its next pending card can go.
 */
export function freedBot(before: TaskStanding, after: TaskStanding): string | null {
  if (!before.botId || !ACTIVE_STATUSES.has(before.status)) return null;
  if (after.botId === before.botId && ACTIVE_STATUSES.has(after.status)) return null;
  return before.botId;
}

/** Statuses that end a card: a delivery still waiting for it is stale. */
const CLOSED_STATUSES = new Set(["COMPLETED", "CANCELLED", "DELETED"]);

/**
 * TASK-3257: the bot whose waiting delivery for this card went stale with
 * this write (the card closed, or moved to another bot), else null.
 */
export function staleHandoffBot(
  before: TaskStanding, after: TaskStanding,
): string | null {
  if (!before.botId) return null;
  if (after.botId !== before.botId) return before.botId;
  return CLOSED_STATUSES.has(after.status) && !CLOSED_STATUSES.has(before.status) ? before.botId : null;
}

/**
 * Cancel the last delivery this card sent [botId], a handoff or a dispatch, if
 * it hasn't started yet. After a restart a handoff waited behind other work
 * and arrived as a full turn for a card that was already closed. A delivery
 * that already started (409) or is gone (404) is left alone.
 */
export async function withdrawStaleDelivery(
  taskId: string, botId: string,
  options: LlmTarget & { db?: Db } = {},
): Promise<string | null> {
  const receipt = await latestDispatchReceipt(options.db ?? prisma, taskId, botId);
  return receipt ? cancelDelivery(receipt.deliveryId, options) : null;
}

/** The last delivery this card sent the bot, while its receipt says it is still waiting. */
async function latestDispatchReceipt(db: Db, taskId: string, botId: string): Promise<(Record<string, unknown> & { deliveryId: string }) | null> {
  const row = await db.agentActivity.findFirst({
    where: { taskId, type: "task.dispatch_delivery", meta: { path: ["botId"], equals: botId } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { meta: true },
  });
  const meta = (row?.meta ?? {}) as Record<string, unknown>;
  const { deliveryId, status } = meta;
  return typeof deliveryId === "string" && deliveryId && status === "queued" ? { ...meta, deliveryId } : null;
}

/** Its id once cancelled; null when it already started (409) or is gone (404). `quiet` sends its sender no notice. */
async function cancelDelivery(deliveryId: string, options: LlmTarget & { quiet?: boolean }): Promise<string | null> {
  const base = (options.llmUrl ?? await resolveLlmUrl()).replace(/\/+$/, "");
  const res = await llmFetch(null,
    `${base}/v1/inter-bot-deliveries/${encodeURIComponent(deliveryId)}/cancel${options.quiet ? "?notify=false" : ""}`,
    { method: "POST", timeoutMs: 10_000, fetchImpl: options.fetchImpl },
  );
  return res.ok ? deliveryId : null;
}

/**
 * TASK-4789: the assignee linked its running turn to the card, so a notice of
 * it still waiting would only start an empty turn. Withdraw the notice and
 * keep the card with the bot. The turn the notice itself started (known by its
 * trigger message: a delivery's turn links without a turn id), and any
 * dispatch a person asked for, are left alone.
 */
export async function withdrawOvertakenHandoff(
  taskId: string, botId: string, turnTriggerMessageId: string, options: LlmTarget = {},
): Promise<string | null> {
  const receipt = await latestDispatchReceipt(prisma, taskId, botId);
  if (!receipt || receipt.origin !== "handoff" || receipt.triggerMessageId === turnTriggerMessageId.toLowerCase()) return null;
  const { claimId, deliveryId } = receipt;
  // First the claim, then the delivery: a cancelled delivery with its claim requeues the card.
  if (typeof claimId === "string") {
    await TaskUpdateHandler.run(HANDOFF_ACTOR, (ctx) => releaseHandoffClaim(ctx, taskId, botId, claimId));
  }
  const withdrawn = await cancelDelivery(deliveryId, { ...options, quiet: true });
  if (withdrawn) await reconcileTaskDispatchDelivery(taskId);
  return withdrawn;
}

/**
 * Whoever moved the card and however: withdraw what is still on its way to a
 * bot that lost it, and hand a freed bot its next pending card.
 */
onTaskMoved(({ taskId, before, after }) => {
  const stale = staleHandoffBot(before, after);
  if (stale) {
    void withdrawStaleDelivery(taskId, stale).catch((err) => {
      console.error("[task-handoff] stale delivery withdrawal failed", { taskId, botId: stale, err });
    });
  }
  const freed = freedBot(before, after);
  if (freed) {
    void pumpHandoffs(freed).catch((err) => {
      console.error("[task-handoff] pump failed", { botId: freed, err });
    });
  }
});
