import type { TimelineEntry } from "./useTimelineData";

// Group by proximity to other turns in the view, not age relative to the clock.
// Sorting a copy here keeps the existing grid order (including working bots)
// completely independent of the visual grouping.
const WINDOW_MS = 15 * 60 * 1000;

export interface RelayTimeGroup {
  number: number;
  count: number;
  label: string;
  /** Slate mix shared by the cohort, driven by its distance from the newest. */
  fade: number;
}

function compactDuration(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${Math.max(1, minutes)}m`;
  const hours = Math.round(ms / 3_600_000);
  if (hours < 24) return `${hours}h`;
  return `${Math.round(ms / 86_400_000)}d`;
}

export function groupRelayTimes(entries: Pick<TimelineEntry, "id" | "timestamp">[]): Map<string, RelayTimeGroup> {
  const chronological = [...entries]
    .filter((entry) => Number.isFinite(entry.timestamp) && entry.timestamp > 0)
    .sort((a, b) => b.timestamp - a.timestamp || a.id.localeCompare(b.id));
  const clusters: (typeof chronological)[] = [];
  for (const entry of chronological) {
    const last = clusters[clusters.length - 1];
    if (last && last[0].timestamp - entry.timestamp <= WINDOW_MS) last.push(entry);
    else clusters.push([entry]);
  }

  const result = new Map<string, RelayTimeGroup>();
  clusters.forEach((cluster, index) => {
    const span = cluster[0].timestamp - cluster[cluster.length - 1].timestamp;
    const gap = index > 0
      ? clusters[index - 1][clusters[index - 1].length - 1].timestamp - cluster[0].timestamp
      : 0;
    const together = cluster.length > 1
      ? `${cluster.length} bots · ${span ? `within ${compactDuration(span)}` : "same time"}`
      : "1 bot";
    const label = index === 0 ? `Latest · ${together}` : `${compactDuration(gap)} gap · ${together}`;
    const distanceHours = (chronological[0].timestamp - cluster[0].timestamp) / 3_600_000;
    // Log scale distinguishes minutes / hours / days without washing out every
    // older card as soon as one much newer turn arrives. Same cohort, same fade.
    const fade = Math.min(0.8, Math.log2(1 + distanceHours) * 0.14);
    const group: RelayTimeGroup = { number: index + 1, count: cluster.length, label, fade };
    for (const entry of cluster) result.set(entry.id, group);
  });
  return result;
}
