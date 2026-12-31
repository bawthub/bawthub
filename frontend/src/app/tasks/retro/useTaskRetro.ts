import { requestJson } from "@/lib/apiClient";
import { useQuery } from "@tanstack/react-query";
import { useAppStore } from "@/lib/useAppStore";
import type { TaskRetro, WeeklyRetro } from "@/lib/taskRetro";

const read = <T>(path: string, user: string, signal: AbortSignal) =>
  requestJson<T>(`${path}${path.includes("?") ? "&" : "?"}userId=${encodeURIComponent(user)}`, { signal }, "Usage is temporarily unavailable");

export function useTaskRetro(taskRef: string) {
  const user = useAppStore((s) => s.selectedUser);
  return useQuery({
    queryKey: ["task-retro", user, taskRef], enabled: !!user, staleTime: 60_000, retry: false,
    queryFn: ({ signal }) => read<TaskRetro>(`/api/tasks/retros/task/${encodeURIComponent(taskRef)}`, user!, signal),
  });
}
/** `query` is the retro view's URL query (from, to, bots, roles; TASK-2752) and the reader's time zone. */
export function useWeeklyRetro(query: string) {
  const user = useAppStore((s) => s.selectedUser);
  return useQuery({
    queryKey: ["weekly-retro", user, query], enabled: !!user, staleTime: 60_000, retry: false,
    queryFn: ({ signal }) => read<WeeklyRetro>(`/api/tasks/retros/weekly?${query}`, user!, signal),
  });
}
