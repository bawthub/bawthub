import { queryOptions } from "@tanstack/react-query";
import type { TrackedRepoRef } from "@/lib/navigation/trackedRepoRows";

/** The tracked repositories by name (TASK-2186); a DB read, no Git scan. */
export const trackedReposQuery = queryOptions({
  queryKey: ["repos", "tracked"],
  queryFn: async (): Promise<TrackedRepoRef[]> => {
    const res = await fetch("/api/repos/tracked");
    if (!res.ok) return [];
    return ((await res.json()) as { repos?: TrackedRepoRef[] }).repos ?? [];
  },
  staleTime: 60_000,
});
