import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { taskChangedRows } from "@/app/tasks/taskChangedEvents";
import { onAppEvent } from "@/lib/appEvents";
import { useLiveRefresh } from "@/lib/notifications/liveRefresh";
import { cardStateOf } from "@/lib/playgroundCardState";
import type { PlaygroundList } from "./api";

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

  // A card's new status arrives with the event, so it goes straight into the lists (TASK-4484).
  useEffect(() => !enabled ? undefined : onAppEvent("app:task-changed", (detail) => {
    const cards = new Map(taskChangedRows(detail)?.rows.map((card) => [card.shortId, card]));
    if (!cards.size) return;
    queryClient.setQueriesData<PlaygroundList>({ queryKey: ["playground", "page"] }, (list) => list && {
      ...list,
      items: list.items.map((item) => {
        const card = item.task_id ? cards.get(item.task_id) : undefined;
        return card ? { ...item, card_state: cardStateOf(item.id, card) } : item;
      }),
    });
  }), [enabled, queryClient]);
}
