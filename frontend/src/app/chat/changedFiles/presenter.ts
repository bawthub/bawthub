import type {
  ChangedFilesSummary,
  ConversationChangedFilesSummary,
} from "./types";

/** Latest visible turn eligible to own the conversation-scoped presenter. */
export function selectVisibleChangedFilesTurnId(
  summaries: Array<ChangedFilesSummary | null | undefined>,
): string | null {
  for (let index = summaries.length - 1; index >= 0; index -= 1) {
    const summary = summaries[index];
    // Live completion includes empty summaries for /new and ordinary no-edit
    // replies. They render no card, so must never steal the aggregate anchor.
    // Ignore stale empty metadata too, not just newly normalized stream patches.
    if (summary?.turn_id && summary.files.length > 0) {
      return summary.turn_id;
    }
  }
  return null;
}

/**
 * Keep the presenter attached while `/new` transiently clears message metadata.
 * TanStack Query retains the prior anchored aggregate as placeholder data; its
 * latest turn remains the owner until visible history supplies an anchor again.
 */
export function resolveChangedFilesPresenterTurnId(
  visibleTurnId: string | null,
  aggregate: ConversationChangedFilesSummary | null | undefined,
): string | null {
  if (visibleTurnId && aggregate?.turn_ids.includes(visibleTurnId)) {
    return visibleTurnId;
  }
  return aggregate?.turn_id || visibleTurnId;
}
