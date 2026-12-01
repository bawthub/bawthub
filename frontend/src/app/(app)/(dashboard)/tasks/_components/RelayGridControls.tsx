"use client";

import { ArrowDownUp, ChevronDown, LayoutGrid, LayoutPanelLeft } from "lucide-react";
import {
  RELAY_GRID_LIMITS,
  RELAY_SORT_OPTIONS,
  relayGridCapacity,
  type RelayGridDims,
  type RelaySort,
} from "./relayGrid";
import { SegmentedControl } from "@/lib/ui/SegmentedControl";

export type RelayPageMode = "split" | "grid";

/**
 * Relay layout controls: Split / Grid, the grid's Columns × Rows (TASK-1539,
 * capacity shown as the product), and the card sort, which applies in both
 * modes. `compact` drops the spelled-out words when the section bar folds;
 * every control keeps its accessible name.
 *
 * Native <select>s so touch gets the OS picker and desktop stays
 * keyboard-navigable; appearance-none + chevron overlay for theme.
 */
export default function RelayGridControls({
  mode,
  onModeChange,
  gridDims,
  onGridDimsChange,
  sort,
  onSortChange,
  compact = false,
}: {
  mode: RelayPageMode;
  onModeChange: (mode: RelayPageMode) => void;
  gridDims: RelayGridDims;
  onGridDimsChange: (dims: RelayGridDims) => void;
  sort: RelaySort;
  onSortChange: (sort: RelaySort) => void;
  compact?: boolean;
}) {
  const gridActive = mode === "grid";
  const capacity = relayGridCapacity(gridDims);

  return (
    <div className="flex items-center gap-2 flex-wrap">
      {/* Mode toggle — always visible */}
      <SegmentedControl
        label="Relay layout mode"
        size="sm"
        value={mode}
        onChange={onModeChange}
        items={[
          { key: "split", label: "Split", title: "Split — bot cards + action list", icon: <LayoutPanelLeft className="h-3.5 w-3.5" aria-hidden /> },
          { key: "grid", label: "Grid", title: "Grid — fullscreen relay card wall", icon: <LayoutGrid className="h-3.5 w-3.5" aria-hidden /> },
        ]}
      />

      {/* Columns × Rows — grid mode, sm and up. A phone always shows two
       *  stacked cards, so the desktop shape is kept but not offered there. */}
      {gridActive && (
        <div
          role="group"
          aria-label={`Grid size: ${gridDims.cols} columns by ${gridDims.rows} rows, ${capacity} bots`}
          title={`${gridDims.cols} columns × ${gridDims.rows} rows shows up to ${capacity} bots`}
          className="hidden items-center gap-1 rounded-lg border border-white/6 bg-white/[0.02] px-1.5 sm:inline-flex"
        >
          <CompactSelect
            label="Columns"
            word={compact ? null : "Columns"}
            value={gridDims.cols}
            options={range(RELAY_GRID_LIMITS.cols.min, RELAY_GRID_LIMITS.cols.max)}
            onChange={(cols) => onGridDimsChange({ ...gridDims, cols })}
          />
          <span aria-hidden="true" className="text-caption text-white/35">×</span>
          <CompactSelect
            label="Rows"
            word={compact ? null : "Rows"}
            value={gridDims.rows}
            options={range(RELAY_GRID_LIMITS.rows.min, RELAY_GRID_LIMITS.rows.max)}
            onChange={(rows) => onGridDimsChange({ ...gridDims, rows })}
          />
          <span aria-hidden="true" className="pl-0.5 text-caption tabular-nums text-white/45">= {capacity}</span>
        </div>
      )}

      <label
        className="group relative inline-flex items-center gap-1 rounded-lg border border-white/6 bg-white/[0.02] pl-2 pr-1 transition-colors hover:border-white/12"
        title={RELAY_SORT_OPTIONS.find((o) => o.value === sort)?.hint}
      >
        <ArrowDownUp aria-hidden="true" className="h-2.5 w-2.5 text-white/40" />
        {!compact && <span className="text-caption font-semibold uppercase tracking-wider text-white/30">Sort</span>}
        <select
          value={sort}
          onChange={(e) => onSortChange(e.target.value as RelaySort)}
          aria-label="Sort bots"
          className={SELECT_CLASS}
        >
          {RELAY_SORT_OPTIONS.map((o) => (
            <option key={o.value} value={o.value} className="bg-slate-900 text-white">{o.label}</option>
          ))}
        </select>
        <ChevronDown aria-hidden="true" className={CHEVRON_CLASS} />
      </label>
    </div>
  );
}

const SELECT_CLASS =
  "min-h-6 appearance-none bg-transparent py-0.5 pl-1 pr-4 text-caption font-semibold tabular-nums text-white/85 outline-none transition-colors hover:text-white focus-visible:text-white focus-visible:underline [@media(pointer:coarse)]:min-h-11";
const CHEVRON_CLASS =
  "pointer-events-none absolute right-1 h-3 w-3 text-white/45 transition-colors group-hover:text-white/75";

const range = (min: number, max: number) => Array.from({ length: max - min + 1 }, (_, i) => min + i);

function CompactSelect({
  label,
  word,
  value,
  options,
  onChange,
}: {
  label: string;
  /** Visible word; null when the bar is folded (the select keeps `label`). */
  word: string | null;
  value: number;
  options: number[];
  onChange: (value: number) => void;
}) {
  return (
    <label className="group relative inline-flex items-center gap-1" title={label}>
      {word && <span className="text-caption font-semibold uppercase tracking-wider text-white/30">{word}</span>}
      <select value={value} onChange={(e) => onChange(parseInt(e.target.value, 10))} aria-label={label} className={SELECT_CLASS}>
        {options.map((n) => (
          <option key={n} value={n} className="bg-slate-900 text-white">{n}</option>
        ))}
      </select>
      <ChevronDown aria-hidden="true" className={CHEVRON_CLASS} />
    </label>
  );
}
