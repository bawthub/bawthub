type ApprovalFeedItem = {
  metadata?: { type?: string; requestId?: unknown } | null;
};

/** One row per ops job: none when the bell's job list already shows it, else its newest. */
export function visibleOpsJobFeedItems<T extends { metadata?: { type?: unknown; jobId?: unknown } | null }>(
  items: readonly T[], listedJobIds: ReadonlySet<string>,
): T[] {
  const seen = new Set(listedJobIds);
  return items.filter(({ metadata }) => {
    if (metadata?.type !== "ops_job" || typeof metadata.jobId !== "string") return true;
    if (seen.has(metadata.jobId)) return false;
    seen.add(metadata.jobId);
    return true;
  });
}

/** Pending approvals belong to the pinned section; resolved approvals remain in feed history. */
export function visibleApprovalFeedItems<T extends ApprovalFeedItem>(
  items: readonly T[], pendingRequestIds: ReadonlySet<string>,
): T[] {
  return items.filter((item) => !(
    item.metadata?.type === "approval" &&
    typeof item.metadata.requestId === "string" &&
    pendingRequestIds.has(item.metadata.requestId)
  ));
}
