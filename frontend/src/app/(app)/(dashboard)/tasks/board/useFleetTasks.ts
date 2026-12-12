import { keepPreviousData, useQuery } from "@tanstack/react-query";

// TASK-1754: GET /api/tasks/fleet (server/routes/task-fleet.ts): the task
// each agent's running (or last) turn is on, resolved by llm-bawt from the
// turn's own records, and the Doing tasks no turn has touched in the window.

export interface FleetTaskRef { id: string; shortId: string; title: string; status: string }
export interface FleetBotTask {
  task: FleetTaskRef;
  source: "association" | "delivery" | "mutation" | "active_assignment";
  running: boolean;
  at: string | null;
}
export interface FleetView {
  available: boolean;
  windowHours: number;
  bots: Record<string, FleetBotTask>;
  executing: string[] | null;
  stale: string[];
}

export const FLEET_QUERY_KEY = ["tasks-fleet"] as const;

/**
 * Refetched when the set of working bots changes (turn events) and on
 * task_changed (FLEET_QUERY_KEY is a task collection key).
 */
export function useFleetTasks(workingKey: string) {
  return useQuery<FleetView>({
    queryKey: [...FLEET_QUERY_KEY, workingKey],
    queryFn: async () => {
      const r = await fetch("/api/tasks/fleet", { cache: "no-store" });
      if (!r.ok) throw new Error("Failed to load fleet tasks");
      return r.json();
    },
    // Each working-set change is a new key; keep showing the last answer
    // while it loads, or the strip flashes back to "Checking activity…"
    // every time a bot starts or ends a turn (TASK-3124).
    placeholderData: keepPreviousData,
    // No timer (TASK-1184): task_changed, turn events and app:resync refresh
    // it. A Doing task ages into the stale list (4 h idle) at the next of
    // those, which on this fleet is minutes, not hours.
  });
}
