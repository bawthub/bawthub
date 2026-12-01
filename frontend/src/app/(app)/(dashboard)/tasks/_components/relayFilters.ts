import type { TimelineFilter, TimeRange } from "../TasksViewContext";

/** Relay status/time filter vocabulary shared by the inline (desktop) segments
 *  and the mobile Filter menu, so both surfaces say the same thing. */
export interface RelayFilterOption<T extends string> {
  value: T;
  /** Short segment label (desktop inline controls, trigger summary). */
  short: string;
  /** Spelled-out label for the mobile menu, where nothing is icon-only. */
  label: string;
  hint?: string;
}

export const STATUS_OPTIONS: RelayFilterOption<TimelineFilter>[] = [
  { value: "all", short: "All", label: "All activity" },
  { value: "working", short: "Working", label: "Working now", hint: "Bots mid-turn" },
  { value: "complete", short: "Done", label: "Done", hint: "Finished turns" },
];

export const TIME_OPTIONS: RelayFilterOption<TimeRange>[] = [
  { value: "all", short: "Any time", label: "Any time" },
  { value: "1h", short: "1h", label: "Last hour" },
  { value: "6h", short: "6h", label: "Last 6 hours" },
  { value: "24h", short: "24h", label: "Last 24 hours" },
  { value: "older", short: "Older", label: "Older than 24 hours" },
];

const shortFor = <T extends string>(options: RelayFilterOption<T>[], value: T) =>
  options.find((option) => option.value === value)?.short ?? value;

/** Number of filters narrowing the relay (0–2). */
export function activeRelayFilterCount(status: TimelineFilter, range: TimeRange): number {
  return (status === "all" ? 0 : 1) + (range === "all" ? 0 : 1);
}

/** Trigger text: "Filter" when nothing narrows, otherwise the active parts. */
export function relayFilterSummary(status: TimelineFilter, range: TimeRange): string {
  const parts = [
    status === "all" ? null : shortFor(STATUS_OPTIONS, status),
    range === "all" ? null : shortFor(TIME_OPTIONS, range),
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : "Filter";
}
