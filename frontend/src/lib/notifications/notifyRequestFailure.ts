import { UNREADABLE_IMAGE_MESSAGE, UnreadableImageError } from "@/lib/readImageFile";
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

/** Like notifyRequestFailure, for an action far from its result: names what failed, then the reason. */
export function notifyActionFailure(err: unknown, what: string): void {
  if (serverErrorAlreadyShown(err)) return;
  notify.error(err instanceof Error && err.message ? `${what}: ${err.message}` : `${what}.`);
}

/**
 * Toast what went wrong in a batch of image uploads: images whose file is gone
 * get their own plain message, the rest the caller's `summary(count)`.
 */
export function notifyImageUploadFailures(
  results: PromiseSettledResult<unknown>[],
  summary: (count: number) => string,
  options?: Omit<NotifyOptions, "tone">,
): void {
  const gone = results.filter((r) => r.status === "rejected" && r.reason instanceof UnreadableImageError).length;
  if (gone > 0) notify.error(UNREADABLE_IMAGE_MESSAGE, { ...options, dedupeKey: "unreadable-image" });
  const failed = unreportedFailureCount(results) - gone;
  if (failed > 0) notify.error(summary(failed), options);
}
