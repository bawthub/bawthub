import { notify } from "@/lib/notifications/notify";
import { notifyRequestFailure } from "@/lib/notifications/notifyRequestFailure";
import { JobOutcomeError, resolutionNotice, type ResolutionResult } from "./useGovernance";

/**
 * Governance page action feedback through the shared notifications (TASK-1752),
 * so each confirmation or failure toasts once and stays in Events.
 *
 * Outcomes another system already records are not repeated: an ops job's
 * lifecycle comes from the ops job ledger and banner, an approval decision from
 * the approval ledger, and a 5xx from the global fetch notifier.
 */
const SOURCE = "governance";

export function actionDone(message: string): void {
  notify.success(message, { source: SOURCE });
}

export function actionFailed(err: unknown, fallback: string): void {
  if (err instanceof JobOutcomeError) return;
  notifyRequestFailure(err, fallback, { source: SOURCE });
}

/**
 * Report an approval resolution. Throws, like `resolutionNotice`, when the
 * server did not confirm it or execution failed, so the caller's error path runs.
 */
export function resolutionDone(result: ResolutionResult): void {
  const message = resolutionNotice(result);
  // No transition happened, so the approval ledger has nothing to record.
  if (result.already_resolved) notify.info(message, { source: SOURCE });
}
