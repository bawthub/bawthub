"use client";

import { useBots } from "@/lib/useBots";

/** What a bot picker with nothing in it says: still loading, couldn't load, or
 *  `empty` once the list was read and really has no bots (TASK-4224). */
export function useBotListMessage(empty: string): string {
  const { isLoading, initialLookupFailed } = useBots();
  if (isLoading) return "Loading bots…";
  return initialLookupFailed ? "Couldn't load bots." : empty;
}
