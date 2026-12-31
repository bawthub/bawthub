"use client";

// The All Tasks page's view state (TASK-1382): the filters and the grid's
// column handle. The page's options live in the Tasks section bar, which the
// layout renders, so the grid and the bar share this store instead of the
// grid's local state. The filters but the search are saved per user
// (TASK-1386); a link's params win (see TasksViewContext).

import { create } from "zustand";
import type { Column, GridApi } from "ag-grid-community";
import { OPEN_STATUSES, CLOSED_STATUSES } from "@/app/tasks/taskStatus";
import { hasLabel, parseLabelQuery } from "@/lib/taskLabels";
import { matchesTaskRowFilters, projectFilterOptions } from "@/lib/taskRowFilters";
import type { AllTasksRow } from "../_components/useTasksGrid";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";

/** The grid's saved column layout (order, widths, visibility, pinning, sort). */

export type StatusFilter = "open" | "closed" | "all";

export const STATUS_FILTERS: { value: StatusFilter; label: string }[] = [
  { value: "open", label: "Open" },
  { value: "closed", label: "Closed" },
  { value: "all", label: "All" },
];

const DAY_MS = 86_400_000;
export const TIME_FILTERS: { value: string; label: string; ms: number }[] = [
  { value: "all", label: "Any time", ms: 0 },
  { value: "1d", label: "Updated · 24h", ms: DAY_MS },
  { value: "7d", label: "Updated · 7 days", ms: 7 * DAY_MS },
  { value: "30d", label: "Updated · 30 days", ms: 30 * DAY_MS },
  { value: "90d", label: "Updated · 90 days", ms: 90 * DAY_MS },
];

export interface AllTasksFilters {
  status: StatusFilter;
  project: string;
  time: string;
  bot: string;
  priority: string;
  query: string;
  /** TASK-4931: from the URL alone (useLabelFilter), so never in the store or saved; empty/absent = any. */
  label?: string;
}

export const DEFAULT_FILTERS: AllTasksFilters = {
  status: "open",
  project: "all",
  time: "all",
  bot: "all",
  priority: "all",
  query: "",
};

/** The filters that are saved per user: all but the search (TASK-1386, like the board). */
export type SavedAllTasksFilters = Partial<Omit<AllTasksFilters, "query" | "label">>;
const SAVED_KEYS = ["status", "project", "time", "bot", "priority"] as const;

/** The server preference key. */
export const ALL_TASKS_PREFS_KEY = ACCOUNT_PREF_KEYS.allTasksView;

/** The global localStorage keys used before TASK-1386; imported once, then removed. */
const LEGACY_KEYS: Record<Exclude<keyof AllTasksFilters, "label">, string> = {
  status: "tasks-grid-status",
  project: "tasks-grid-project",
  time: "tasks-grid-time",
  bot: "tasks-grid-bot",
  priority: "tasks-grid-priority",
  query: "tasks-grid-search",
};
export const LEGACY_ALL_TASKS_KEYS = Object.values(LEGACY_KEYS);

/** A stored value as saved filters: only known keys' valid, non-default strings. Null when it isn't an object. */
export function readAllTasksPrefs(value: unknown): SavedAllTasksFilters | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const out: SavedAllTasksFilters = {};
  for (const key of SAVED_KEYS) {
    const v = (value as Record<string, unknown>)[key];
    if (typeof v !== "string" || !v || v === DEFAULT_FILTERS[key]) continue;
    if (key === "status" && !STATUS_FILTERS.some((s) => s.value === v)) continue;
    (out as Record<string, string>)[key] = v;
  }
  return out;
}

/** The pre-TASK-1386 global filters (each a JSON string); null when none is stored. The search is not carried over. */
export function readLegacyAllTasksPrefs(storage: Pick<Storage, "getItem">): SavedAllTasksFilters | null {
  const raw: Record<string, unknown> = {};
  let found = false;
  for (const key of SAVED_KEYS) {
    try {
      const item = storage.getItem(LEGACY_KEYS[key]);
      if (item === null) continue;
      found = true;
      raw[key] = JSON.parse(item);
    } catch {
      // Unreadable: skip it.
    }
  }
  return found ? readAllTasksPrefs(raw) : null;
}

export function savedAllTasksFilters(f: AllTasksFilters): SavedAllTasksFilters {
  return readAllTasksPrefs(f) ?? {};
}

/** Filters a link carries (?status= ?project= ?time= ?bot= ?priority= ?q=). */
export function allTasksUrlFilters(params: URLSearchParams): Partial<AllTasksFilters> {
  const out: Partial<AllTasksFilters> = {};
  for (const key of SAVED_KEYS) {
    const v = params.get(key);
    if (v === null || v === "") continue;
    if (key === "status" && !STATUS_FILTERS.some((s) => s.value === v)) continue;
    (out as Record<string, string>)[key] = v;
  }
  const q = params.get("q");
  if (q) out.query = q;
  return out;
}

/** The view's URL params as a stable string (only the ones it reads). */
export function allTasksUrlKey(params: URLSearchParams): string {
  return new URLSearchParams(Object.entries(allTasksUrlFilters(params)).map(([k, v]) => [k, String(v)])).toString();
}

/** What the page opens on: defaults, then the saved filters, then a link's params. */
export function openingAllTasksFilters(saved: SavedAllTasksFilters | null, url: Partial<AllTasksFilters>): AllTasksFilters {
  return { ...DEFAULT_FILTERS, ...saved, ...url };
}

interface AllTasksViewState {
  filters: AllTasksFilters;
  setFilter: <K extends keyof AllTasksFilters>(key: K, value: AllTasksFilters[K]) => void;
  clearFilters: () => void;
  /** Open on these filters (the user's saved view and a link's params); not saved. */
  hydrate: (filters: AllTasksFilters) => void;
  /** Saves a user's change; set by the tasks layout (useTaskViewPrefs). */
  persist: ((saved: SavedAllTasksFilters) => void) | null;
  setPersist: (persist: ((saved: SavedAllTasksFilters) => void) | null) => void;
  /** Bumped by clearFilters so the bar's search box drops its typed draft. */
  clearCount: number;
  /** The mounted grid's API; null when the grid isn't on screen (phone list). */
  gridApi: GridApi<AllTasksRow> | null;
  /** The grid's columns, refreshed whenever their visibility or order changes. */
  columns: Column<AllTasksRow>[];
  setGrid: (api: GridApi<AllTasksRow> | null) => void;
  /** "Now" for the Updated filter, fixed per visit so rows don't drift out mid-look. */
  anchor: number;
  resetAnchor: () => void;
  refreshColumns: () => void;
}

export const useAllTasksView = create<AllTasksViewState>((set, get) => ({
  filters: { ...DEFAULT_FILTERS },
  setFilter: (key, value) => {
    const filters = { ...get().filters, [key]: value };
    set({ filters });
    if (key !== "query") get().persist?.(savedAllTasksFilters(filters));
  },
  clearFilters: () => {
    set((s) => ({ filters: { ...DEFAULT_FILTERS }, clearCount: s.clearCount + 1 }));
    get().persist?.({});
  },
  // A changed search remounts the search box so its draft shows the new text.
  hydrate: (filters) => set((s) => ({ filters, clearCount: s.clearCount + Number(s.filters.query !== filters.query) })),
  persist: null,
  setPersist: (persist) => set({ persist }),
  clearCount: 0,
  gridApi: null,
  columns: [],
  anchor: Date.now(),
  resetAnchor: () => set({ anchor: Date.now() }),
  setGrid: (api) => set({ gridApi: api, columns: api ? [...(api.getColumns() ?? [])] : [] }),
  refreshColumns: () => set({ columns: [...(get().gridApi?.getColumns() ?? [])] }),
}));

/** Filters other than status and search that differ from the defaults. */
export function advancedFilterCount(f: AllTasksFilters): number {
  return Number(f.project !== "all") + Number(f.time !== "all") + Number(f.bot !== "all") + Number(f.priority !== "all")
    + Number(!!f.label);
}

export function filtersActive(f: AllTasksFilters): boolean {
  return f.status !== "open" || advancedFilterCount(f) > 0 || Boolean(f.query.trim());
}

export function taskSearchText(task: AllTasksRow): string {
  return [
    task.shortId,
    task.title,
    task.outcome,
    task.description,
    task.response,
    task.status,
    task.priority,
    task.agentBotId,
    task.project?.name,
    task.modelId,
    ...task.labels,
  ].filter(Boolean).join(" ").toLowerCase();
}

/** Rows matching status and time: the set whose projects the project picker offers. */
export function statusAndTimeRows(rows: AllTasksRow[], f: AllTasksFilters, now: number): AllTasksRow[] {
  let out = rows;
  if (f.status === "open") out = out.filter((r) => OPEN_STATUSES.has(r.status));
  else if (f.status === "closed") out = out.filter((r) => CLOSED_STATUSES.has(r.status));
  const tf = TIME_FILTERS.find((t) => t.value === f.time);
  if (tf && tf.ms > 0) {
    const cutoff = now - tf.ms;
    out = out.filter((r) => new Date(r.updatedAt).getTime() >= cutoff);
  }
  return out;
}

/**
 * Every filter applied, in the grid's order. Rows hold only excerpts of
 * description/response (TASK-1346), so `textMatches` (ids whose full text
 * matches, from useTaskTextMatches) also counts as a search hit.
 */
export function filterAllTasks(
  rows: AllTasksRow[],
  f: AllTasksFilters,
  now: number,
  textMatches?: ReadonlySet<string>,
): AllTasksRow[] {
  let out = statusAndTimeRows(rows, f, now).filter((r) => matchesTaskRowFilters(r, f));
  const { labels, text } = parseLabelQuery(f.query);
  if (labels.length) out = out.filter((r) => labels.every((label) => hasLabel(r, label)));
  const query = text.trim().toLowerCase();
  if (query) out = out.filter((r) => textMatches?.has(r.id) || taskSearchText(r).includes(query));
  return out;
}

/** The project picker's options: projects present under the current status and time. */
export function projectOptionsFor(rows: AllTasksRow[]): { value: string; label: string }[] {
  return projectFilterOptions(rows);
}

export function statusCounts(rows: AllTasksRow[]): Record<StatusFilter, number> {
  return {
    open: rows.filter((r) => OPEN_STATUSES.has(r.status)).length,
    closed: rows.filter((r) => CLOSED_STATUSES.has(r.status)).length,
    all: rows.length,
  };
}
