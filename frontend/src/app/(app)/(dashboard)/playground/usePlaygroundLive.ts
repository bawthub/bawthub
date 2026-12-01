import { useQueryClient } from "@tanstack/react-query";
import { useLiveRefresh } from "@/app/notifications/liveRefresh";

/**
 * Keep every `["playground", …]` query current without a timer (TASK-1184).
 * llm-bawt publishes the `playground` topic whenever an artifact arrives or
 * its mailbox state moves, from any client, bot or the purge, so another
 * device's read/archive/trash shows here too. `notifications:refresh` covers
 * the bell entry a send records; app:resync repairs anything missed.
 */
export function usePlaygroundLive(enabled = true): void {
  const queryClient = useQueryClient();
  useLiveRefresh(() => { void queryClient.invalidateQueries({ queryKey: ["playground"] }); }, {
    windowEvents: ["app:turn-complete", "notifications:refresh"],
    stateTopics: ["playground"],
    enabled,
  });
}
