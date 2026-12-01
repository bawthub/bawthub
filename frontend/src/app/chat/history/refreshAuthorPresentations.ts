import { useChatStore, type Message } from "../useChatStore";
import type { MessageAuthor } from "../messageAuthor";

/** Repaint cached transcript rows from authoritative history presentation.
 * One update per identity avoids per-message store churn. */
export function refreshHistoryAuthorPresentations(messages: Message[]): void {
  const byIdentity = new Map<string, MessageAuthor>();
  for (const message of messages) {
    const author = message.author;
    if (!author?.presentationResolved || !author.entityType || !author.entityId) continue;
    byIdentity.set(`${author.entityType}:${author.entityId}`, author);
  }
  for (const author of byIdentity.values()) {
    useChatStore.getState().refreshAuthorPresentation(
      author.entityType!,
      author.entityId!,
      author,
    );
  }
}
