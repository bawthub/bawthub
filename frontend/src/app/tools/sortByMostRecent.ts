import { toEpochMs } from "@/lib/dates";

const TIME_KEYS = [
  "timestamp",
  "created_at",
  "updated_at",
  "started_at",
  "finished_at",
  "last_run_at",
  "next_run_at",
  "session_start_time",
  "session_end_time",
] as const;

function recordTime(item: unknown): number {
  if (item && typeof item === "object") {
    for (const key of TIME_KEYS) {
      const at = toEpochMs((item as Record<string, unknown>)[key]);
      if (at !== null) return at;
    }
  }
  return Number.NEGATIVE_INFINITY;
}

/** Newest first by whichever time field each record has; records without one keep their order, last. */
export function sortByMostRecent<T>(items: T[]): T[] {
  return items
    .map((item) => ({ item, at: recordTime(item) }))
    .sort((a, b) => (a.at === b.at ? 0 : b.at - a.at))
    .map(({ item }) => item);
}
