import { randomUUID } from "node:crypto";
import { prisma } from "./prisma";
import { resolveLlmUrl } from "./llmUrl";
import { DISPATCH_ACTOR } from "./agentActivity";
import { TaskUpdateHandler, type TaskStatusWrite } from "./taskWrites/handler";

const TYPE = "task.dispatch_delivery";

/** A proxy/server error may arrive after the completion request was accepted. */
export function isAmbiguousCompletionStatus(status: number): boolean {
  return status >= 500 || status === 408 || status === 429;
}

export interface CronAdmissionIntent {
  mode: "planning" | "dispatch";
  botId: string;
  userId: string;
  taskId?: string;
  projectId?: string;
  taskIds: string[];
}

/** Persist an exact retry/reconciliation key before cron calls llm-bawt. */
export async function recordCronAdmissionIntent(intent: CronAdmissionIntent): Promise<string> {
  const triggerMessageId = randomUUID();
  await prisma.agentActivity.create({
    data: {
      type: "task.cron_admission_intent", actorType: "cron",
      taskId: intent.taskId ?? null, projectId: intent.projectId ?? null,
      meta: {
        mode: intent.mode, botId: intent.botId, userId: intent.userId,
        taskIds: intent.taskIds, triggerMessageId,
        // The delivery is unkeyed, so llm-bawt keys it on the trigger itself.
        idempotencyKey: triggerMessageId,
      },
    },
  });
  return triggerMessageId;
}

export function completedChatResponseText(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as { choices?: Array<{ message?: { content?: unknown } }> };
  const text = candidate.choices?.[0]?.message?.content;
  return typeof text === "string" && text.trim() ? text : null;
}

/** Which claim a queued dispatch holds, so a dead delivery can undo exactly it. */
export type TaskDispatchOrigin = "manual" | "cron-dispatch" | "cron-planning" | "handoff";

export interface TaskDispatchDeliveryReceipt {
  deliveryId: string;
  triggerMessageId: string;
  botId: string;
  userId: string;
  status: "queued" | "delivered" | "failed" | "cancelled";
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
      !(botAuthor
        ? row.author?.entity_type === "bot" && row.author.entity_id === botAuthor && row.owner_user_id === userId
        : row.author?.entity_type === "user" && row.author.entity_id === userId)) return null;
  return { deliveryId: row.delivery_id, triggerMessageId: expectedTriggerMessageId, botId, userId, status: "queued", origin };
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
const SYSTEM_AUTHOR = "system";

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
  const fetchImpl = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(`${llmUrl.replace(/\/+$/, "")}/v1/inter-bot-deliveries`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(taskDispatchDeliveryBody(req)),
      signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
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
  data: (reason: string) => TaskStatusWrite["data"];
}> = {
  manual: { claimed: "IN_PROGRESS", data: (reason) => ({ status: "FAILED", response: reason }) },
  "cron-dispatch": { claimed: "IN_PROGRESS", data: () => ({ status: "QUEUED", agentBotId: null }) },
  "cron-planning": { claimed: "PLANNING", data: () => ({ status: "QUEUED" }) },
  // TASK-2898 assignment handoffs keep their own receipts (taskHandoff.ts) and
  // are never recorded as a queued dispatch, so this entry is for the type only.
  handoff: { claimed: "IN_PROGRESS", data: () => ({ status: "QUEUED" }) },
};

interface DeliveryStatus {
  delivery_id?: unknown;
  target_bot_id?: unknown;
  user_message_id?: unknown;
  author?: { entity_type?: unknown; entity_id?: unknown };
  status?: unknown;
  last_error?: unknown;
}

/** The delivery records execution, not whether the agent completed the task. */
export function terminalTaskDispatchDelivery(receipt: TaskDispatchDeliveryReceipt, value: unknown): TaskDispatchDeliveryReceipt | null {
  if (receipt.status !== "queued" || !value || typeof value !== "object") return null;
  const delivery = value as DeliveryStatus;
  if (delivery.delivery_id !== receipt.deliveryId || delivery.target_bot_id !== receipt.botId ||
      delivery.user_message_id !== receipt.triggerMessageId ||
      delivery.author?.entity_type !== "user" || delivery.author.entity_id !== receipt.userId) return null;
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
    if (!existing) await ctx.tx.agentActivity.create({
      data: { type: TYPE, actorType: "system", taskId, meta: { ...receipt } },
    });
  });
}

/**
 * Bounded verification of the latest queued receipt; never resubmits. A
 * FAILED/CANCELLED delivery releases the task's dispatch claim in the same
 * transaction that settles the receipt, so exactly one reconciler applies it.
 * Runs on task reads and on cron's busy-bot check.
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
    const llmUrl = await resolveLlmUrl();
    const response = await fetch(`${llmUrl.replace(/\/+$/, "")}/v1/inter-bot-deliveries/${encodeURIComponent(receipt.deliveryId)}`, {
      signal: AbortSignal.timeout(2500), cache: "no-store",
    });
    if (!response.ok) return receipt;
    const terminal = terminalTaskDispatchDelivery(receipt, await response.json());
    if (!terminal) return receipt;
    const rollback = terminal.status === "failed" || terminal.status === "cancelled"
      ? (receipt.origin ? DEAD_DELIVERY_ROLLBACK[receipt.origin] : undefined) : undefined;
    const settled = await TaskUpdateHandler.run(DISPATCH_ACTOR, async (ctx) => {
      const updated = await ctx.tx.agentActivity.updateMany({
        where: { id: row.id, taskId, type: TYPE, AND: [
          { meta: { path: ["status"], equals: "queued" } },
          { meta: { path: ["deliveryId"], equals: receipt.deliveryId } },
          { meta: { path: ["triggerMessageId"], equals: receipt.triggerMessageId } },
        ] },
        data: { meta: { ...terminal } },
      });
      if (updated.count !== 1 || !rollback) return updated.count === 1;
      await ctx.writeStatus({
        taskId, guard: { status: rollback.claimed, agentBotId: receipt.botId,
          ...(receipt.claimId ? { dispatchClaimId: receipt.claimId } : {}) },
        data: rollback.data(`Dispatch delivery ${terminal.status}: ${terminal.reason}`),
      });
      return true;
    });
    return settled ? terminal : receipt;
  } catch (error) {
    console.warn("[dispatch] Delivery status unavailable; keeping receipt queued", error);
    return receipt;
  }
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
  if (!task?.agentBotId || !task.dispatchClaimId ||
      !["IN_PROGRESS", "PLANNING"].includes(task.status)) return null;
  const scope = [
      { taskId, type: "task.dispatched" },
      { type: "task.cron_admission_intent", OR: [
        { taskId }, { meta: { path: ["taskIds"], array_contains: [taskId] } },
      ] },
  ];
  // An intent can be recorded and then lose its claim race. Prefer the
  // attempt whose trigger is actually installed on the task.
  const exact = await prisma.agentActivity.findFirst({
    where: { OR: scope, meta: { path: ["triggerMessageId"], equals: task.dispatchClaimId } },
    orderBy: { createdAt: "desc" },
  });
  const row = exact ?? await prisma.agentActivity.findFirst({
    where: { OR: scope }, orderBy: { createdAt: "desc" },
  });
  if (!row) return null;
  const meta = row.meta as Record<string, unknown> | null;
  if (!meta || meta.botId !== task.agentBotId || typeof meta.userId !== "string") return null;
  if (row.type !== "task.dispatched" && meta.mode !== "planning" && meta.mode !== "dispatch") return null;
  const origin: TaskDispatchOrigin = row.type === "task.dispatched"
    ? "manual" : meta.mode === "planning" ? "cron-planning" : "cron-dispatch";
  if (task.status !== DEAD_DELIVERY_ROLLBACK[origin].claimed) return null;
  let trigger = typeof meta.triggerMessageId === "string" ? meta.triggerMessageId : null;
  if (origin === "manual" && trigger && trigger !== task.dispatchClaimId) return null;
  if (!trigger && origin === "manual") {
    // Time ordering cannot bind an overlapping legacy sender to this claim.
    // Only a DISPATCH turn with the claim's exact UUID proves that binding.
    const turn = await prisma.agentTaskTurn.findFirst({
      where: { source: "DISPATCH", triggerMessageId: task.dispatchClaimId, linkedAt: { gte: row.createdAt },
        taskSession: { taskId, botId: task.agentBotId, userId: meta.userId } },
      orderBy: { linkedAt: "asc" },
    });
    trigger = turn?.triggerMessageId ?? null;
  }
  if (!trigger || trigger !== task.dispatchClaimId) return null;
  // A synchronous chat fallback has no delivery row. An empty lookup must not
  // be mistaken for proof that its completion never ran.
  const chat = await prisma.agentActivity.findFirst({
    where: { taskId, type: "task.dispatch_chat_fallback",
      meta: { path: ["triggerMessageId"], equals: trigger } },
  });
  if (chat) return null;
  return { triggerMessageId: trigger, botId: task.agentBotId, userId: meta.userId,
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
    const llmUrl = await resolveLlmUrl();
    const query = new URLSearchParams({ idempotency_key: admission.triggerMessageId, limit: "2" });
    const response = await fetch(`${llmUrl.replace(/\/+$/, "")}/v1/inter-bot-deliveries?${query}`, {
      signal: AbortSignal.timeout(2500), cache: "no-store",
    });
    if (response.status !== 200) return null;
    const payload: unknown = await response.json();
    if (!payload || typeof payload !== "object") return null;
    const { deliveries, total } = payload as { deliveries?: unknown; total?: unknown };
    if (!Array.isArray(deliveries) || total !== deliveries.length) return null;
    const identity = { triggerMessageId: admission.triggerMessageId, claimId: admission.claimId,
      botId: admission.botId, userId: admission.userId, origin: admission.origin };
    let receipt: TaskDispatchDeliveryReceipt;
    if (deliveries.length === 1) {
      const delivery = deliveries[0] as DeliveryStatus & { idempotency_key?: unknown };
      if (!delivery || typeof delivery.delivery_id !== "string" || !delivery.delivery_id ||
          delivery.idempotency_key !== admission.triggerMessageId ||
          delivery.user_message_id !== admission.triggerMessageId ||
          delivery.target_bot_id !== admission.botId ||
          delivery.author?.entity_type !== "user" || delivery.author.entity_id !== admission.userId ||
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
        const rollback = DEAD_DELIVERY_ROLLBACK[admission.origin];
        await ctx.writeStatus({ taskId,
          guard: { status: rollback.claimed, agentBotId: admission.botId, dispatchClaimId: admission.claimId },
          data: rollback.data(`Dispatch admission absent: ${receipt.reason}`) });
      }
      return row;
    });
  } catch (error) {
    console.warn("[dispatch] Admission recovery unavailable; keeping claim", error);
    return null;
  }
}
