import { useQuery } from "@tanstack/react-query";
import { useAppStore } from "@/app/useAppStore";
import type { TaskRetro, WeeklyRetro } from "@/lib/taskRetro";

async function read<T>(path: string, user: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(`${path}${path.includes("?") ? "&" : "?"}userId=${encodeURIComponent(user)}`, { signal });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(body?.error ?? "Retro is temporarily unavailable.");
  }
  return response.json() as Promise<T>;
}
export function useTaskRetro(taskRef: string) {
  const user = useAppStore((s) => s.selectedUser);
  return useQuery({
    queryKey: ["task-retro", user, taskRef], enabled: !!user, staleTime: 60_000, retry: false,
    queryFn: ({ signal }) => read<TaskRetro>(`/api/tasks/retros/task/${encodeURIComponent(taskRef)}`, user!, signal),
  });
}
/** `query` is the retro view's URL query (from, to, bots, roles; TASK-2752). */
export function useWeeklyRetro(query: string) {
  const user = useAppStore((s) => s.selectedUser);
  return useQuery({
    queryKey: ["weekly-retro", user, query], enabled: !!user, staleTime: 60_000, retry: false,
    queryFn: ({ signal }) => read<WeeklyRetro>(`/api/tasks/retros/weekly?${query}`, user!, signal),
  });
}
