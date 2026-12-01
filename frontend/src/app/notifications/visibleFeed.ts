type ApprovalFeedItem = {
  metadata?: { type?: string; requestId?: unknown } | null;
};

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
