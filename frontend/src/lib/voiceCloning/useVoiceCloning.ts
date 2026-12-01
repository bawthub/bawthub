import { useCallback } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLiveRefresh } from "@/app/notifications/liveRefresh";
import { getCloningStatus } from "./cloningApi";

export const VOICE_CLONING_QUERY_KEY = ["voice-cloning-status"] as const;

/**
 * TASK-2664: the install's voice-cloning state. Read on mount, then again on
 * each `voice_cloning` state change (token saved/removed, download progress,
 * Alba ready) and on app resync. No timers.
 */
export function useVoiceCloning(enabled = true) {
  const query = useQuery({
    queryKey: VOICE_CLONING_QUERY_KEY,
    queryFn: () => getCloningStatus(),
    enabled,
    refetchOnWindowFocus: false,
  });
  const { refetch } = query;
  useLiveRefresh(() => { void refetch(); }, { enabled, stateTopics: ["voice_cloning"] });
  // After this browser's own save/remove, read at once rather than waiting.
  const reload = useCallback(() => { void refetch(); }, [refetch]);

  const error = query.error ? (query.error instanceof Error ? query.error.message : "Couldn't read the voice cloning status.") : null;
  return { status: query.data ?? null, error, reload };
}
