"use client";

// All Tasks options in the Tasks section bar, after the Tasks tabs
// (TASK-1382): the task count, the Open / Closed / All switch, search, the
// project / updated / agent / priority filters, and the grid's Reset and
// Columns tools. The grid tools only show where the grid does (the task-grid breakpoint); narrower screens
// get the task list, which has no columns.

import { useCallback, useMemo, useRef, useState } from "react";
import { Columns3, RotateCcw, X } from "lucide-react";
import AnchoredPopover from "@/lib/ui/AnchoredPopover";
import { FilterCount } from "@/app/SecondaryNavRows";
import { BotSelect } from "@/lib/bots/BotSelect";
import { useBotColors } from "@/lib/bots/useBotColors";
import { LabelFilterSelect, useLabelFilter } from "@/app/tasks/TaskLabels";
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
} from "./allTasksView";
import { writeDevicePreference } from "@/lib/devicePreference";
import { DEVICE_PREF_KEYS } from "@/lib/prefKeys";

const TIME_OPTIONS = TIME_FILTERS.map(({ value, label }) => ({ value, label }));
const PICKER = "h-8 px-2.5 text-caption";

function StatusSwitch({ counts }: { counts: Record<string, number> }) {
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
            <span className="tabular-nums opacity-55">{counts[value]}</span>
          </button>
        );
      })}
    </div>
  );
}

function FilterPickers({ projectOptions }: { projectOptions: { value: string; label: string }[] }) {
  const filters = useAllTasksView((s) => s.filters);
  const setFilter = useAllTasksView((s) => s.setFilter);
  const { bots } = useBots();
  const colorMap = useBotColors();
  return (
    <>
      <label className="shrink-0 w-36">
        <span className="sr-only">Project</span>
        <Select size="sm" value={filters.project} onChange={(v) => setFilter("project", v)} options={projectOptions} triggerClassName={PICKER} />
      </label>
      <label className="shrink-0 w-36">
        <span className="sr-only">Last updated</span>
        <Select size="sm" value={filters.time} onChange={(v) => setFilter("time", v)} options={TIME_OPTIONS} triggerClassName={PICKER} />
      </label>
      <div className="flex shrink-0 items-center gap-1">
          <BotSelect
            bots={bots}
            value={filters.bot === "all" ? null : filters.bot}
            onChange={(v) => setFilter("bot", v)}
            colorMap={colorMap}
            placeholder="All agents"
            ariaLabel="Filter by assigned agent"
            className="h-8"
          />
          {filters.bot !== "all" ? (
            <button type="button" onClick={() => setFilter("bot", "all")} aria-label="Clear agent filter" className={`${toolButton(false)} w-8 px-0`}>
              <X className="h-3.5 w-3.5" aria-hidden />
            </button>
          ) : null}
      </div>
      <label className="shrink-0 w-28">
        <span className="sr-only">Priority</span>
        <Select size="sm" value={filters.priority} onChange={(v) => setFilter("priority", v)} options={PRIORITY_FILTER_OPTIONS} triggerClassName={PICKER} />
      </label>
    </>
  );
}

function ClearFilters() {
  const { label, setLabel } = useLabelFilter();
  const active = useAllTasksView((s) => filtersActive({ ...s.filters, label }));
  const clearFilters = useAllTasksView((s) => s.clearFilters);
  if (!active) return null;
  return (
    <button type="button" onClick={() => { clearFilters(); setLabel(""); }} className={toolButton(false)} title="Back to open tasks with no filters or search">
      <X className="h-3.5 w-3.5" aria-hidden />
      Clear
    </button>
  );
}

/** Reset the grid's column layout, and turn columns on and off. Grid widths only. */
function GridTools() {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const gridApi = useAllTasksView((s) => s.gridApi);
  const columns = useAllTasksView((s) => s.columns);
  const refreshColumns = useAllTasksView((s) => s.refreshColumns);
  if (!gridApi) return null;
  return (
    <div className="hidden shrink-0 items-center gap-1.5 task-grid:flex">
      <button
        type="button"
        onClick={() => {
          gridApi.resetColumnState();
          writeDevicePreference(DEVICE_PREF_KEYS.taskGridColumns, null);
          refreshColumns();
        }}
        title="Reset column order, widths and sort"
        className={toolButton(false)}
      >
        <RotateCcw className="h-3.5 w-3.5" aria-hidden />
        Reset
      </button>
      <button
        ref={trigger}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={toolButton(open)}
      >
        <Columns3 className="h-3.5 w-3.5" aria-hidden />
        Columns
      </button>
      <AnchoredPopover open={open} onClose={close} anchorRef={trigger} align="right" offset={6} className="floating-glass-surface w-56 rounded-xl border p-1.5">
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
  const stored = useAllTasksView((s) => s.filters);
  const { label } = useLabelFilter();
  const filters = useMemo(() => ({ ...stored, label }), [stored, label]);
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

  return (
    <>
      <FilterCount count={advancedFilterCount(filters)} />
      <span className="shrink-0 px-1 text-caption tabular-nums text-white/45" aria-live="polite">
          {isLoading ? "Loading…" : `${shown} of ${rows.length}`}
          {textSearch.state === "pending" ? " · searching text…" : null}
      </span>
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
      <StatusSwitch counts={counts} />
      {/* SearchControl owns its draft text; a Clear remounts it so the box empties too. */}
      <SearchControl key={clearCount} query={filters.query} setQuery={(q) => setFilter("query", q)} />
      <div role="group" aria-label="Task filters" className="flex shrink-0 items-center gap-1.5">
        <FilterPickers projectOptions={projectOptions} />
        <LabelFilterSelect rows={rows} />
      </div>
      <ClearFilters />
      <GridTools />
    </>
  );
}
