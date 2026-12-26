import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { onAppEvent } from "@/lib/appEvents";
import { useLiveRefresh } from "@/lib/notifications/liveRefresh";
import { scheduleRequest, schedulesKey, type PromptSchedule, type ScheduleRun } from "./api";

export function useScheduleEvents(user: string) {
  const client = useQueryClient();
  useEffect(() => {
    return onAppEvent(["app:prompt-schedule-changed", "app:inter-bot-delivery", "app:turn-complete"], (payload) => {
      const detail = payload as { owner_user_id?: string; user_id?: string | null } | null;
      const owner = detail?.owner_user_id ?? detail?.user_id;
      if (owner && owner !== user) return;
      void client.invalidateQueries({ queryKey: schedulesKey(user) });
    });
  }, [client, user]);
  // TASK-2109: scheduler sweeps move runs (queued, running, finished) with no
  // per-user frame; llm-bawt sends state_changed `schedules` instead. Missed
  // events are repaired by app:resync (TASK-1184), never by a timer.
  useLiveRefresh(() => { void client.invalidateQueries({ queryKey: schedulesKey(user) }); },
    { stateTopics: ["schedules"], enabled: !!user });
}
/** The events above drive every schedule view; no query here polls. */
export function useSchedule(user: string, id: string | null) {
  return useQuery({
    queryKey: [...schedulesKey(user), "detail", id],
    queryFn: ({ signal }) => scheduleRequest<PromptSchedule>(user, `/${encodeURIComponent(id!)}`, { signal }),
    enabled: !!user && !!id,
  });
}
export function useScheduleRuns(user: string, id: string, offset: number) {
  return useQuery({
    queryKey: [...schedulesKey(user), "runs", id, offset],
    queryFn: ({ signal }) => scheduleRequest<{ runs: ScheduleRun[]; total_count: number }>(user, `/${encodeURIComponent(id)}/runs`, { signal }, { limit: 20, offset }),
    enabled: !!user && !!id,
  });
}
