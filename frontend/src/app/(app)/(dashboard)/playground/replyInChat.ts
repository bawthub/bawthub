import { useChatUiStore } from "@/app/chat/useChatUiStore";
import { draftWithReference } from "./artifactReply";

/** Put a reference on top of whatever that bot's message box holds, and go to its chat. Sends nothing. */
export function replyInChat(botSlug: string, reference: string, go: (path: string) => void): void {
  const store = useChatUiStore.getState();
  store.setDraft(botSlug, draftWithReference(store.byBot[botSlug]?.draft ?? "", reference));
  go(`/chat/${encodeURIComponent(botSlug)}`);
}
