"use client";

// All Tasks options in the Tasks section bar, after the Tasks tabs
// (TASK-1382): the task count, the Open / Closed / All switch, search, the
// project / updated / agent / priority filters, and the grid's Reset and
// Columns tools. They fold as the bar narrows, in ALL_TASKS_FOLD order; once
// every step is spent the bar scrolls sideways (SecondaryNav). The grid tools
// only show where the grid does (the task-grid breakpoint); narrower screens
// get the task list, which has no columns.

import { useCallback, useMemo, useRef, useState } from "react";
import { Columns3, RotateCcw, SlidersHorizontal, X } from "lucide-react";
import AnchoredPopover from "@/app/AnchoredPopover";
import { useSectionBarFold } from "@/app/SecondaryNav";
import { BotSelect } from "@/app/chat/BotSelect";
import { useBotColors } from "@/app/chat/useBotColors";
import { PRIORITY_FILTER_OPTIONS } from "@/app/tasks/taskPriority";
import { useBots } from "@/lib/useBots";
import { Select } from "@/lib/ui";
import { SearchControl, toolButton } from "../board/BoardViewControls";
import { useTaskTextMatches, useTasksGrid } from "../_components/useTasksGrid";
import {
  STATUS_FILTERS,
  TIME_FILTERS,
  advancedFilterCount,
  filterAllTasks,
  filtersActive,
  projectOptionsFor,
  statusAndTimeRows,
  statusCounts,
  useAllTasksView,
  GRID_COLUMNS_KEY,
} from "./allTasksView";

/** Fold steps, in the order the bar spends them; the Tasks tabs fold after the last. */
export const ALL_TASKS_FOLD = { filters: 1, tools: 2, search: 3, counts: 4 } as const;
export const ALL_TASKS_FOLD_STEPS = ALL_TASKS_FOLD.counts;

const TIME_OPTIONS = TIME_FILTERS.map(({ value, label }) => ({ value, label }));
/** Above the Filters panel (z-[220]), so a picker's list opens over it. */
const PANEL_Z = 230;
const PICKER = "h-8 px-2.5 text-caption";

function StatusSwitch({ counts, showCounts }: { counts: Record<string, number>; showCounts: boolean }) {
  const status = useAllTasksView((s) => s.filters.status);
  const setFilter = useAllTasksView((s) => s.setFilter);
  return (
    <div role="group" aria-label="Task status" className="flex shrink-0 items-center gap-0.5 rounded-lg border border-white/[0.08] bg-white/[0.03] p-0.5">
      {STATUS_FILTERS.map(({ value, label }) => {
        const on = status === value;
        return (
          <button
            key={value}
            type="button"
            aria-pressed={on}
            onClick={() => setFilter("status", value)}
            className={`touch-hit inline-flex h-7 items-center gap-1 rounded-md px-2 text-caption transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 ${
              on ? "bg-white/10 text-white/90" : "text-white/55 hover:text-white/85"
            }`}
          >
            {label}
            {showCounts ? <span className="tabular-nums opacity-55">{counts[value]}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

function FilterPickers({ inPanel, projectOptions }: { inPanel: boolean; projectOptions: { value: string; label: string }[] }) {
  const filters = useAllTasksView((s) => s.filters);
  const setFilter = useAllTasksView((s) => s.setFilter);
  const { bots } = useBots();
  const colorMap = useBotColors();
  const z = inPanel ? PANEL_Z : undefined;
  const field = inPanel ? "flex flex-col gap-1" : "shrink-0";
  const caption = inPanel ? "text-caption font-medium text-white/55" : "sr-only";
  return (
    <>
      <label className={`${field} ${inPanel ? "" : "w-36"}`}>
        <span className={caption}>Project</span>
        <Select size="sm" value={filters.project} onChange={(v) => setFilter("project", v)} options={projectOptions} menuZIndex={z} triggerClassName={PICKER} />
      </label>
      <label className={`${field} ${inPanel ? "" : "w-36"}`}>
        <span className={caption}>Last updated</span>
        <Select size="sm" value={filters.time} onChange={(v) => setFilter("time", v)} options={TIME_OPTIONS} menuZIndex={z} triggerClassName={PICKER} />
      </label>
      <div className={`${field} ${inPanel ? "" : "flex items-center gap-0.5"}`}>
        {inPanel ? <span className={caption}>Agent</span> : null}
        <div className="flex items-center gap-1">
          <BotSelect
            bots={bots}
            value={filters.bot === "all" ? null : filters.bot}
            onChange={(v) => setFilter("bot", v)}
            colorMap={colorMap}
            placeholder="All agents"
            ariaLabel="Filter by assigned agent"
            zClassName={inPanel ? "z-[230]" : undefined}
            className={`h-8 ${inPanel ? "w-full justify-between" : ""}`}
          />
          {filters.bot !== "all" ? (
            <button type="button" onClick={() => setFilter("bot", "all")} aria-label="Clear agent filter" className={`${toolButton(false)} w-8 px-0`}>
              <X className="h-3.5 w-3.5" aria-hidden />
            </button>
          ) : null}
        </div>
      </div>
      <label className={`${field} ${inPanel ? "" : "w-28"}`}>
        <span className={caption}>Priority</span>
        <Select size="sm" value={filters.priority} onChange={(v) => setFilter("priority", v)} options={PRIORITY_FILTER_OPTIONS} menuZIndex={z} triggerClassName={PICKER} />
      </label>
    </>
  );
}

function ClearFilters() {
  const active = useAllTasksView((s) => filtersActive(s.filters));
  const clearFilters = useAllTasksView((s) => s.clearFilters);
  if (!active) return null;
  return (
    <button type="button" onClick={clearFilters} className={toolButton(false)} title="Back to open tasks with no filters or search">
      <X className="h-3.5 w-3.5" aria-hidden />
      Clear
    </button>
  );
}

function FiltersMenu({ projectOptions }: { projectOptions: { value: string; label: string }[] }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const changed = useAllTasksView((s) => advancedFilterCount(s.filters));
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
      <AnchoredPopover open={open} onClose={close} anchorRef={trigger} align="right" offset={6} className="floating-glass-surface z-[220] w-72 rounded-xl border p-3 text-white/90 shadow-xl">
        <div role="dialog" aria-label="Task filters" className="flex flex-col gap-3">
          <FilterPickers inPanel projectOptions={projectOptions} />
          <div className="flex justify-end gap-1 border-t border-white/10 pt-2">
            <ClearFilters />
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

/** Reset the grid's column layout, and turn columns on and off. Grid widths only. */
function GridTools({ iconOnly }: { iconOnly: boolean }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const gridApi = useAllTasksView((s) => s.gridApi);
  const columns = useAllTasksView((s) => s.columns);
  const refreshColumns = useAllTasksView((s) => s.refreshColumns);
  if (!gridApi) return null;
  const icon = iconOnly ? "w-8 px-0" : "";
  return (
    <div className="hidden shrink-0 items-center gap-1.5 task-grid:flex">
      <button
        type="button"
        onClick={() => {
          gridApi.resetColumnState();
          try { localStorage.removeItem(GRID_COLUMNS_KEY); } catch { /* ignore */ }
          refreshColumns();
        }}
        aria-label={iconOnly ? "Reset columns" : undefined}
        title="Reset column order, widths and sort"
        className={`${toolButton(false)} ${icon}`}
      >
        <RotateCcw className="h-3.5 w-3.5" aria-hidden />
        {iconOnly ? null : "Reset"}
      </button>
      <button
        ref={trigger}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        aria-label={iconOnly ? "Columns" : undefined}
        title={iconOnly ? "Columns" : undefined}
        className={`${toolButton(open)} ${icon}`}
      >
        <Columns3 className="h-3.5 w-3.5" aria-hidden />
        {iconOnly ? null : "Columns"}
      </button>
      <AnchoredPopover open={open} onClose={close} anchorRef={trigger} align="right" offset={6} className="floating-glass-surface z-[220] w-56 rounded-xl border p-1.5">
        <div role="dialog" aria-label="Task columns" className="max-h-[60vh] overflow-y-auto">
          {columns.map((column) => {
            const id = column.getColId();
            const name = column.getColDef().headerName ?? id;
            return (
              <label key={id} className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-caption text-white/70 hover:bg-white/5">
                <input
                  type="checkbox"
                  checked={column.isVisible()}
                  // The grid's onColumnVisible saves the layout and refreshes the list.
                  onChange={(event) => gridApi.setColumnsVisible([id], event.target.checked)}
                  className="accent-blue-500"
                />
                <span className="truncate">{name}</span>
              </label>
            );
          })}
        </div>
      </AnchoredPopover>
    </div>
  );
}

export default function AllTasksControls() {
  const fold = useSectionBarFold();
  const filters = useAllTasksView((s) => s.filters);
  const anchor = useAllTasksView((s) => s.anchor);
  const setFilter = useAllTasksView((s) => s.setFilter);
  const clearCount = useAllTasksView((s) => s.clearCount);
  const { data, isLoading } = useTasksGrid();
  const rows = useMemo(() => data?.tasks ?? [], [data]);
  const counts = useMemo(() => statusCounts(rows), [rows]);
  const projectOptions = useMemo(() => projectOptionsFor(statusAndTimeRows(rows, filters, anchor)), [rows, filters, anchor]);
  const textSearch = useTaskTextMatches(filters.query);
  const textMatches = textSearch.matches;
  const shown = useMemo(
    () => filterAllTasks(rows, filters, anchor, textMatches).length,
    [rows, filters, anchor, textMatches],
  );
  const searchFolded = fold >= ALL_TASKS_FOLD.search;
  const filtersFolded = fold >= ALL_TASKS_FOLD.filters;
  const showCounts = fold < ALL_TASKS_FOLD.counts;

  return (
    <>
      {showCounts ? (
        <span className="shrink-0 px-1 text-caption tabular-nums text-white/45" aria-live="polite">
          {isLoading ? "Loading…" : `${shown} of ${rows.length}`}
          {textSearch.state === "pending" ? " · searching text…" : null}
        </span>
      ) : null}
      {/* TASK-1346: deep description/response hits come from the server; say when they're missing. */}
      {textSearch.state === "error" ? (
        <button
          type="button"
          onClick={textSearch.retry}
          title="Full-text search failed; results may be missing matches or out of date. Retry."
          className="shrink-0 rounded-md px-1.5 py-0.5 text-caption text-amber-300/90 hover:bg-white/10"
        >
          Text search failed · Retry
        </button>
      ) : null}
      <StatusSwitch counts={counts} showCounts={showCounts} />
      {/* SearchControl owns its draft text; a Clear remounts it so the box empties too. */}
      <SearchControl key={clearCount} query={filters.query} setQuery={(q) => setFilter("query", q)} folded={searchFolded} />
      {/* With no box to stretch, a spacer keeps the rest at the bar's end. */}
      {searchFolded ? <span aria-hidden className="w-0 grow" /> : null}
      {filtersFolded ? (
        <FiltersMenu projectOptions={projectOptions} />
      ) : (
        <div role="group" aria-label="Task filters" className="flex shrink-0 items-center gap-1.5">
          <FilterPickers inPanel={false} projectOptions={projectOptions} />
        </div>
      )}
      {filtersFolded ? null : <ClearFilters />}
      <GridTools iconOnly={fold >= ALL_TASKS_FOLD.tools} />
    </>
  );
}
