/**
 * The named status writes of dispatch: who claims a task and how a
 * dispatched task ends. One shape per write, for its writer and for the tests that hold it to its guard.
 */

import { randomUUID } from "node:crypto";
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
