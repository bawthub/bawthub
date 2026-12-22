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
 *   task.handed_off       delivered (meta.triggerMessageId keys the delivery)
 * Only a card whose latest marker is pending is a candidate, so a card queued
 * before this existed, or held, never starts on its own. A per-bot advisory
 * lock and the handed_off row written before the delivery make it exactly once.
 */

import { randomUUID } from "node:crypto";
import type { TaskPriority } from "@prisma/client";
import type { Actor } from "./agentActivity";
import { prisma } from "./prisma";
import { resolveLlmUrl } from "./llmUrl";
import { submitTaskDispatchDelivery } from "./taskDispatchDelivery";
import { TaskUpdateHandler, type TaskWriteContext } from "./taskWrites/handler";
import { OWNER_ROW } from "./auth/bootstrap";
import { userDirectory, UserDirectoryUnavailable, type UserDirectory } from "./identity/userDirectory";
import type { SignInStatus } from "./identity/requestUser";

export const HANDOFF_ACTOR: Actor = { actorType: "system", actorId: "task-handoff" };

type AuthorDeps = {
  db?: Pick<typeof prisma, "authBootstrap">;
  directory?: Pick<UserDirectory, "list">;
};

/**
 * The person a handoff delivery is authored as (llm-bawt deliveries need one).
 * The request's user when there is one. A bot or job writing through the task
 * API is a service caller and carries no user, so its assignments are authored
 * as the installation's owner, else the only user of a single-user install.
 * Never guessed between several users.
 */
/**
 * Whether a userless assignment may fall back to the owner. A verified service
 * caller always may. With sign-in off or in enroll, a bearer-only request (a
 * bot's task tool without an explicit bot_id) sets no service caller, but
 * those modes keep single-operator trust (see requestUserIsAdmin), so it may too.
 */
export function ownerMayAuthor(hasServiceCaller: boolean, signIn: SignInStatus): boolean {
  return hasServiceCaller || signIn === "off" || signIn === "enroll";
}

export async function handoffAuthor(requestUserId: string | null, fromService: boolean, deps: AuthorDeps = {}): Promise<string | null> {
  if (requestUserId) return requestUserId;
  if (!fromService) return null;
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
/** A bot holding one of these is busy; WAITING, REVIEW and BLOCKED don't count. */
const ACTIVE_STATUSES = new Set(["IN_PROGRESS", "PLANNING"]);
const PRIORITY_ORDER: Record<TaskPriority, number> = { URGENT: 0, HIGH: 1, MEDIUM: 2, LOW: 3, NONE: 4 };
/** Which waiting card a freed bot gets first: highest priority, then longest waiting. */
export function byHandoffOrder(a: { priority: TaskPriority; updatedAt: Date }, b: { priority: TaskPriority; updatedAt: Date }): number {
  return PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority] || a.updatedAt.getTime() - b.updatedAt.getTime();
}

export type HandoffResult =
  | { state: "delivered"; botId: string; deliveryId: string }
  | { state: "queued_behind"; botId: string; behind: string }
  | { state: "held"; botId: string }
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
  ctx: TaskWriteContext, change: AssignmentChange, hold: boolean,
): Promise<{ botId: string; held: boolean } | null> {
  const { toBotId } = change;
  if (!toBotId || (toBotId === change.fromBotId && !returnsToOwner(change))) return null;
  // The bot assigning itself is already holding the card.
  if (ctx.actor.actorType === "bot" && ctx.actor.actorId === toBotId) return null;
  if (!HANDOFF_STATUSES.has(change.status)) return null;
  await ctx.record({
    type: hold ? "task.handoff_held" : "task.handoff_pending",
    taskId: change.taskId, projectId: change.projectId,
    // TASK-3136: who assigned it, so a later pump still authors it as them.
    meta: { botId: toBotId, assignedBy: { actorType: ctx.actor.actorType, actorId: ctx.actor.actorId } },
  });
  return { botId: toBotId, held: hold };
}

/** Inside the assignee's own write: a pending handoff it picked up itself needs no delivery. */
export async function markClaimedByAssignee(ctx: TaskWriteContext, taskId: string, ownerBotId: string | null): Promise<void> {
  if (!ownerBotId || ctx.actor.actorType !== "bot" || ctx.actor.actorId !== ownerBotId) return;
  const latest = await latestMarker(ctx.tx, taskId, ownerBotId);
  if (latest !== "task.handoff_pending") return;
  await ctx.record({ type: "task.handoff_claimed", taskId, meta: { botId: ownerBotId } });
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
  assigner: Actor | null;
}

type Decision = { kind: "deliver"; task: Chosen } | { kind: "busy"; behind: string } | { kind: "none" };

/** Pick and claim this bot's next handoff under the bot's advisory lock. */
async function claimNext(botId: string, focusTaskId?: string): Promise<Decision> {
  return TaskUpdateHandler.run(HANDOFF_ACTOR, async (ctx) => {
    await ctx.tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`task-handoff:${botId}`}))`;
    const cards = await ctx.tx.agentTask.findMany({
      where: { agentBotId: botId, status: { in: ["QUEUED", "IN_PROGRESS", "PLANNING"] } },
      select: { id: true, shortId: true, title: true, projectId: true, status: true, priority: true, updatedAt: true },
    });
    const pending: typeof cards = [];
    const busy: typeof cards = [];
    const assigners = new Map<string, Actor | null>();
    for (const card of cards) {
      const marker = await latestMarkerRow(ctx.tx, card.id, botId);
      if (marker?.type === "task.handoff_pending") {
        pending.push(card);
        assigners.set(card.id, markerAssigner(marker.meta));
      } else if (ACTIVE_STATUSES.has(card.status)) busy.push(card);
    }
    if (pending.length === 0) return { kind: "none" } as const;
    // A card assigned straight into IN_PROGRESS is already the bot's current work.
    let next = pending.find((c) => c.status === "IN_PROGRESS");
    if (!next) {
      if (busy.length > 0) {
        const focus = pending.some((c) => c.id === focusTaskId);
        return focus ? { kind: "busy", behind: busy[0].shortId } as const : { kind: "none" } as const;
      }
      next = [...pending].sort(byHandoffOrder)[0];
      const started = await ctx.writeStatus({
        taskId: next.id, data: { status: "IN_PROGRESS" }, guard: { status: "QUEUED", agentBotId: botId },
      });
      if (!started) return { kind: "none" } as const;
      await ctx.record({
        type: "task.status_changed", taskId: next.id, projectId: next.projectId,
        meta: { from: "QUEUED", to: "IN_PROGRESS", reason: "handoff" },
      });
    }
    const triggerMessageId = randomUUID();
    await ctx.record({
      type: "task.handed_off", taskId: next.id, projectId: next.projectId,
      meta: { botId, triggerMessageId },
    });
    return { kind: "deliver", task: { ...next, triggerMessageId, assigner: assigners.get(next.id) ?? null } } as const;
  });
}

export function handoffMessage(task: { shortId: string; title: string }, assignedBy: string): string {
  return [
    `${task.shortId} "${task.title}" is assigned to you by ${assignedBy}, and it's yours now.`,
    `Read it with tasks_get_context(task_id="${task.shortId}"), link this turn to it and start.`,
    "Assignment is the handoff: no separate message is coming.",
  ].join(" ");
}

export interface PumpOptions {
  /** The human the delivery is authored as (llm-bawt deliveries need one). */
  userId: string | null;
  assignedBy: string;
  /** The card this write assigned, so its result is reported even while it waits. */
  focusTaskId?: string;
  llmUrl?: string;
  fetchImpl?: typeof fetch;
}

/**
 * Hand this bot its next pending card, if it's free. Called after the commit
 * of an assignment or of a write that took a card out of IN_PROGRESS.
 * Returns the focus card's result (or the delivered card's when no focus).
 */
export async function pumpHandoffs(botId: string, options: PumpOptions): Promise<HandoffResult | null> {
  const decision = await claimNext(botId, options.focusTaskId);
  if (decision.kind === "none") return null;
  if (decision.kind === "busy") return { state: "queued_behind", botId, behind: decision.behind };
  const { task } = decision;
  const fail = async (reason: string): Promise<HandoffResult> => {
    await TaskUpdateHandler.run(HANDOFF_ACTOR, (ctx) => ctx.record({
      type: "task.handoff_failed", taskId: task.id, projectId: task.projectId,
      meta: { botId, triggerMessageId: task.triggerMessageId, reason },
    }));
    return { state: "failed", botId, reason };
  };
  if (!options.userId) return fail("No user to author the handoff delivery");
  // TASK-3136: authored by whoever assigned this card (recorded on its marker),
  // not by the write that happened to free the bot. Legacy markers keep the caller's label.
  const by = handoffSender(task.assigner);
  const submission = await submitTaskDispatchDelivery(options.llmUrl ?? await resolveLlmUrl(), {
    botId, userId: options.userId, triggerMessageId: task.triggerMessageId,
    message: handoffMessage(task, task.assigner ? assignedByLabel(task.assigner) : options.assignedBy), origin: "handoff",
    ...by,
    taskShortId: task.shortId, projectId: task.projectId ?? undefined,
  }, { fetchImpl: options.fetchImpl });
  if (submission.kind !== "queued") {
    return fail(submission.kind === "not_durable" ? "The bot takes no durable agent turns" : submission.reason);
  }
  await TaskUpdateHandler.run(HANDOFF_ACTOR, (ctx) => ctx.record({
    type: "task.handoff_delivery", taskId: task.id, projectId: task.projectId,
    meta: { botId, triggerMessageId: task.triggerMessageId, deliveryId: submission.receipt.deliveryId },
  }));
  const result: HandoffResult = { state: "delivered", botId, deliveryId: submission.receipt.deliveryId };
  if (options.focusTaskId && options.focusTaskId !== task.id) {
    // The bot was free for an older pending card first; the focus card waits behind it.
    return { state: "queued_behind", botId, behind: task.shortId };
  }
  return result;
}

/** The request's `hold` value: absent or a boolean; anything else is an error message. */
export function parseHold(value: unknown): { ok: true; hold: boolean } | { ok: false; error: string } {
  if (value === undefined || value === null) return { ok: true, hold: false };
  if (typeof value === "boolean") return { ok: true, hold: value };
  return { ok: false, error: "hold must be true or false" };
}

/**
 * Who a handoff delivery reads as. A bot's assignment is that bot's; a person's
 * is theirs (the default user-authored delivery); a board or job with no actor
 * is System, never the owner. Legacy markers (no assigner) keep the old default.
 */
export function handoffSender(assigner: Actor | null): { authorBotId?: string; systemNotice?: boolean } {
  if (!assigner) return {};
  if (assigner.actorType === "bot" && assigner.actorId) return { authorBotId: assigner.actorId };
  if (assigner.actorType === "user" && assigner.actorId) return {};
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
export function freedBot(before: { status: string; botId: string | null }, after: { status: string; botId: string | null }): string | null {
  if (!before.botId || !ACTIVE_STATUSES.has(before.status)) return null;
  if (after.botId === before.botId && ACTIVE_STATUSES.has(after.status)) return null;
  return before.botId;
}

/** Statuses that end a card: a handoff still waiting for it is stale. */
const CLOSED_STATUSES = new Set(["COMPLETED", "CANCELLED"]);

/**
 * TASK-3257: the bot whose handoff delivery for this card went stale with
 * this write (the card closed, or moved to another bot), else null.
 */
export function staleHandoffBot(
  before: { status: string; botId: string | null }, after: { status: string; botId: string | null },
): string | null {
  if (!before.botId) return null;
  if (after.botId !== before.botId) return before.botId;
  return CLOSED_STATUSES.has(after.status) && !CLOSED_STATUSES.has(before.status) ? before.botId : null;
}

/**
 * Cancel the handoff delivery this card sent [botId] if it hasn't started yet.
 * After a restart a handoff waited behind other work and arrived as a full
 * turn for a card that was already closed. A delivery that already started
 * (409) or is gone (404) is left alone.
 */
export async function withdrawStaleHandoff(
  taskId: string, botId: string,
  options: { llmUrl?: string; fetchImpl?: typeof fetch; db?: Db } = {},
): Promise<string | null> {
  const row = await (options.db ?? prisma).agentActivity.findFirst({
    where: { taskId, type: "task.handoff_delivery", meta: { path: ["botId"], equals: botId } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { meta: true },
  });
  const deliveryId = (row?.meta as { deliveryId?: unknown } | null)?.deliveryId;
  if (typeof deliveryId !== "string" || !deliveryId) return null;
  const base = (options.llmUrl ?? await resolveLlmUrl()).replace(/\/+$/, "");
  const res = await (options.fetchImpl ?? fetch)(
    `${base}/v1/inter-bot-deliveries/${encodeURIComponent(deliveryId)}/cancel`,
    { method: "POST", signal: AbortSignal.timeout(10_000) },
  );
  return res.ok ? deliveryId : null;
}

/** Fire-and-forget withdrawal; failures are logged. */
export function withdrawStaleHandoffLater(taskId: string, botId: string): void {
  void withdrawStaleHandoff(taskId, botId).catch((err) => {
    console.error("[task-handoff] stale handoff withdrawal failed", { taskId, botId, err });
  });
}

/** Fire-and-forget pump for a bot whose active card just ended; failures are logged. */
export function pumpHandoffsLater(botId: string, options: PumpOptions): void {
  void pumpHandoffs(botId, options).catch((err) => {
    console.error("[task-handoff] pump failed", { botId, err });
  });
}
