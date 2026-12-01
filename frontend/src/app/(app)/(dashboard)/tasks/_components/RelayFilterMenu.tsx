"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, SlidersHorizontal } from "lucide-react";
import type { TimelineFilter, TimeRange } from "../TasksViewContext";
import {
  STATUS_OPTIONS,
  TIME_OPTIONS,
  activeRelayFilterCount,
  relayFilterSummary,
  type RelayFilterOption,
} from "./relayFilters";

const PANEL_WIDTH = 288; // 18rem
const VIEWPORT_GUTTER = 8;

/**
 * Mobile relay filters: one labeled trigger that states what is active, and a
 * menu with spelled-out choices. The sub-nav scrolls horizontally (overflow
 * clips), so the panel portals to <body> and anchors to the trigger.
 */
export default function RelayFilterMenu({
  status,
  onStatusChange,
  range,
  onRangeChange,
}: {
  status: TimelineFilter;
  onStatusChange: (value: TimelineFilter) => void;
  range: TimeRange;
  onRangeChange: (value: TimeRange) => void;
}) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ top: number; left: number; width: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const activeCount = activeRelayFilterCount(status, range);
  const summary = relayFilterSummary(status, range);

  const place = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.min(PANEL_WIDTH, window.innerWidth - VIEWPORT_GUTTER * 2);
    const left = Math.min(
      Math.max(VIEWPORT_GUTTER, rect.right - width),
      window.innerWidth - width - VIEWPORT_GUTTER,
    );
    setPosition({ top: rect.bottom + 6, left, width });
  }, []);

  useLayoutEffect(() => {
    if (open) place();
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (panelRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      triggerRef.current?.focus();
    };
    // The trigger lives in a horizontally scrollable nav; a scroll moves it out
    // from under the panel, so re-anchor instead of floating detached.
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, place]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={activeCount ? `Filters: ${summary}` : "Filter activity"}
        className={`touch-hit inline-flex min-h-7 items-center gap-1.5 rounded-lg border px-2 text-caption font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-200/70 ${
          activeCount
            ? "border-cyan-200/25 bg-cyan-300/[0.08] text-white/90"
            : "border-white/6 text-white/70 hover:text-white/90"
        }`}
      >
        <SlidersHorizontal className="h-3 w-3" aria-hidden="true" />
        <span className="tabular-nums">{summary}</span>
      </button>

      {open && position && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={panelRef}
              id={panelId}
              role="dialog"
              aria-label="Filter relay activity"
              className="floating-glass-surface fixed z-[220] rounded-xl border p-2 text-white/90 shadow-xl"
              style={{ top: position.top, left: position.left, width: position.width }}
            >
              <FilterGroup title="Status" options={STATUS_OPTIONS} value={status} onChange={onStatusChange} />
              <FilterGroup title="Time" options={TIME_OPTIONS} value={range} onChange={onRangeChange} />
              <div className="mt-1 flex items-center justify-end gap-1 border-t border-white/10 pt-2">
                {activeCount > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      onStatusChange("all");
                      onRangeChange("all");
                    }}
                    className="min-h-11 rounded-lg px-3 text-body text-white/70 transition-colors hover:bg-white/[0.06] hover:text-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-200/70"
                  >
                    Reset
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className="min-h-11 rounded-lg bg-white/[0.08] px-4 text-body font-medium text-white/90 transition-colors hover:bg-white/[0.12] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-200/70"
                >
                  Done
                </button>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

function FilterGroup<T extends string>({
  title,
  options,
  value,
  onChange,
}: {
  title: string;
  options: RelayFilterOption<T>[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <fieldset role="radiogroup" aria-label={title} className="mb-1.5">
      <legend className="px-2 pb-1 text-caption font-semibold uppercase tracking-[0.12em] text-white/50">{title}</legend>
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(option.value)}
            className={`flex min-h-11 w-full items-center gap-2 rounded-lg px-2 text-left text-body transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-200/70 ${
              selected ? "bg-white/[0.08] text-white" : "text-white/75 hover:bg-white/[0.04] hover:text-white/90"
            }`}
          >
            <span className="min-w-0 flex-1">
              {option.label}
              {option.hint && <span className="ml-2 text-caption text-white/45">{option.hint}</span>}
            </span>
            {selected && <Check className="h-4 w-4 shrink-0 text-cyan-200" aria-hidden="true" />}
          </button>
        );
      })}
    </fieldset>
  );
}
