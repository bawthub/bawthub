"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useLocation } from "react-router-dom";
import type { RelayPageMode } from "./_components/RelayGridControls";
import {
  clampRelayGrid,
  DEFAULT_RELAY_GRID,
  DEFAULT_RELAY_SORT,
  loadRelayGrid,
  readRelayGrid,
  readRelaySort,
  type RelayGridDims,
  type RelaySort,
} from "./_components/relayGrid";
import {
  ALL_TASKS_PREFS_KEY,
  LEGACY_ALL_TASKS_KEYS,
  allTasksUrlFilters,
  allTasksUrlKey,
  openingAllTasksFilters,
  readAllTasksPrefs,
  readLegacyAllTasksPrefs,
  useAllTasksView,
  type SavedAllTasksFilters,
} from "./all/allTasksView";
import { useTaskViewPrefs } from "./useTaskViewPrefs";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";

/**
 * Central view state for the /tasks route group.
 *
 * Both `TasksToolbar` (the page-options bar, in layout) and `page.tsx`
 * (the Relay view) consume this — the toolbar renders the view controls,
 * and the page reads mode/grid dims/sort/filter/time-range to
 * render the wall. The Relay view and the All Tasks filters are saved per
 * user on the server (TASK-1386, useTaskViewPrefs); a link's params win.
 */

export type TimelineFilter = "all" | "working" | "complete";
export type TimeRange = "all" | "1h" | "6h" | "24h" | "older";

/** The saved Relay view. */
export interface RelayPrefs {
  mode: RelayPageMode;
  grid: RelayGridDims;
  sort: RelaySort;
  filter: TimelineFilter;
  range: TimeRange;
}

export const RELAY_PREFS_KEY = ACCOUNT_PREF_KEYS.relayView;

export const DEFAULT_RELAY_PREFS: RelayPrefs = {
  mode: "split",
  grid: DEFAULT_RELAY_GRID,
  sort: DEFAULT_RELAY_SORT,
  filter: "all",
  range: "all",
};

const isMode = (v: unknown): v is RelayPageMode => v === "split" || v === "grid";
const isFilter = (v: unknown): v is TimelineFilter => v === "all" || v === "working" || v === "complete";
const isRange = (v: unknown): v is TimeRange => v === "all" || v === "1h" || v === "6h" || v === "24h" || v === "older";
const isSort = (v: unknown): v is RelaySort => typeof v === "string" && readRelaySort(v) === v;

/** A stored value as Relay prefs; an invalid field takes its default. Null when it isn't an object. */
export function readRelayPrefs(value: unknown): RelayPrefs | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  return {
    mode: isMode(v.mode) ? v.mode : DEFAULT_RELAY_PREFS.mode,
    grid: readRelayGrid(v.grid ? JSON.stringify(v.grid) : null) ?? DEFAULT_RELAY_PREFS.grid,
    sort: isSort(v.sort) ? v.sort : DEFAULT_RELAY_PREFS.sort,
    filter: isFilter(v.filter) ? v.filter : DEFAULT_RELAY_PREFS.filter,
    range: isRange(v.range) ? v.range : DEFAULT_RELAY_PREFS.range,
  };
}

/** The global localStorage keys used before TASK-1386; imported once, then removed. */
const LEGACY_RELAY = {
  mode: "relay-page-mode",
  /** Pre-TASK-1539 "Show N" count. */
  count: "relay-grid-card-count",
  grid: "relay-grid-dims",
  sort: "relay-sort",
  filter: "relay-timeline-filter",
  range: "relay-time-range",
} as const;
export const LEGACY_RELAY_KEYS = Object.values(LEGACY_RELAY);

/** The pre-TASK-1386 global Relay view; null when none is stored. */
export function readLegacyRelayPrefs(storage: Pick<Storage, "getItem">): RelayPrefs | null {
  const raw = Object.fromEntries(LEGACY_RELAY_KEYS.map((k) => [k, storage.getItem(k)])) as Record<string, string | null>;
  if (Object.values(raw).every((v) => v === null)) return null;
  const sort = raw[LEGACY_RELAY.sort];
  return readRelayPrefs({
    mode: raw[LEGACY_RELAY.mode],
    grid: loadRelayGrid(raw[LEGACY_RELAY.grid], raw[LEGACY_RELAY.count]).dims,
    sort: sort === null ? undefined : readRelaySort(sort),
    filter: raw[LEGACY_RELAY.filter],
    range: raw[LEGACY_RELAY.range],
  });
}

/** Relay options a link carries (?mode= ?sort= ?filter= ?range=). */
export function relayUrlPrefs(params: URLSearchParams): Partial<RelayPrefs> {
  const out: Partial<RelayPrefs> = {};
  const mode = params.get("mode"), sort = params.get("sort"), filter = params.get("filter"), range = params.get("range");
  if (isMode(mode)) out.mode = mode;
  if (isSort(sort)) out.sort = sort;
  if (isFilter(filter)) out.filter = filter;
  if (isRange(range)) out.range = range;
  return out;
}

function storage(): Pick<Storage, "getItem"> {
  try {
    return localStorage;
  } catch {
    return { getItem: () => null };
  }
}

interface TasksViewState {
  mode: RelayPageMode;
  setMode: (m: RelayPageMode) => void;
  /** Grid mode's Columns × Rows; capacity is cols × rows (TASK-1539). */
  gridDims: RelayGridDims;
  setGridDims: (d: RelayGridDims) => void;
  /** Bot card order, in grid and split modes. */
  sort: RelaySort;
  setSort: (s: RelaySort) => void;
  timelineFilter: TimelineFilter;
  setTimelineFilter: (f: TimelineFilter) => void;
  timeRange: TimeRange;
  setTimeRange: (r: TimeRange) => void;
}

const TasksViewContext = createContext<TasksViewState | null>(null);

const readLegacyRelay = () => readLegacyRelayPrefs(storage());
const readLegacyAllTasks = () => readLegacyAllTasksPrefs(storage());

/** Keeps the All Tasks filters (a zustand store) on the user's saved ones. */
function useAllTasksPrefs(pathname: string, search: string) {
  const hydrate = useAllTasksView((s) => s.hydrate);
  const setPersist = useAllTasksView((s) => s.setPersist);
  const onAllTasks = pathname === "/tasks/all";
  const url = onAllTasks ? new URLSearchParams(search) : new URLSearchParams();
  const urlKey = allTasksUrlKey(url);
  const apply = useCallback((saved: SavedAllTasksFilters | null, opening: boolean) => {
    // A save from elsewhere keeps this tab's search, which is never saved.
    const url = opening
      ? allTasksUrlFilters(new URLSearchParams(urlKey))
      : { query: useAllTasksView.getState().filters.query };
    hydrate(openingAllTasksFilters(saved, url));
  }, [hydrate, urlKey]);
  const save = useTaskViewPrefs({
    key: ALL_TASKS_PREFS_KEY,
    read: readAllTasksPrefs,
    readLegacy: readLegacyAllTasks,
    legacyKeys: LEGACY_ALL_TASKS_KEYS,
    apply,
    urlKey,
  });
  useEffect(() => {
    setPersist(save);
    return () => setPersist(null);
  }, [save, setPersist]);
}

export function TasksViewProvider({ children }: { children: ReactNode }) {
  const { pathname, search } = useLocation();
  useAllTasksPrefs(pathname, search);

  const [view, setView] = useState<RelayPrefs>(DEFAULT_RELAY_PREFS);
  const viewRef = useRef(view);
  useLayoutEffect(() => {
    viewRef.current = view;
  }, [view]);

  const relayUrl = pathname === "/tasks/relay" ? relayUrlPrefs(new URLSearchParams(search)) : {};
  const relayUrlKey = JSON.stringify(relayUrl);
  const applyRelay = useCallback((saved: RelayPrefs | null, opening: boolean) => {
    const url = opening ? (JSON.parse(relayUrlKey) as Partial<RelayPrefs>) : {};
    const next = { ...DEFAULT_RELAY_PREFS, ...saved, ...url };
    viewRef.current = next;
    setView(next);
  }, [relayUrlKey]);
  const saveRelay = useTaskViewPrefs({
    key: RELAY_PREFS_KEY,
    read: readRelayPrefs,
    readLegacy: readLegacyRelay,
    legacyKeys: LEGACY_RELAY_KEYS,
    apply: applyRelay,
    urlKey: relayUrlKey,
  });

  const change = useCallback((patch: Partial<RelayPrefs>) => {
    const next = { ...viewRef.current, ...patch };
    viewRef.current = next;
    setView(next);
    saveRelay(next);
  }, [saveRelay]);

  const setMode = useCallback((mode: RelayPageMode) => change({ mode }), [change]);
  const setGridDims = useCallback((d: RelayGridDims) => change({ grid: clampRelayGrid(d) }), [change]);
  const setSort = useCallback((sort: RelaySort) => change({ sort }), [change]);
  const setTimelineFilter = useCallback((filter: TimelineFilter) => change({ filter }), [change]);
  const setTimeRange = useCallback((range: TimeRange) => change({ range }), [change]);

  const value = useMemo<TasksViewState>(
    () => ({
      mode: view.mode, setMode,
      gridDims: view.grid, setGridDims,
      sort: view.sort, setSort,
      timelineFilter: view.filter, setTimelineFilter,
      timeRange: view.range, setTimeRange,
    }),
    [view, setMode, setGridDims, setSort, setTimelineFilter, setTimeRange],
  );

  return <TasksViewContext.Provider value={value}>{children}</TasksViewContext.Provider>;
}

export function useTasksView(): TasksViewState {
  const v = useContext(TasksViewContext);
  if (!v) throw new Error("useTasksView must be used inside <TasksViewProvider>");
  return v;
}
