export interface PendingReviewFeedback {
  draft: string;
  text: string;
  urls: string[];
  imageIds: string[];
  reviewRecorded?: boolean;
  stage: "DESIGN" | "IMPLEMENTATION";
  targetRevision?: string;
  key: string;
}

function storageKey(taskId: string): string {
  return `bawthub:task-review-feedback:${taskId}`;
}

/** A feedback attempt may unmount its form while moving the task to IN_PROGRESS. */
export function readPendingReviewFeedback(taskId: string): PendingReviewFeedback | null {
  if (typeof sessionStorage === "undefined") return null;
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(storageKey(taskId)) ?? "null");
    if (!value || typeof value !== "object") return null;
    const pending = value as Partial<PendingReviewFeedback>;
    return typeof pending.draft === "string" && typeof pending.text === "string" &&
      (pending.stage === "DESIGN" || pending.stage === "IMPLEMENTATION") &&
      (pending.targetRevision === undefined || typeof pending.targetRevision === "string") &&
      typeof pending.key === "string" && pending.key.length > 0 &&
      Array.isArray(pending.urls) && pending.urls.every((url) => typeof url === "string") &&
      (pending.reviewRecorded === undefined || typeof pending.reviewRecorded === "boolean") &&
      Array.isArray(pending.imageIds) && pending.imageIds.every((id) => typeof id === "string")
      ? pending as PendingReviewFeedback : null;
  } catch {
    return null;
  }
}

/** A page reload loses the in-memory image store; a normal form remount does not. */
export function reviewImagesMissingAfterReload(
  pending: PendingReviewFeedback | null, imageIds: string[],
): boolean {
  return !!pending && pending.imageIds.length > 0 && imageIds.length === 0;
}

/** Preserve an accepted review when a reload loses its image previews. */
export function matchesPendingReviewFeedback(
  pending: PendingReviewFeedback | null, draft: string, imageIds: string[], restoredAfterReload: boolean,
): pending is PendingReviewFeedback {
  if (!pending || pending.draft !== draft) return false;
  return JSON.stringify(pending.imageIds) === JSON.stringify(imageIds) ||
    (restoredAfterReload && imageIds.length === 0);
}

export function savePendingReviewFeedback(taskId: string, pending: PendingReviewFeedback): void {
  if (typeof sessionStorage === "undefined") return;
  try { sessionStorage.setItem(storageKey(taskId), JSON.stringify(pending)); } catch { /* Storage unavailable; the review is still saved server-side. */ }
}

export function clearPendingReviewFeedback(taskId: string): void {
  if (typeof sessionStorage === "undefined") return;
  try { sessionStorage.removeItem(storageKey(taskId)); } catch { /* Best effort. */ }
}
