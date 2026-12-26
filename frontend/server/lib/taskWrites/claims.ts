/**
 * The named status writes of dispatch: who claims a task and how a
 * dispatched task ends. One shape per write, for its writer and for the tests that hold it to its guard.
 */

import { randomUUID } from "node:crypto";
import type { Prisma, TaskStatus } from "@prisma/client";
import { DISPATCH_ACTOR } from "../agentActivity";
import type { TaskStatusWrite } from "./status";

/**
 * Open work a manual dispatch may (re)claim. Finished work (REVIEW,
 * COMPLETED, CANCELLED) comes back only when asked for; BUG only by a human.
 */
export const DISPATCHABLE_STATUSES = ["QUEUED", "PLANNING", "REFINED", "IN_PROGRESS", "FAILED", "BLOCKED", "WAITING"] as const;

/** What a dispatched bot is asked to do: the work, a plan for it, or the changes a reviewer asked for. */
export const DISPATCH_MODES = ["execute", "plan", "review"] as const;
export type DispatchMode = typeof DISPATCH_MODES[number];

/** The status a dispatch holds the task in while its bot works. */
export const DISPATCH_CLAIMED_STATUS: Record<DispatchMode, "IN_PROGRESS" | "PLANNING"> = {
  execute: "IN_PROGRESS", plan: "PLANNING", review: "IN_PROGRESS",
};

/**
 * A bot takes the task to work on it; only while the task is open. Feedback
 * also returns a REVIEW task, and `reopen` (a person running it again) takes
 * finished work back.
 */
export function dispatchClaim(
  taskId: string, botId: string, modelId?: string | null,
  opts: { mode?: DispatchMode; allowBug?: boolean; reopen?: boolean } = {},
): TaskStatusWrite {
  const mode = opts.mode ?? "execute";
  const from = [
    ...DISPATCHABLE_STATUSES,
    ...(opts.allowBug ? ["BUG" as const] : []),
    ...(mode === "review" || opts.reopen ? ["REVIEW" as const] : []),
    ...(opts.reopen ? ["COMPLETED" as const, "CANCELLED" as const] : []),
  ];
  return {
    taskId,
    data: { status: DISPATCH_CLAIMED_STATUS[mode], agentBotId: botId, response: null, dispatchClaimId: randomUUID(), ...(modelId ? { modelId } : {}) },
    guard: { status: { in: from } },
  };
}

/** A synchronous dispatch ends only while its exact claim, status and owner still stand. */
export function dispatchFinish(taskId: string, botId: string, status: "REVIEW" | "FAILED", response: string, claimId: string): TaskStatusWrite {
  if (!claimId.trim()) throw new Error("Dispatch finish requires a nonempty claim identity");
  return {
    taskId, data: { response, status },
    guard: { status: { in: ["IN_PROGRESS", "PLANNING"] }, agentBotId: botId, dispatchClaimId: claimId },
  };
}

/** What a claim replaced on the card. */
export interface ClaimedFrom {
  status: TaskStatus;
  /** The answer it held; null when that text was only an earlier start's error. */
  response: string | null;
  agentBotId: string | null;
  modelId: string | null;
}

/** Read what a claim is about to replace, in the claim's own transaction. */
export async function readClaimedFrom(tx: Prisma.TransactionClient, taskId: string): Promise<ClaimedFrom> {
  const before = await tx.agentTask.findUniqueOrThrow({
    where: { id: taskId }, select: { status: true, response: true, agentBotId: true, modelId: true },
  });
  if (before.status !== "FAILED" || !before.response?.trim()) return before;
  const failure = await tx.agentActivity.findFirst({
    where: { taskId, type: "task.status_changed", meta: { path: ["to"], equals: "FAILED" } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { actorType: true, actorId: true, meta: true },
  });
  if (failure?.actorType !== DISPATCH_ACTOR.actorType || failure.actorId !== DISPATCH_ACTOR.actorId) return before;
  // A failed start records its reason. Entries from before that rule have none
  // when the reason itself became the card's text.
  const reason = (failure.meta as { reason?: string } | null)?.reason;
  return reason === undefined || reason === before.response ? { ...before, response: null } : before;
}

/**
 * The bot never got the message, so no work replaced what the card held.
 * Work that only a person may start again goes back as it was. An open task
 * reads FAILED, and keeps the answer it had; without one it shows the reason.
 */
export function dispatchNotStarted(taskId: string, botId: string, reason: string, claimId: string, before?: ClaimedFrom): TaskStatusWrite {
  const failed = { ...dispatchFinish(taskId, botId, "FAILED", reason, claimId), reason };
  if (!before) return failed;
  const open = (DISPATCHABLE_STATUSES as readonly TaskStatus[]).includes(before.status);
  if (open && !before.response?.trim()) return failed;
  return { ...failed, data: open ? { status: "FAILED", response: before.response } : { ...before } };
}
