"use client";

// Board options in the Tasks section bar, after the Tasks tabs (TASK-1514):
// the Kanban / Status view switch, search, project and priority filters, and
// the Columns menu (the agent filter is the board's fleet strip). They fold
// as the bar narrows, in BOARD_FOLD order. View, search,
// filters and the time filter live in the URL (?view= ?q= ?project= ?bot=
// ?priority= ?updated=), so the toolbar, the fleet strip and the board
// read one source and a filtered board is linkable. All but the search are
// also saved per user, and a bare /tasks/board opens the saved board
// (boardPrefs.ts, TASK-1380). Hidden columns are a per-browser preference per
// view (useBoardColumns).

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Check, Columns3, SquareKanban, Columns4, Info, RotateCcw, Search, SlidersHorizontal, X } from "lucide-react";
import AnchoredPopover from "@/app/AnchoredPopover";
import { useSectionBarFold } from "@/app/SecondaryNav";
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
import { useAppStore } from "@/app/useAppStore";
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
  const { project, bot, priority, waiting } = scope.filters;
  const filters = useMemo<TaskRowFilters>(() => ({ project, bot, priority, ...(waiting && { waiting }) }), [project, bot, priority, waiting]);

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
    clearFilters: useCallback(() => update({ project: "all", bot: "all", priority: "all", waiting: "all" }), [update]),
  };
}

/**
 * Compact control chrome: 32px everywhere, so the section bar stays one thin
 * row on a phone. Touch still gets 44px via an invisible hit area that
 * overlaps the bar's padding (touch-hit), not by growing the boxes.
 */
export const CONTROL = "touch-hit h-8 shrink-0 rounded-lg border text-caption transition-colors";

export const toolButton = (on: boolean) =>
  `${CONTROL} inline-flex items-center justify-center gap-1.5 px-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 ${
    on
      ? "border-white/15 bg-white/10 text-white/90"
      : "border-white/[0.08] bg-white/[0.03] text-white/65 hover:text-white/90"
  }`;

/**
 * The section bar's fold steps for the board, in the order the bar spends
 * them as it narrows (TASK-1514). The Tasks tabs fold after the last one.
 */
export const BOARD_FOLD = { filters: 1, columns: 2, search: 3, views: 4 } as const;
export const BOARD_FOLD_STEPS = BOARD_FOLD.views;

const SEARCH_BOX = `${CONTROL} flex items-center gap-1.5 border-white/[0.08] bg-white/[0.03] px-2.5 text-white/55 focus-within:border-white/25`;

/**
 * Search: a box that stretches over the bar's spare width; folded, an icon
 * that opens the box across the whole bar, with an ✕ that clears and closes
 * it. The open box stays open while it holds a search.
 */
export function SearchControl({ query, setQuery, folded, label = "Search tasks" }: { query: string; setQuery: (q: string) => void; folded: boolean; label?: string }) {
  // The field owns its text and pushes each edit to the URL. Bound straight
  // to the URL it drops keystrokes: the URL settles a render later, so a fast
  // second key lands on the stale value.
  const [draft, setDraft] = useState(query);
  const [expanded, setExpanded] = useState(false);
  const iconRef = useRef<HTMLButtonElement>(null);
  const edit = (q: string) => {
    setDraft(q);
    setQuery(q);
  };
  const close = () => {
    edit("");
    setExpanded(false);
    // The icon stays mounted under the box; focus goes back to it.
    iconRef.current?.focus();
  };
  const input = (autoFocus: boolean) => (
    <input
      type="search"
      value={draft}
      onChange={(e) => edit(e.target.value)}
      onKeyDown={folded ? (e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          close();
        }
      } : undefined}
      // Only a tap on the icon focuses it, not a page opened with a search.
      autoFocus={autoFocus}
      placeholder={label}
      // The box has its own clear control; hide WebKit's native one.
      className="w-full min-w-0 bg-transparent [&::-webkit-search-cancel-button]:appearance-none text-caption text-white/85 placeholder:text-white/40 focus:outline-none"
    />
  );

  if (!folded) {
    // w-40 is the box's width when the bar is tight; grow takes the rest.
    return (
      <label className={`${SEARCH_BOX} w-40 grow`}>
        <Search className="h-3.5 w-3.5 shrink-0" aria-hidden />
        <span className="sr-only">{label}</span>
        {input(false)}
        {draft !== "" ? (
          <button type="button" aria-label="Clear search" onClick={() => edit("")}
            className="shrink-0 text-white/50 hover:text-white/85">
            <X className="h-3.5 w-3.5" aria-hidden />
          </button>
        ) : null}
      </label>
    );
  }

  const open = expanded || draft !== "";
  return (
    <>
      <button
        ref={iconRef}
        type="button"
        aria-label={label}
        aria-expanded={open}
        onClick={() => setExpanded(true)}
        className={`${toolButton(draft !== "")} w-8 px-0`}
      >
        <Search className="h-3.5 w-3.5" aria-hidden />
      </button>
      {open ? (
        // Spread over the whole section bar (SecondaryNav's nav is the
        // positioned ancestor), above its tabs and controls. The app dock
        // publishes its overlaid right rail's width; keep Close clear of it.
        <div className="absolute inset-y-0 left-0 z-10 flex items-center gap-1.5 bg-slate-950/95 px-1.5"
          style={{ right: "var(--app-right-panel-width, 0px)" }}>
          <label className={`${SEARCH_BOX} min-w-0 flex-1`}>
            <Search className="h-3.5 w-3.5 shrink-0" aria-hidden />
            <span className="sr-only">{label}</span>
            {input(expanded)}
          </label>
          <button type="button" aria-label="Close search" onClick={close} className={`${toolButton(false)} w-8 px-0`}>
            <X className="h-3.5 w-3.5" aria-hidden />
          </button>
        </div>
      ) : null}
    </>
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
      <AnchoredPopover open={open} onClose={close} anchorRef={trigger} align="right" offset={6} className="floating-glass-surface z-[220] w-64 rounded-xl border p-3 text-white/90 shadow-xl">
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

/** Clears project, agent, priority and waiting (not the time window); shown while one is set. */
function ResetFilters({ filters, clearFilters }: Pick<FiltersProps, "filters" | "clearFilters">) {
  if (activeTaskRowFilterCount(filters) === 0) return null;
  return (
    <button type="button" onClick={clearFilters} className={toolButton(false)} title="Clear project, agent, priority and waiting filters">
      <RotateCcw className="h-3.5 w-3.5" aria-hidden />
      Reset
    </button>
  );
}

/**
 * Project, priority and time (last updated) pickers: inline, or folded into
 * one Filters button whose count is how many differ from the defaults. The
 * agent filter is the fleet strip above the board (BoardFleet), so it is not
 * repeated here.
 */
function Filters({ folded, ...props }: FiltersProps & { folded: boolean }) {
  const { data } = useTasksGrid();
  const projectOptions = useMemo(() => projectFilterOptions(data?.tasks ?? []), [data]);
  return folded
    ? <FiltersMenu {...props} projectOptions={projectOptions} />
    : <InlineFilters {...props} projectOptions={projectOptions} />;
}

type FilterPickersProps = FiltersProps & { projectOptions: { value: string; label: string }[] };

function InlineFilters({ filters, setFilter, clearFilters, updated, setUpdated, projectOptions }: FilterPickersProps) {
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

/** Above the Filters panel (z-[220]), so a picker's list opens over it. */
const PANEL_SELECT_Z = 230;

function FiltersMenu({ filters, setFilter, clearFilters, updated, setUpdated, projectOptions }: FilterPickersProps) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const changed = boardFilterCount({ filters, updated });
  const field = "flex flex-col gap-1";
  const caption = "text-caption font-medium text-white/55";

  return (
    <>
      <button
        ref={trigger}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={changed > 0 ? `Filters, ${changed} changed` : "Filters"}
        className={toolButton(open || changed > 0)}
      >
        <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden />
        Filters
        {changed > 0 ? (
          <span aria-hidden className="min-w-4 rounded-full bg-cyan-300/20 px-1 text-center text-caption font-semibold tabular-nums text-cyan-100">
            {changed}
          </span>
        ) : null}
      </button>
      <AnchoredPopover
        open={open}
        onClose={close}
        anchorRef={trigger}
        align="right"
        offset={6}
        className="floating-glass-surface z-[220] w-72 rounded-xl border p-3 text-white/90 shadow-xl"
      >
        <div role="dialog" aria-label="Board filters" className="flex flex-col gap-3">
          <label className={field}>
            <span className={caption}>Project</span>
            <Select
              size="sm"
              value={filters.project}
              onChange={(v) => setFilter("project", v)}
              options={projectOptions}
              menuZIndex={PANEL_SELECT_Z}
              triggerClassName="h-8 px-2.5 text-caption"
            />
          </label>
          <label className={field}>
            <span className={caption}>Priority</span>
            <Select
              size="sm"
              value={filters.priority}
              onChange={(v) => setFilter("priority", v)}
              options={PRIORITY_FILTER_OPTIONS}
              menuZIndex={PANEL_SELECT_Z}
              triggerClassName="h-8 px-2.5 text-caption"
            />
          </label>
          <label className={field}>
            <span className={caption}>Waiting on</span>
            <Select
              size="sm"
              value={filters.waiting ?? "all"}
              onChange={(v) => setFilter("waiting", v)}
              options={WAITING_FILTER_OPTIONS}
              menuZIndex={PANEL_SELECT_Z}
              triggerClassName="h-8 px-2.5 text-caption"
            />
          </label>
          <label className={field}>
            <span className={caption}>Updated within</span>
            <Select
              size="sm"
              value={updated}
              onChange={setUpdated}
              options={UPDATED_OPTIONS}
              menuZIndex={PANEL_SELECT_Z}
              triggerClassName="h-8 px-2.5 text-caption"
            />
            <span role="note" className="text-caption leading-relaxed text-white/55">{UPDATED_HINT}</span>
          </label>
          <div className="flex justify-end gap-1 border-t border-white/10 pt-2">
            <ResetFilters filters={filters} clearFilters={clearFilters} />
            <button
              type="button"
              onClick={close}
              className="min-h-11 rounded-lg bg-white/[0.08] px-4 text-body font-medium text-white/90 transition-colors hover:bg-white/[0.12] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-200/70"
            >
              Done
            </button>
          </div>
        </div>
      </AnchoredPopover>
    </>
  );
}

const VIEW_OPTIONS: { value: BoardView; label: string; icon: typeof SquareKanban }[] = [
  { value: "kanban", label: "Kanban", icon: SquareKanban },
  { value: "status", label: "Status", icon: Columns4 },
];

/** Kanban (To do / Doing / Done) or one column per status. */
function ViewSwitch({ view, setView, iconOnly }: { view: BoardView; setView: (v: BoardView) => void; iconOnly: boolean }) {
  return (
    <div role="group" aria-label="Board view" className="flex shrink-0 items-center gap-0.5 rounded-lg border border-white/[0.08] bg-white/[0.03] p-0.5">
      {VIEW_OPTIONS.map(({ value, label, icon: Icon }) => {
        const on = view === value;
        return (
          <button
            key={value}
            type="button"
            aria-pressed={on}
            aria-label={iconOnly ? label : undefined}
            title={iconOnly ? label : undefined}
            onClick={() => setView(value)}
            className={`touch-hit inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-caption transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 ${
              on ? "bg-white/10 text-white/90" : "text-white/55 hover:text-white/85"
            }`}
          >
            <Icon className="h-3.5 w-3.5" aria-hidden />
            {iconOnly ? null : label}
          </button>
        );
      })}
    </div>
  );
}

/** Turn the current view's columns on and off. At least one column always stays on. */
function ColumnsMenu({ view, iconOnly }: { view: BoardView; iconOnly: boolean }) {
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
        aria-label={iconOnly ? "Columns" : undefined}
        title={iconOnly ? "Columns" : undefined}
        className={`${toolButton(open)} ${iconOnly ? "w-8 px-0" : ""}`}
      >
        <Columns3 className="h-3.5 w-3.5" aria-hidden />
        {iconOnly ? null : "Columns"}
      </button>
      <AnchoredPopover
        open={open}
        onClose={close}
        anchorRef={trigger}
        align="right"
        offset={6}
        className="floating-glass-surface z-[220] w-64 rounded-xl border p-2 text-white/90 shadow-xl"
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
              className="min-h-11 rounded-lg px-3 text-body text-white/70 transition-colors hover:bg-white/[0.06] hover:text-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-200/70"
            >
              Reset
            </button>
            <button
              type="button"
              onClick={close}
              className="min-h-11 rounded-lg bg-white/[0.08] px-4 text-body font-medium text-white/90 transition-colors hover:bg-white/[0.12] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-200/70"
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
  const fold = useSectionBarFold();
  const { view, setView, query, setQuery, filters, setFilter, clearFilters, updated, setUpdated, lane, clearLane } = useBoardParams();
  const searchFolded = fold >= BOARD_FOLD.search;
  return (
    <>
      <ViewSwitch view={view} setView={setView} iconOnly={fold >= BOARD_FOLD.views} />
      {lane && <button type="button" onClick={clearLane} className={toolButton(true)}
        aria-label="Show all board lanes" title="Show all board lanes">
        {BOARD_LANES[view].find((entry) => entry.id === lane)?.label}<X className="h-3.5 w-3.5" aria-hidden />
      </button>}
      <SearchControl query={query} setQuery={setQuery} folded={searchFolded} />
      {/* With no box to stretch, a spacer keeps the rest at the bar's end. */}
      {searchFolded ? <span aria-hidden className="w-0 grow" /> : null}
      <Filters
        folded={fold >= BOARD_FOLD.filters}
        filters={filters}
        setFilter={setFilter}
        clearFilters={clearFilters}
        updated={updated}
        setUpdated={setUpdated}
      />
      <ColumnsMenu view={view} iconOnly={fold >= BOARD_FOLD.columns} />
    </>
  );
}
