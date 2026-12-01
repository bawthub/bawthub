import { serverErrorAlreadyShown } from "@/lib/requestError";
import { notify } from "./notify";
import type { NotifyOptions } from "./useNotificationStore";

/**
 * Count batch rejections the global fetch notifier has not already shown,
 * so a per-batch summary toast doesn't repeat a server error.
 */
export function unreportedFailureCount(results: PromiseSettledResult<unknown>[]): number {
  return results.filter((r) => r.status === "rejected" && !serverErrorAlreadyShown(r.reason)).length;
}

/**
 * Toast a failed user action, unless the global fetch notifier already showed
 * it as a server error. Returns whether a toast was raised.
 */
export function notifyRequestFailure(
  err: unknown,
  fallback: string,
  options?: Omit<NotifyOptions, "tone">,
): boolean {
  if (serverErrorAlreadyShown(err)) return false;
  notify.error(err instanceof Error && err.message ? err.message : fallback, options);
  return true;
}
