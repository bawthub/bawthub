import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLiveRefresh } from "@/app/notifications/liveRefresh";
import { scheduleRequest, schedulesKey, type PromptSchedule, type ScheduleRun } from "./api";

export function useScheduleEvents(user: string) {
  const client = useQueryClient();
  useEffect(() => {
    const invalidate = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      const owner = detail?.owner_user_id ?? detail?.user_id;
      if (owner && owner !== user) return;
      void client.invalidateQueries({ queryKey: schedulesKey(user) });
    };
    const names = ["app:prompt-schedule-changed", "app:inter-bot-delivery", "app:turn-complete"];
    names.forEach((name) => window.addEventListener(name, invalidate));
    return () => names.forEach((name) => window.removeEventListener(name, invalidate));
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
