import { usePathname, useRouter, useSearchParams } from "@/lib/routing";
import type { ChatHistoryApi, UseChatHistoryArgs } from "./useChatHistory";

type Args = Pick<UseChatHistoryArgs, "anchorMessageId" | "unlockAndFollow"> &
  Pick<ChatHistoryApi, "loadRecentHistory" | "cancelHistoryRequests"> & {
    hasMoreNewer: boolean;
    /** Pane-local anchor adapter; omitted preserves existing URL callers. */
    clearAnchor?: () => void;
  };

/** Both latest controls leave only the message anchor, never the selected thread. */
export function useFollowLatest({ anchorMessageId, hasMoreNewer, unlockAndFollow,
  loadRecentHistory, cancelHistoryRequests, clearAnchor }: Args) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  return () => {
    if (anchorMessageId) {
      // Revoke writers synchronously, before React commits the URL transition.
      cancelHistoryRequests();
      if (clearAnchor) {
        clearAnchor();
        return;
      }
      const params = new URLSearchParams(searchParams);
      params.delete("message");
      const query = params.toString();
      router.push(query ? `${pathname}?${query}` : pathname);
      // The history scope effect owns the authoritative reload and final follow.
    } else if (hasMoreNewer) {
      void loadRecentHistory(true);
    } else {
      unlockAndFollow({ settle: true });
    }
  };
}
