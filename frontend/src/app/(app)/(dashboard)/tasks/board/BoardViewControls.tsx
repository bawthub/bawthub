"use client";

// Board options in the Tasks section bar, after the Tasks tabs (TASK-1514):
// the Kanban / Status view switch, search, project and priority filters, and
// the Columns menu (the agent filter is the board's fleet strip). View, search,
// filters and the time filter live in the URL (?view= ?q= ?project= ?bot=
// ?priority= ?updated=), so the toolbar, the fleet strip and the board
// read one source and a filtered board is linkable. All but the search are
// also saved per user, and a bare /tasks/board opens the saved board
// (boardPrefs.ts, TASK-1380). Hidden columns are a per-browser preference per
// view (useBoardColumns).

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Check, Columns3, SquareKanban, Columns4, Info, RotateCcw, Search, X } from "lucide-react";
import AnchoredPopover from "@/lib/ui/AnchoredPopover";
import { FilterCount } from "@/app/SecondaryNavRows";
import { LabelFilterSelect } from "@/app/tasks/TaskLabels";
import { PRIORITY_FILTER_OPTIONS } from "@/app/tasks/taskPriority";
import { TASK_WAITING_ON, TASK_WAITING_ON_LABEL } from "@/lib/taskStatuses";

/** TASK-2115: narrow the board to WAITING tasks of one kind. Not saved, like the search. */
const WAITING_FILTER_OPTIONS = [
  { value: "all", label: "Any status" },
  ...TASK_WAITING_ON.map((k) => ({ value: k, label: `Waiting · ${TASK_WAITING_ON_LABEL[k]}` })),
];
import { Select } from "@/lib/ui";
import {
  activeTaskRowFilterCount,
  projectFilterOptions,
  type TaskRowFilters,
} from "@/lib/taskRowFilters";
import {
  BOARD_LANES,
  UPDATED_WINDOWS,
  boardFilterCount,
  boardScopeOf,
  type BoardView,
  type BoardUpdatedFilter,
} from "@/lib/taskBoard";
import { useTasksGrid } from "../_components/useTasksGrid";
import { canHideLane, laneLook } from "./boardModel";
import { useBoardColumns } from "./useBoardColumns";
import { usePreferences } from "@/lib/preferences";
import { useAppStore } from "@/lib/useAppStore";
import {
  BOARD_PREFS_KEY,
  boardPrefsToSave,
  hydrateBoardParams,
  localBoardPrefsKey,
  readBoardPrefs,
  withBoardParams,
  type BoardParamKey,
  type BoardPrefs,
} from "./boardPrefs";

type FilterKey = keyof TaskRowFilters;

/** This browser's copy of the user's saved board; null when there is none or storage is unavailable. */
function readLocalBoardPrefs(user: string): BoardPrefs | null {
  try {
    const raw = localStorage.getItem(localBoardPrefsKey(user));
    return raw ? readBoardPrefs(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

function writeLocalBoardPrefs(user: string, prefs: BoardPrefs): void {
  try {
    localStorage.setItem(localBoardPrefsKey(user), JSON.stringify(prefs));
  } catch {
    // Storage full or blocked: the server copy still saves.
  }
}

export function useBoardParams() {
  const [url, setParams] = useSearchParams();
  const prefs = usePreferences();
  const user = useAppStore((s) => s.selectedUser);

  // A bare /tasks/board opens the saved board (boardPrefs.ts). Render it at
  // once, before the URL catches up, so the defaults never flash.
  const server = prefs.loading ? undefined : readBoardPrefs(prefs.get<unknown>(BOARD_PREFS_KEY, null));
  const hydrated = hydrateBoardParams(url, server, readLocalBoardPrefs(user))?.toString() ?? null;
  const params = hydrated === null ? url : new URLSearchParams(hydrated);
  useLayoutEffect(() => {
    if (hydrated !== null) setParams(new URLSearchParams(hydrated), { replace: true });
  }, [hydrated, setParams]);
  // Keep this browser's copy on the server's, for the next cold load.
  const serverJson = server ? JSON.stringify(server) : null;
  useEffect(() => {
    if (serverJson !== null) writeLocalBoardPrefs(user, JSON.parse(serverJson) as BoardPrefs);
  }, [serverJson, user]);

  // Read the same way GET /api/tasks/board reads its query string (lib/taskBoard).
  const scope = boardScopeOf((key) => params.get(key));
  const { view, updated, query, lane } = scope;
  const { project, bot, priority, waiting, label } = scope.filters;
  const filters = useMemo<TaskRowFilters>(
    () => ({ project, bot, priority, ...(waiting && { waiting }), ...(label && { label }) }),
    [project, bot, priority, waiting, label],
  );

  /**
   * Set URL params in one history replace, and save the board unless only the
   * search changed. Built on the URL as it is when the write runs, not as this
   * render saw it: another writer may have moved it since (the task popup's
   * ?taskModal, TASK-1616 F9), and a render-time copy would drop or revive
   * that. The saved board is already in the live URL: the hydrate effect
   * writes it before any input can.
   */
  const { set: setPref } = prefs;
  const update = useCallback(
    (changes: Partial<Record<BoardParamKey, string>>) => {
      const next = withBoardParams(new URLSearchParams(window.location.search), changes);
      setParams(next, { replace: true });
      const save = boardPrefsToSave(next, changes);
      if (save) {
        writeLocalBoardPrefs(user, save);
        setPref(BOARD_PREFS_KEY, save);
      }
    },
    [setParams, setPref, user],
  );

  return {
    view,
    query,
    filters,
    updated,
    lane,
    clearLane: useCallback(() => update({ lane: "" }), [update]),
    setView: useCallback((v: BoardView) => update({ view: v, lane: "" }), [update]),
    setUpdated: useCallback((w: BoardUpdatedFilter) => update({ updated: w }), [update]),
    setQuery: useCallback((q: string) => update({ q }), [update]),
    setFilter: useCallback((key: FilterKey, value: string) => update({ [key]: value }), [update]),
    clearFilters: useCallback(() => update({ project: "all", bot: "all", priority: "all", waiting: "all", label: "" }), [update]),
  };
}

/**
 * Compact control chrome: 32px everywhere, so the section bar stays one thin
 * row on a phone. Touch still gets 44px via an invisible hit area that
 * overlaps the bar's padding (touch-hit), not by growing the boxes.
 */
const CONTROL = "touch-hit h-8 shrink-0 rounded-lg border text-caption transition-colors";

const TOOL = `${CONTROL} inline-flex items-center justify-center gap-1.5 px-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40`;

/** A header button that does something (Refresh, Reset, Columns): raised. */
export const headerAction = `${TOOL} btn-raised disabled:cursor-not-allowed`;

/** A header filter or switch: flat. */
export const toolButton = (on: boolean) =>
  `${TOOL} ${
    on
      ? "border-white/15 bg-white/10 text-white/90"
      : "border-white/[0.08] bg-white/[0.03] text-white/65 hover:text-white/90"
  }`;

/** Search: a box that keeps one width in the page header row (TASK-3777). */
export function SearchControl({ query, setQuery, label = "Search tasks" }: { query: string; setQuery: (q: string) => void; label?: string }) {
  // The field owns its text and pushes each edit to the URL. Bound straight
  // to the URL it drops keystrokes: the URL settles a render later, so a fast
  // second key lands on the stale value.
  const [draft, setDraft] = useState(query);
  const edit = (q: string) => {
    setDraft(q);
    setQuery(q);
  };
  return (
    <label className={`${CONTROL} flex w-40 items-center gap-1.5 border-white/[0.08] bg-white/[0.03] px-2.5 text-white/55 focus-within:border-white/25`}>
      <Search className="h-3.5 w-3.5 shrink-0" aria-hidden />
      <span className="sr-only">{label}</span>
      <input
        type="search"
        value={draft}
        onChange={(e) => edit(e.target.value)}
        placeholder={label}
        // The box has its own clear control; hide WebKit's native one.
        className="w-full min-w-0 bg-transparent [&::-webkit-search-cancel-button]:appearance-none text-caption text-white/85 placeholder:text-white/40 focus:outline-none"
      />
      {draft !== "" ? (
        <button type="button" aria-label="Clear search" onClick={() => edit("")}
          className="shrink-0 text-white/50 hover:text-white/85">
          <X className="h-3.5 w-3.5" aria-hidden />
        </button>
      ) : null}
    </label>
  );
}

const UPDATED_OPTIONS: { value: BoardUpdatedFilter; label: string }[] = [
  { value: "default", label: "Default" },
  ...UPDATED_WINDOWS.map((w) => ({ value: w.id, label: w.label })),
];

const UPDATED_HINT = "By default, Done shows tasks finished in the last 24 hours. Backlog, Archived and Status view use 7 days. Choose a time window to override these defaults.";

/**
 * The time filter's (i): a button, so the note opens by click, tap or keyboard
 * (a hover-only title would be unreachable on touch). TASK-1413.
 */
function UpdatedInfo() {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <button
        ref={trigger}
        type="button"
        aria-label="About the time filter"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="touch-hit inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-white/50 transition-colors hover:text-white/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
      >
        <Info className="h-3.5 w-3.5" aria-hidden />
      </button>
      <AnchoredPopover open={open} onClose={close} anchorRef={trigger} align="right" offset={6} className="floating-glass-surface w-64 rounded-xl border p-3 text-white/90 shadow-xl">
        <p role="note" className="text-caption leading-relaxed text-white/75">{UPDATED_HINT}</p>
      </AnchoredPopover>
    </>
  );
}

interface FiltersProps {
  filters: TaskRowFilters;
  setFilter: (key: FilterKey, value: string) => void;
  clearFilters: () => void;
  updated: BoardUpdatedFilter;
  setUpdated: (w: BoardUpdatedFilter) => void;
}

/** Clears project, agent, priority, waiting and label (not the time window); shown while one is set. */
function ResetFilters({ filters, clearFilters }: Pick<FiltersProps, "filters" | "clearFilters">) {
  if (activeTaskRowFilterCount(filters) === 0) return null;
  return (
    <button type="button" onClick={clearFilters} className={headerAction} title="Clear project, agent, priority, waiting and label filters">
      <RotateCcw className="h-3.5 w-3.5" aria-hidden />
      Reset
    </button>
  );
}

/**
 * Project, priority, waiting and time (last updated) pickers. The agent filter
 * is the fleet strip above the board (BoardFleet), so it is not repeated here.
 */
function Filters({ filters, setFilter, clearFilters, updated, setUpdated }: FiltersProps) {
  const { data } = useTasksGrid();
  const projectOptions = useMemo(() => projectFilterOptions(data?.tasks ?? []), [data]);
  return (
    <div role="group" aria-label="Board filters" className="flex shrink-0 items-center gap-1.5">
      <label className="w-32 shrink-0">
        <span className="sr-only">Project</span>
        <Select
          size="sm"
          value={filters.project}
          onChange={(v) => setFilter("project", v)}
          options={projectOptions}
          triggerClassName="h-8 px-2.5 text-caption"
        />
      </label>
      <label className="w-28 shrink-0">
        <span className="sr-only">Priority</span>
        <Select
          size="sm"
          value={filters.priority}
          onChange={(v) => setFilter("priority", v)}
          options={PRIORITY_FILTER_OPTIONS}
          triggerClassName="h-8 px-2.5 text-caption"
        />
      </label>
      <label className="w-36 shrink-0">
        <span className="sr-only">Waiting on</span>
        <Select
          size="sm"
          value={filters.waiting ?? "all"}
          onChange={(v) => setFilter("waiting", v)}
          options={WAITING_FILTER_OPTIONS}
          triggerClassName="h-8 px-2.5 text-caption"
        />
      </label>
      <LabelFilterSelect rows={data?.tasks ?? []} />
      <label className="w-32 shrink-0">
        <span className="sr-only">Updated within</span>
        <Select
          size="sm"
          value={updated}
          onChange={setUpdated}
          options={UPDATED_OPTIONS}
          triggerClassName="h-8 px-2.5 text-caption"
        />
      </label>
      <UpdatedInfo />
      <ResetFilters filters={filters} clearFilters={clearFilters} />
    </div>
  );
}

const VIEW_OPTIONS: { value: BoardView; label: string; icon: typeof SquareKanban }[] = [
  { value: "kanban", label: "Kanban", icon: SquareKanban },
  { value: "status", label: "Status", icon: Columns4 },
];

/** Kanban (To do / Doing / Done) or one column per status. */
function ViewSwitch({ view, setView }: { view: BoardView; setView: (v: BoardView) => void }) {
  return (
    <div role="group" aria-label="Board view" className="flex shrink-0 items-center gap-0.5 rounded-lg border border-white/[0.08] bg-white/[0.03] p-0.5">
      {VIEW_OPTIONS.map(({ value, label, icon: Icon }) => {
        const on = view === value;
        return (
          <button
            key={value}
            type="button"
            aria-pressed={on}
            onClick={() => setView(value)}
            className={`touch-hit inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-caption transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 ${
              on ? "bg-white/10 text-white/90" : "text-white/55 hover:text-white/85"
            }`}
          >
            <Icon className="h-3.5 w-3.5" aria-hidden />
            {label}
          </button>
        );
      })}
    </div>
  );
}

/** Turn the current view's columns on and off. At least one column always stays on. */
function ColumnsMenu({ view }: { view: BoardView }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const hidden = useBoardColumns((s) => s.hidden[view]);
  const setVisible = useBoardColumns((s) => s.setVisible);
  const reset = useBoardColumns((s) => s.reset);
  const lanes = BOARD_LANES[view];
  const hiddenSet = new Set(hidden);
  const close = useCallback(() => setOpen(false), []);

  return (
    <>
      <button
        ref={trigger}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={headerAction}
      >
        <Columns3 className="h-3.5 w-3.5" aria-hidden />
        Columns
      </button>
      <AnchoredPopover
        open={open}
        onClose={close}
        anchorRef={trigger}
        align="right"
        offset={6}
        className="floating-glass-surface w-64 rounded-xl border p-2 text-white/90 shadow-xl"
      >
        <div role="dialog" aria-label="Board columns">
          <p className="px-2 pb-1 text-caption font-semibold uppercase tracking-[0.12em] text-white/50">Columns</p>
          {lanes.map((l) => {
            const { icon: Icon, color } = laneLook(l);
            const on = !hidden.includes(l.id);
            const last = on && !canHideLane(lanes, hiddenSet, l.id);
            return (
              <button
                key={l.id}
                type="button"
                role="checkbox"
                aria-checked={on}
                disabled={last}
                title={last ? "At least one column stays on" : undefined}
                onClick={() => setVisible(view, l.id, !on)}
                className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2 text-left text-body text-white/80 transition-colors hover:bg-white/[0.05] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-200/70 disabled:opacity-50"
              >
                <span
                  aria-hidden
                  className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${on ? "border-cyan-200/60 bg-cyan-300/20" : "border-white/25"}`}
                >
                  {on && <Check className="h-3 w-3 text-cyan-100" />}
                </span>
                <Icon className={`h-4 w-4 shrink-0 ${color}`} aria-hidden />
                <span className="min-w-0 flex-1">{l.label}</span>
                {l.whenNotEmpty && <span className="text-caption text-white/40">when not empty</span>}
              </button>
            );
          })}
          <div className="mt-1 flex justify-end gap-1 border-t border-white/10 pt-2">
            <button
              type="button"
              onClick={() => reset(view)}
              className="min-h-11 rounded-lg px-3 text-body transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-200/70 btn-raised btn-edged"
            >
              Reset
            </button>
            <button
              type="button"
              onClick={close}
              className="min-h-11 rounded-lg btn-raised btn-edged px-4 text-body font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-200/70"
            >
              Done
            </button>
          </div>
        </div>
      </AnchoredPopover>
    </>
  );
}

export default function BoardViewControls() {
  const { view, setView, query, setQuery, filters, setFilter, clearFilters, updated, setUpdated, lane, clearLane } = useBoardParams();
  return (
    <>
      <FilterCount count={boardFilterCount({ filters, updated })} />
      <ViewSwitch view={view} setView={setView} />
      {lane && <button type="button" onClick={clearLane} className={toolButton(true)}
        aria-label="Show all board lanes" title="Show all board lanes">
        {BOARD_LANES[view].find((entry) => entry.id === lane)?.label}<X className="h-3.5 w-3.5" aria-hidden />
      </button>}
      <SearchControl query={query} setQuery={setQuery} />
      <Filters
        filters={filters}
        setFilter={setFilter}
        clearFilters={clearFilters}
        updated={updated}
        setUpdated={setUpdated}
      />
      <ColumnsMenu view={view} />
    </>
  );
}
