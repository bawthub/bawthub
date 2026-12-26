import { prisma } from "./prisma";
import { llmFetch } from "./llmFetch";
import { DISPATCH_ACTOR } from "./agentActivity";
import { TaskUpdateHandler, type TaskStatusWrite, type TaskWriteContext } from "./taskWrites/handler";

const TYPE = "task.dispatch_delivery";

/**
 * A proxy/server error may arrive after the completion request was accepted.
 * 499: a newer message to the bot stopped this reply; resending would stop that one.
 */
export function isAmbiguousCompletionStatus(status: number): boolean {
  return status >= 500 || status === 408 || status === 429 || status === 499;
}

/** The finished answer; a reply cut short (stopped, or out of tokens) isn't one. */
export function completedChatResponseText(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as { choices?: Array<{ message?: { content?: unknown }; finish_reason?: unknown }> };
  const choice = candidate.choices?.[0];
  if (choice?.finish_reason === "length" || choice?.finish_reason === "cancelled") return null;
  const text = choice?.message?.content;
  return typeof text === "string" && text.trim() ? text : null;
}

/** Which claim a queued dispatch holds, so a dead delivery can undo exactly it. */
export type TaskDispatchOrigin = "manual" | "plan" | "handoff";

export interface TaskDispatchDeliveryReceipt {
  /** Empty when no delivery was admitted (refused, or absent after recovery's grace period). */
  deliveryId: string;
  triggerMessageId: string;
  botId: string;
  userId: string;
  /** The bot (or System) the delivery reads as; absent = userId wrote it. */
  authorBotId?: string;
  /** "started" is only ever reported on a read; the stored row stays queued until the delivery settles. */
  status: "queued" | "started" | "delivered" | "failed" | "cancelled";
  reason?: string;
  /** Absent on legacy receipts: those settle without touching the task. */
  origin?: TaskDispatchOrigin;
  /** Exact claim, so a delayed reconciliation cannot release a later attempt. */
  claimId?: string;
}

/** The one acceptance check: an accepted delivery row bound to the pre-persisted trigger. */
export function acceptedDispatchDelivery(
  httpStatus: number, payload: unknown, botId: string, userId: string,
  expectedTriggerMessageId: string, origin: TaskDispatchOrigin, systemNotice = false, authorBotId?: string,
): TaskDispatchDeliveryReceipt | null {
  if (httpStatus !== 202 || !payload || typeof payload !== "object") return null;
  const row = payload as DeliveryStatus & { success?: unknown; owner_user_id?: unknown };
  const botAuthor = systemNotice ? SYSTEM_AUTHOR : authorBotId;
  if (row.success !== true || typeof row.delivery_id !== "string" || !row.delivery_id ||
      row.user_message_id !== expectedTriggerMessageId || row.target_bot_id !== botId ||
      !authoredAs(row, { userId, authorBotId: botAuthor }) || (botAuthor && row.owner_user_id !== userId)) return null;
  return {
    deliveryId: row.delivery_id, triggerMessageId: expectedTriggerMessageId, botId, userId, status: "queued", origin,
    ...(botAuthor ? { authorBotId: botAuthor } : {}),
  };
}

/** Whether the delivery was written by exactly this dispatch's author. */
function authoredAs(delivery: DeliveryStatus, by: { userId: string; authorBotId?: string }): boolean {
  return by.authorBotId
    ? delivery.author?.entity_type === "bot" && delivery.author.entity_id === by.authorBotId
    : delivery.author?.entity_type === "user" && delivery.author.entity_id === by.userId;
}

export interface TaskDispatchDeliveryRequest {
  botId: string;
  userId: string;
  /** Caller-minted UUID: the delivery's trigger message and default idempotency key. */
  triggerMessageId: string;
  /** Instructions and request in one user turn; agent turns never see role=system. */
  message: string;
  origin: TaskDispatchOrigin;
  /** The task's thread (may be archived); absent = the target's active thread. */
  sessionId?: string;
  taskShortId?: string;
  projectId?: string;
  /** TASK-2927: an automated notice (GitHub failure, monitor wake). It lands
   *  in the owner's chat with the bot shown as System, never as the owner. */
  systemNotice?: boolean;
  /** TASK-3136: the bot that assigned the card. The delivery reads as that
   *  bot, in the owner's chat, rather than as the owner. */
  authorBotId?: string;
}

/** llm-bawt's presentation identity for automated notices (bot_identities.SYSTEM_BOT_ID). */
export const SYSTEM_AUTHOR = "system";

/** The POST /v1/inter-bot-deliveries body for a task dispatch. */
export function taskDispatchDeliveryBody(req: TaskDispatchDeliveryRequest): Record<string, unknown> {
  return {
    // User-authored like ordinary chat (the sender is the target itself),
    // except an automated notice (System's) or a bot's assignment (that bot's).
    ...(req.systemNotice
      ? { sender_bot_id: SYSTEM_AUTHOR, target_bot_id: req.botId, author_entity_type: "bot", author_entity_id: SYSTEM_AUTHOR, owner_user_id: req.userId }
      : req.authorBotId
      ? { sender_bot_id: req.authorBotId, target_bot_id: req.botId, author_entity_type: "bot", author_entity_id: req.authorBotId, owner_user_id: req.userId }
      : { sender_bot_id: req.botId, target_bot_id: req.botId, author_entity_type: "user", author_entity_id: req.userId }),
    message: req.message, raw_message: true, augment_memory: false,
    user_message_id: req.triggerMessageId,
    // Pinned identity needs its own idle turn, never a steer into another one.
    prefer_steer: false, session_policy: "continue",
    ...(req.sessionId ? { session_id: req.sessionId } : {}),
    ...(req.taskShortId ? { task_id: req.taskShortId } : {}),
    ...(req.projectId ? { project_id: req.projectId } : {}),
    // TASK-3261: a card handoff is a card event, so llm-bawt may run it in the
    // session that last worked the card.
    ...(req.origin === "handoff" && req.taskShortId ? { metadata: { card_event: "handoff" } } : {}),
  };
}

export type TaskDispatchSubmission =
  | { kind: "queued"; receipt: TaskDispatchDeliveryReceipt }
  /** llm-bawt refused before admission: the bot has no durable agent turn. Nothing was written. */
  | { kind: "not_durable" }
  /** Definitively refused before admission; safe to release the claim. */
  | { kind: "rejected"; reason: string }
  /** May have been admitted; keep the claim and the trigger for reconciliation. */
  | { kind: "uncertain"; reason: string };

/** Submit one task dispatch as a durable delivery; never resubmits. */
export async function submitTaskDispatchDelivery(
  llmUrl: string, req: TaskDispatchDeliveryRequest,
  options: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<TaskDispatchSubmission> {
  let response: Response;
  try {
    response = await llmFetch(null, `${llmUrl.replace(/\/+$/, "")}/v1/inter-bot-deliveries`, {
      fetchImpl: options.fetchImpl,
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(taskDispatchDeliveryBody(req)),
      timeoutMs: options.timeoutMs ?? 30_000,
    });
  } catch (error) {
    return { kind: "uncertain", reason: `Delivery request outcome uncertain: ${describe(error)}` };
  }
  const text = await response.text().catch(() => "");
  let body: unknown = null;
  try { body = text ? JSON.parse(text) : null; } catch { /* classified below */ }
  if (response.status === 202) {
    const receipt = acceptedDispatchDelivery(202, body, req.botId, req.userId, req.triggerMessageId, req.origin, req.systemNotice, req.authorBotId);
    return receipt ? { kind: "queued", receipt } : { kind: "uncertain", reason: "Unrecognized delivery acceptance" };
  }
  const detail = (body as { detail?: unknown } | null)?.detail;
  const code = detail && typeof detail === "object" ? (detail as { error?: unknown }).error : undefined;
  if (response.status === 422 && code === "target_not_durable") return { kind: "not_durable" };
  // 409: this UUID or key already names a delivery, so one may be running.
  if (isAmbiguousCompletionStatus(response.status) || response.status === 409 || response.ok) {
    return { kind: "uncertain", reason: `Delivery response ${response.status}: ${text.slice(0, 500)}` };
  }
  return { kind: "rejected", reason: `Delivery refused (${response.status}): ${text.slice(0, 500)}` };
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The synchronous failure path's rollback, per claim. Applied only while the
 * task still holds that claim for that bot, so agent-owned progress
 * (REVIEW, a re-plan, a re-dispatch to another bot) is never overwritten.
 */
const DEAD_DELIVERY_ROLLBACK: Record<TaskDispatchOrigin, {
  claimed: "IN_PROGRESS" | "PLANNING";
  status: "FAILED" | "QUEUED";
  /** Release the claim only when the bot never started: a started bot may still be on the card. */
  unstartedOnly?: true;
}> = {
  manual: { claimed: "IN_PROGRESS", status: "FAILED" },
  plan: { claimed: "PLANNING", status: "FAILED" },
  // Nobody ran it, so the card waits again; the receipt keeps the reason.
  handoff: { claimed: "IN_PROGRESS", status: "QUEUED", unstartedOnly: true },
};

/**
 * Release a dead delivery's claim. A card that reads FAILED gets back the
 * answer its claim replaced; without one it shows the reason.
 */
async function releaseDeadClaim(
  ctx: TaskWriteContext, taskId: string, origin: TaskDispatchOrigin,
  claim: { botId: string; claimId?: string; triggerMessageId: string }, reason: string,
): Promise<void> {
  const { claimed, status } = DEAD_DELIVERY_ROLLBACK[origin];
  const guard = { status: claimed, agentBotId: claim.botId, ...(claim.claimId ? { dispatchClaimId: claim.claimId } : {}) };
  if (status === "QUEUED") {
    await ctx.writeStatus({ taskId, guard, data: { status } });
    return;
  }
  const answer = await replacedAnswer(ctx, taskId, claim.triggerMessageId);
  await ctx.writeStatus({ taskId, guard, reason, data: { status, response: answer ?? reason } });
}

/** The answer a claim cleared: the newest kept response, because any later response write ends the claim. */
async function replacedAnswer(ctx: TaskWriteContext, taskId: string, triggerMessageId: string): Promise<string | null> {
  const claim = await ctx.tx.agentActivity.findFirst({
    where: { taskId, type: "task.dispatched", meta: { path: ["triggerMessageId"], equals: triggerMessageId } },
    select: { meta: true },
  });
  if (!(claim?.meta as { replacedAnswer?: boolean } | undefined)?.replacedAnswer) return null;
  const kept = await ctx.tx.agentTaskTextRevision.findFirst({
    where: { taskId, field: "response" }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { value: true },
  });
  return kept?.value ?? null;
}

/**
 * Release a claim whose delivery was refused, in the caller's run, and keep
 * the reason as the task's receipt.
 */
export async function recordRefusedDispatch(
  ctx: TaskWriteContext, taskId: string,
  receipt: Omit<TaskDispatchDeliveryReceipt, "deliveryId" | "status"> & { origin: TaskDispatchOrigin; reason: string },
): Promise<void> {
  await ctx.record({ type: TYPE, taskId, meta: { ...receipt, deliveryId: "", status: "failed" } });
  await releaseDeadClaim(ctx, taskId, receipt.origin, { ...receipt, claimId: receipt.triggerMessageId }, receipt.reason);
}

interface DeliveryStatus {
  dispatch_started_at?: unknown;
  delivery_id?: unknown;
  target_bot_id?: unknown;
  user_message_id?: unknown;
  author?: { entity_type?: unknown; entity_id?: unknown };
  status?: unknown;
  last_error?: unknown;
}

/** What the live delivery adds to a queued receipt. It records execution, not whether the agent completed the task. */
export function progressedTaskDispatchDelivery(receipt: TaskDispatchDeliveryReceipt, value: unknown): TaskDispatchDeliveryReceipt | null {
  if (receipt.status !== "queued" || !value || typeof value !== "object") return null;
  const delivery = value as DeliveryStatus;
  if (delivery.delivery_id !== receipt.deliveryId || delivery.target_bot_id !== receipt.botId ||
      delivery.user_message_id !== receipt.triggerMessageId || !authoredAs(delivery, receipt)) return null;
  if (delivery.status === "DISPATCHING") return { ...receipt, status: "started" };
  if (delivery.status === "DELIVERED") return { ...receipt, status: "delivered" };
  if (delivery.status === "FAILED" || delivery.status === "CANCELLED") return {
    ...receipt,
    status: delivery.status === "FAILED" ? "failed" : "cancelled",
    reason: typeof delivery.last_error === "string" && delivery.last_error
      ? delivery.last_error : `Delivery ${String(delivery.status).toLowerCase()}.`,
  };
  return null;
}

/** Store one exact queued acceptance; a task's lifecycle remains agent-owned. */
export async function recordQueuedTaskDispatch(taskId: string, receipt: TaskDispatchDeliveryReceipt): Promise<void> {
  await TaskUpdateHandler.run(DISPATCH_ACTOR, async (ctx) => {
    await ctx.tx.$queryRaw`SELECT "id" FROM "AgentTask" WHERE "id" = ${taskId} FOR UPDATE`;
    const existing = await ctx.tx.agentActivity.findFirst({
      where: { taskId, type: TYPE, meta: { path: ["triggerMessageId"], equals: receipt.triggerMessageId } },
    });
    // ctx.record also tells open screens: a slow send can start the bot before
    // this commits, and a card read before then doesn't know the delivery.
    if (!existing) await ctx.record({ type: TYPE, taskId, meta: { ...receipt } });
  });
}

/**
 * Bounded verification of the latest queued receipt; never resubmits. A
 * FAILED/CANCELLED delivery releases the task's dispatch claim in the same
 * transaction that settles the receipt, so exactly one reconciler applies it.
 * Runs on task reads and from sweepTaskDispatches.
 */
export async function reconcileTaskDispatchDelivery(taskId: string): Promise<TaskDispatchDeliveryReceipt | null> {
  let row = await prisma.agentActivity.findFirst({
    where: { taskId, type: TYPE }, orderBy: { createdAt: "desc" },
  });
  // An older receipt must not hide a newer admission that lost its acceptance.
  const recovered = await recoverTaskDispatchAdmission(taskId, (row?.meta as Record<string, unknown> | null)?.triggerMessageId);
  if (recovered !== undefined) row = recovered;
  if (!row) return null;
  const receipt = row.meta as unknown as TaskDispatchDeliveryReceipt;
  if (receipt.status !== "queued" || !receipt.deliveryId || !receipt.triggerMessageId) return receipt;
  try {
    const response = await llmFetch(null, `/v1/inter-bot-deliveries/${encodeURIComponent(receipt.deliveryId)}`, {
      timeoutMs: 2500,
    });
    if (!response.ok) return receipt;
    const delivery = await response.json() as DeliveryStatus;
    const terminal = progressedTaskDispatchDelivery(receipt, delivery);
    if (!terminal) return receipt;
    if (terminal.status === "started") return terminal;
    const dead = terminal.status === "failed" || terminal.status === "cancelled" ? receipt.origin : undefined;
    const release = dead && DEAD_DELIVERY_ROLLBACK[dead].unstartedOnly && delivery.dispatch_started_at ? undefined : dead;
    const settled = await TaskUpdateHandler.run(DISPATCH_ACTOR, async (ctx) => {
      const updated = await ctx.tx.agentActivity.updateMany({
        where: { id: row.id, taskId, type: TYPE, AND: [
          { meta: { path: ["status"], equals: "queued" } },
          { meta: { path: ["deliveryId"], equals: receipt.deliveryId } },
          { meta: { path: ["triggerMessageId"], equals: receipt.triggerMessageId } },
        ] },
        data: { meta: { ...terminal } },
      });
      if (updated.count !== 1 || !release) return updated.count === 1;
      await releaseDeadClaim(ctx, taskId, release, receipt, `Dispatch delivery ${terminal.status}: ${terminal.reason}`);
      return true;
    });
    return settled ? terminal : receipt;
  } catch (error) {
    console.warn("[dispatch] Delivery status unavailable; keeping receipt queued", error);
    return receipt;
  }
}

/**
 * Settle the dispatches of cards nobody has opened: a claim with no receipt
 * (the send was uncertain, or the server stopped mid-send) or one still queued.
 * State is in the database, so a restart loses nothing. The first minute
 * belongs to the sender.
 */
export async function sweepTaskDispatches(): Promise<void> {
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT t."id" FROM "AgentTask" t
    WHERE t."status"::text IN ('IN_PROGRESS', 'PLANNING')
      AND EXISTS (SELECT 1 FROM "AgentActivity" a
        WHERE a."taskId" = t."id" AND a."type" IN ('task.dispatched', 'task.handed_off')
          AND a."meta"->>'triggerMessageId' = t."dispatchClaimId"
          AND a."createdAt" < ${new Date(Date.now() - SUBMIT_WINDOW_MS)})
      AND NOT EXISTS (SELECT 1 FROM "AgentActivity" r
        WHERE r."taskId" = t."id" AND r."meta"->>'triggerMessageId' = t."dispatchClaimId"
          AND (r."type" = 'task.dispatch_chat_fallback'
            OR (r."type" = ${TYPE} AND r."meta"->>'status' <> 'queued')))`;
  for (const { id } of rows) await reconcileTaskDispatchDelivery(id);
}

/**
 * Sweep on this server's own timer, one sweep at a time; returns a stop
 * function. Every server runs it, whatever its monitor settings: settling
 * locks the task row and rechecks the claim, so two servers never both apply.
 */
export function startTaskDispatchSweep(intervalMs = 60_000): () => void {
  let running = false;
  const tick = () => {
    if (running) return;
    running = true;
    void sweepTaskDispatches()
      .catch((error: unknown) => console.warn("[dispatch] sweep failed:", error instanceof Error ? error.message : error))
      .finally(() => { running = false; });
  };
  const timer = setInterval(tick, intervalMs);
  timer.unref?.();
  tick();
  return () => clearInterval(timer);
}

/**
 * A handoff that provably never arrived waits its turn again, once: the pump
 * sends it when the claim's release frees the bot. A second miss stays queued
 * with its reason.
 */
async function requeueMissedHandoff(ctx: TaskWriteContext, taskId: string, botId: string): Promise<void> {
  const marker = await ctx.tx.agentActivity.findFirst({
    where: { taskId, type: "task.handoff_pending", meta: { path: ["botId"], equals: botId } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { meta: true },
  });
  const meta = marker?.meta as Record<string, unknown> | undefined;
  if (!meta || meta.resend) return;
  await ctx.record({ type: "task.handoff_pending", taskId, meta: { ...meta, resend: true } });
}

// A sender may spend at most a minute preparing a claim, then its POST has a
// 30 s deadline. Absence is not actionable until well beyond both windows.
const SUBMIT_WINDOW_MS = 60_000;
const ABSENT_GRACE_MS = 5 * 60_000;

async function dispatchAdmission(taskId: string) {
  const task = await prisma.agentTask.findUnique({
    where: { id: taskId },
    select: { status: true, agentBotId: true, dispatchClaimId: true },
  });
  if (!task?.agentBotId || !task.dispatchClaimId) return null;
  const row = await prisma.agentActivity.findFirst({
    where: { taskId, type: { in: ["task.dispatched", "task.handed_off"] } }, orderBy: { createdAt: "desc" },
  });
  if (!row) return null;
  const meta = row.meta as Record<string, unknown> | null;
  if (!meta || meta.botId !== task.agentBotId || typeof meta.userId !== "string") return null;
  const origin: TaskDispatchOrigin = row.type === "task.handed_off" ? "handoff" : meta.mode === "plan" ? "plan" : "manual";
  if (task.status !== DEAD_DELIVERY_ROLLBACK[origin].claimed) return null;
  const trigger = meta.triggerMessageId;
  if (typeof trigger !== "string" || trigger !== task.dispatchClaimId) return null;
  // A synchronous chat fallback has no delivery row. An empty lookup must not
  // be mistaken for proof that its completion never ran.
  const chat = await prisma.agentActivity.findFirst({
    where: { taskId, type: "task.dispatch_chat_fallback",
      meta: { path: ["triggerMessageId"], equals: trigger } },
  });
  if (chat) return null;
  return { triggerMessageId: trigger, botId: task.agentBotId, userId: meta.userId,
    ...(typeof meta.authorBotId === "string" ? { authorBotId: meta.authorBotId } : {}),
    claimId: task.dispatchClaimId, origin, createdAt: row.createdAt };
}

/** Refuse a late sender after recovery could have observed definite absence. */
export async function taskDispatchAdmissionCurrent(taskId: string, botId: string, triggerMessageId: string): Promise<boolean> {
  const admission = await dispatchAdmission(taskId);
  return !!admission && admission.botId === botId && admission.triggerMessageId === triggerMessageId &&
    admission.claimId === triggerMessageId &&
    Date.now() - admission.createdAt.getTime() < SUBMIT_WINDOW_MS;
}

export async function recordTaskDispatchChatFallback(taskId: string, triggerMessageId: string): Promise<void> {
  await prisma.agentActivity.create({
    data: { type: "task.dispatch_chat_fallback", taskId, actorType: "system", meta: { triggerMessageId } },
  });
}

/** Lookup only: never POST or replay an uncertain dispatch. */
async function recoverTaskDispatchAdmission(taskId: string, receiptTrigger?: unknown) {
  try {
    const admission = await dispatchAdmission(taskId);
    if (!admission || receiptTrigger === admission.triggerMessageId) return undefined;
    const query = new URLSearchParams({ idempotency_key: admission.triggerMessageId, limit: "2" });
    const response = await llmFetch(null, `/v1/inter-bot-deliveries?${query}`, {
      timeoutMs: 2500,
    });
    if (response.status !== 200) return null;
    const payload: unknown = await response.json();
    if (!payload || typeof payload !== "object") return null;
    const { deliveries, total } = payload as { deliveries?: unknown; total?: unknown };
    if (!Array.isArray(deliveries) || total !== deliveries.length) return null;
    const identity = { triggerMessageId: admission.triggerMessageId, claimId: admission.claimId,
      botId: admission.botId, userId: admission.userId, origin: admission.origin,
      ...(admission.authorBotId ? { authorBotId: admission.authorBotId } : {}) };
    let receipt: TaskDispatchDeliveryReceipt;
    if (deliveries.length === 1) {
      const delivery = deliveries[0] as DeliveryStatus & { idempotency_key?: unknown };
      if (!delivery || typeof delivery.delivery_id !== "string" || !delivery.delivery_id ||
          delivery.idempotency_key !== admission.triggerMessageId ||
          delivery.user_message_id !== admission.triggerMessageId ||
          delivery.target_bot_id !== admission.botId || !authoredAs(delivery, admission) ||
          !["QUEUED", "STEERING", "DISPATCHING", "DELIVERED", "FAILED", "CANCELLED"].includes(String(delivery.status))) return null;
      receipt = { ...identity, deliveryId: delivery.delivery_id, status: "queued" };
    } else if (deliveries.length === 0 && admission.triggerMessageId === admission.claimId &&
        Date.now() - admission.createdAt.getTime() >= ABSENT_GRACE_MS) {
      receipt = { ...identity, deliveryId: "", status: "failed", reason: "No delivery was admitted for this dispatch trigger after the recovery grace period." };
    } else return null;
    // Serialize receipt insertion and claim release on the task row, not a
    // network-held transaction. Re-check the claim and duplicate after locking.
    return await TaskUpdateHandler.run(DISPATCH_ACTOR, async (ctx) => {
      await ctx.tx.$queryRaw`SELECT "id" FROM "AgentTask" WHERE "id" = ${taskId} FOR UPDATE`;
      const current = await ctx.tx.agentTask.findFirst({
        where: { id: taskId, dispatchClaimId: admission.claimId,
          status: DEAD_DELIVERY_ROLLBACK[admission.origin].claimed, agentBotId: admission.botId },
        select: { id: true },
      });
      if (!current) return null;
      const existing = await ctx.tx.agentActivity.findFirst({
        where: { taskId, type: TYPE, meta: { path: ["triggerMessageId"], equals: admission.triggerMessageId } },
      });
      if (existing) return existing;
      const row = await ctx.tx.agentActivity.create({
        data: { taskId, type: TYPE, actorType: "system", meta: { ...receipt } },
      });
      if (receipt.status === "failed") {
        if (admission.origin === "handoff") await requeueMissedHandoff(ctx, taskId, admission.botId);
        await releaseDeadClaim(ctx, taskId, admission.origin, admission, `Dispatch admission absent: ${receipt.reason}`);
      }
      return row;
    });
  } catch (error) {
    console.warn("[dispatch] Admission recovery unavailable; keeping claim", error);
    return null;
  }
}
