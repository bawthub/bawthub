/**
 * The named status writes of dispatch and cron: who claims a task, how a
 * claim is released, how a dispatched task ends. One shape per write, for
 * its writer and for the tests that hold it to its guard.
 */

import { randomUUID } from "node:crypto";
import { unplannedWhere } from "../taskStore";
import type { TaskStatusWrite } from "./status";

/**
 * Open work a manual dispatch may (re)claim. Finished work (REVIEW, COMPLETED,
 * CANCELLED, DELETED) is never reopened by a dispatch; BUG only by a human.
 */
export const DISPATCHABLE_STATUSES = ["QUEUED", "PLANNING", "REFINED", "IN_PROGRESS", "FAILED", "BLOCKED", "WAITING"] as const;

/** A bot takes the task to work on it (manual dispatch); only while the task is open. */
export function dispatchClaim(
  taskId: string, botId: string, modelId?: string | null, opts: { allowBug?: boolean } = {},
): TaskStatusWrite {
  const from = opts.allowBug ? [...DISPATCHABLE_STATUSES, "BUG" as const] : [...DISPATCHABLE_STATUSES];
  return {
    taskId,
    data: { status: "IN_PROGRESS", agentBotId: botId, response: null, dispatchClaimId: randomUUID(), ...(modelId ? { modelId } : {}) },
    guard: { status: { in: from } },
  };
}

/** Cron claims a candidate only while it is still queued and planned. */
export function cronDispatchClaim(taskId: string, botId: string, triggerMessageId: string = randomUUID()): TaskStatusWrite {
  return { taskId, data: { status: "IN_PROGRESS", agentBotId: botId, response: null, dispatchClaimId: triggerMessageId }, guard: { status: "QUEUED", planned: true } };
}

/** A synchronous dispatch ends only while its exact claim, status and owner still stand. */
export function dispatchFinish(taskId: string, botId: string, status: "REVIEW" | "FAILED", response: string, claimId: string): TaskStatusWrite {
  if (!claimId.trim()) throw new Error("Dispatch finish requires a nonempty claim identity");
  return { taskId, data: { response, status }, guard: { status: "IN_PROGRESS", agentBotId: botId, dispatchClaimId: claimId } };
}

/** Cron gives a dispatch it could not deliver back to the queue, unassigned. */
export function dispatchRelease(taskId: string): TaskStatusWrite {
  return { taskId, data: { status: "QUEUED", agentBotId: null } };
}

/** Cron completes its dispatch with the bot's answer, only while the task is still in progress. */
export function cronCompletion(taskId: string, response: string): TaskStatusWrite {
  return { taskId, data: { response, status: "COMPLETED" }, guard: { status: "IN_PROGRESS" } };
}

/** The project's planner claims a task still awaiting a spec in that project. */
export function planningClaim(taskId: string, projectId: string, planner: string, triggerMessageId: string = randomUUID()): TaskStatusWrite {
  return { taskId, data: { status: "PLANNING", agentBotId: planner, dispatchClaimId: triggerMessageId }, guard: unplannedWhere(projectId) };
}

/** A failed planning nudge undoes a claim this planner still holds; anything done since stands. */
export function planningRelease(taskId: string, planner: string): TaskStatusWrite {
  return { taskId, data: { status: "QUEUED" }, guard: { status: "PLANNING", agentBotId: planner } };
}
