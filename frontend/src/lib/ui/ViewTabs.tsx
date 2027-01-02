"use client";

import { Fragment, type KeyboardEvent, type ReactNode, useCallback, useLayoutEffect, useRef, useState } from "react";

/**
 * Layer 3: the views of one page (TASK-2173). One row at the top of the page
 * content, on the shared dark tab track. It never folds into a dropdown: when
 * the row is too narrow it scrolls sideways, fades the clipped edge and keeps
 * the active view in sight.
 *
 * These are real ARIA tabs over one tab panel (`ViewTabPanel`). Arrow keys,
 * Home and End move focus; Enter or Space opens the focused view, so moving
 * focus does not push history entries or load every view on the way.
 */
export interface ViewTabItem<K extends string> {
  key: K;
  label: string;
  /** Shown after the label; null or undefined shows nothing. */
  count?: number | null;
  /** Small leading icon (decorative). */
  icon?: ReactNode;
  /** This view's own panel id, when each view has a separate panel (board lanes). */
  controls?: string;
}

/**
 * The one tab component (TASK-2168): every `role="tablist"` in the app is this
 * one, so tabs share one look, one size and one keyboard model.
 * `viewTabsRule.test.ts` rejects tab lists written anywhere else; a segmented
 * input inside a form is a radio group, not tabs.
 */

const FADE_PX = 20;

export const viewTabId = (idBase: string, key: string) => `${idBase}-tab-${key}`;
export const viewPanelId = (idBase: string) => `${idBase}-panel`;

/** Edge mask for a sideways scroller: fade only an edge that hides content. */
export function edgeFadeMask(left: boolean, right: boolean): string | undefined {
  if (!left && !right) return undefined;
  const start = left ? `transparent 0, #000 ${FADE_PX}px` : "#000 0";
  const end = right ? `#000 calc(100% - ${FADE_PX}px), transparent 100%` : "#000 100%";
  return `linear-gradient(to right, ${start}, ${end})`;
}

/** scrollLeft that brings [start, end) fully into a box of `width`, else the current one. Too wide to fit: its start. */
export function scrollToReveal(scrollLeft: number, width: number, start: number, end: number): number {
  if (start - FADE_PX < scrollLeft) return Math.max(0, start - FADE_PX);
  if (end + FADE_PX > scrollLeft + width) return Math.min(start - FADE_PX, end + FADE_PX - width);
  return scrollLeft;
}

/** Bring `el` into view in the page header row (SecondaryNavRows) around it, sideways only, never moving the page. */
export function revealInHeaderRow(el: HTMLElement | null | undefined) {
  const row = el?.closest<HTMLElement>("[data-page-header-row]");
  if (!row || !el) return;
  const rect = el.getBoundingClientRect();
  const start = rect.left - row.getBoundingClientRect().left + row.scrollLeft;
  row.scrollLeft = scrollToReveal(row.scrollLeft, row.clientWidth, start, start + rect.width);
}

export function ViewTabs<K extends string>({ label, idBase, items, value, onChange, panel = true, wrapTab }: {
  /** Accessible name of the view set, e.g. "Approvals views". */
  label: string;
  /** Unique prefix for tab and panel ids. */
  idBase: string;
  items: readonly ViewTabItem<K>[];
  value: K;
  onChange: (next: K) => void;
  /** False when the page renders no `ViewTabPanel` (views in the page header row). */
  panel?: boolean;
  /** Wraps a tab without restyling it, e.g. to make it a drop target. */
  wrapTab?: (key: K, tab: ReactNode) => ReactNode;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const refs = useRef<Partial<Record<string, HTMLButtonElement | null>>>({});
  const [edges, setEdges] = useState({ left: false, right: false });

  const measure = useCallback(() => {
    const box = scroller.current;
    if (!box) return;
    const left = box.scrollLeft > 1;
    const right = box.scrollLeft + box.clientWidth < box.scrollWidth - 1;
    setEdges((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
  }, []);

  // The user scrolled the row on purpose; geometry changes then leave it be
  // until the row's own width changes or another view is picked. A scroll is
  // the user's when it lands anywhere other than where reveal() last put it.
  const userScrolled = useRef(false);
  const placedAt = useRef(0);
  const valueRef = useRef(value);

  // Reveal a tab sideways only, never scrolling the page vertically.
  const reveal = useCallback((tab: HTMLElement | null | undefined) => {
    const box = scroller.current;
    if (!box || !tab) return;
    const boxLeft = box.getBoundingClientRect().left;
    const rect = tab.getBoundingClientRect();
    const start = rect.left - boxLeft + box.scrollLeft;
    const next = scrollToReveal(box.scrollLeft, box.clientWidth, start, start + rect.width);
    if (next !== box.scrollLeft) box.scrollLeft = next;
    placedAt.current = box.scrollLeft;
    measure();
  }, [measure]);

  const onScroll = useCallback(() => {
    const box = scroller.current;
    if (box && Math.abs(box.scrollLeft - placedAt.current) > 1) userScrolled.current = true;
    measure();
  }, [measure]);

  // Keep the active view in sight when the row resizes or its tabs grow
  // (late counts), not only when the view changes.
  useLayoutEffect(() => {
    const box = scroller.current;
    if (!box) return;
    let width = box.clientWidth;
    const onGeometry = () => {
      if (box.clientWidth !== width) {
        width = box.clientWidth;
        userScrolled.current = false;
      }
      if (userScrolled.current) measure();
      else reveal(refs.current[valueRef.current]);
    };
    onGeometry();
    const observer = new ResizeObserver(onGeometry);
    observer.observe(box);
    if (box.firstElementChild) observer.observe(box.firstElementChild);
    return () => observer.disconnect();
  }, [measure, reveal]);

  useLayoutEffect(() => {
    valueRef.current = value;
    userScrolled.current = false;
    const tab = refs.current[value];
    reveal(tab);
    // In the page header row the views keep their natural width and the whole
    // row scrolls (SecondaryNavRows), so bring the picked view into that box.
    revealInHeaderRow(tab);
  }, [value, reveal]);

  const focusAt = (index: number) => {
    const item = items[(index + items.length) % items.length];
    refs.current[item.key]?.focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key === "ArrowRight") focusAt(index + 1);
    else if (event.key === "ArrowLeft") focusAt(index - 1);
    else if (event.key === "Home") focusAt(0);
    else if (event.key === "End") focusAt(items.length - 1);
    else return;
    event.preventDefault();
  };

  const mask = edgeFadeMask(edges.left, edges.right);
  return (
    <div
      ref={scroller}
      onScroll={onScroll}
      data-view-tabs={idBase}
      className="min-w-0 max-w-full overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      style={mask ? { maskImage: mask, WebkitMaskImage: mask } : undefined}
    >
      <div role="tablist" aria-label={label} aria-orientation="horizontal" className="inline-flex gap-1 p-1">
        {items.map((item, index) => {
          const selected = item.key === value;
          const tab = (
            <button
              key={item.key}
              ref={(node) => { refs.current[item.key] = node; }}
              type="button"
              role="tab"
              id={viewTabId(idBase, item.key)}
              aria-selected={selected}
              aria-controls={item.controls ?? (panel ? viewPanelId(idBase) : undefined)}
              tabIndex={selected ? 0 : -1}
              onClick={() => onChange(item.key)}
              onFocus={(event) => reveal(event.currentTarget)}
              onKeyDown={(event) => onKeyDown(event, index)}
              className={`touch-hit inline-flex min-h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-caption font-medium transition-colors focus-visible:outline-2 focus-visible:outline-cyan-300 ${
                selected ? "bg-white/[0.12] text-white shadow-sm" : "text-white/60 hover:bg-white/[0.05] hover:text-white/90"
              }`}
            >
              {item.icon}
              {item.label}
              {item.count != null && (
                <span className={`rounded-md px-1.5 text-label tabular-nums ${selected ? "bg-cyan-400/20 text-cyan-100" : "bg-white/[0.06] text-white/55"}`}>
                  {item.count}
                </span>
              )}
            </button>
          );
          return wrapTab ? <Fragment key={item.key}>{wrapTab(item.key, tab)}</Fragment> : tab;
        })}
      </div>
    </div>
  );
}

/** The panel the active view renders into. */
export function ViewTabPanel({ idBase, value, className = "min-w-0", children }: { idBase: string; value: string; className?: string; children: ReactNode }) {
  return (
    <div role="tabpanel" id={viewPanelId(idBase)} aria-labelledby={viewTabId(idBase, value)} className={className}>
      {children}
    </div>
  );
}
