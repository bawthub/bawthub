"use client";

import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { useMouseDragScroll } from "@/lib/toolbarScroll";
import { edgeFadeMask } from "@/lib/ui/ViewTabs";

/** Clear space between the section's tabs and the page's toolbar on a shared row (gap-6). */
export const SHARED_ROW_GAP_PX = 24;
/** The row's own side padding (px-1.5 twice). */
const ROW_PADDING_PX = 12;
/** Between views and controls (gap-2). */
const TOOLBAR_GAP_PX = 8;

/**
 * Whether the tabs and the toolbar share one row: only when every tab and every
 * control fits at its normal size. Before the tabs are measured (0) they don't.
 */
export function sharesOneRow({ tabs, toolbar, available }: { tabs: number; toolbar: readonly number[]; available: number }): boolean {
  if (tabs <= 0 || toolbar.length === 0) return false;
  const toolbarWidth = toolbar.reduce((sum, width) => sum + width, 0) + TOOLBAR_GAP_PX * (toolbar.length - 1);
  return Math.ceil(tabs + toolbarWidth) + SHARED_ROW_GAP_PX + ROW_PADDING_PX <= available;
}

/**
 * How many filters narrow the page, first in its controls (TASK-3777). Shown
 * while the bar is too narrow for a whole toolbar, where a set filter can sit
 * past the edge of the scrolling row. It follows the bar's width, not the
 * layout: tied to the layout, its own width could flip one row and two.
 */
export function FilterCount({ count }: { count: number }) {
  if (count === 0) return null;
  return (
    <span role="status" className="inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-lg border border-cyan-200/25 bg-cyan-300/[0.08] px-2 text-caption font-medium tabular-nums text-cyan-100 @5xl/navbar:hidden">
      {count} {count === 1 ? "filter" : "filters"}
    </span>
  );
}

/**
 * The section's tabs and the page's toolbar (its views, then its controls).
 * They share one row when the pane has room for all of it; otherwise the tabs
 * keep their own row and the toolbar becomes one row under them that scrolls
 * sideways (TASK-3777). Controls never wrap, shrink to icons or move into a
 * menu to fit.
 *
 * Both layouts are the same elements restyled, so a resize keeps typed text,
 * focus and open menus. The widths compared don't depend on the layout shown,
 * so it can't flip back and forth.
 */
export default function SecondaryNavRows({ left, views, right, rightLabel }: {
  left: ReactNode;
  views?: ReactNode;
  right?: ReactNode;
  rightLabel?: string;
}) {
  const barRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [shared, setShared] = useState(false);
  const [edges, setEdges] = useState({ left: false, right: false });
  const dragScroll = useMouseDragScroll();
  const hasViews = Boolean(views);
  const hasControls = Boolean(right);

  const measureEdges = useCallback(() => {
    const box = scrollerRef.current;
    if (!box) return;
    const next = { left: box.scrollLeft > 1, right: box.scrollLeft + box.clientWidth < box.scrollWidth - 1 };
    setEdges((prev) => (prev.left === next.left && prev.right === next.right ? prev : next));
  }, []);

  // Measured before paint: on mount, and whenever the pane, a tab's label or a
  // control's natural width changes.
  useLayoutEffect(() => {
    const bar = barRef.current;
    const scroller = scrollerRef.current;
    const tabs = bar?.querySelector<HTMLElement>("[data-natural-tabs]");
    if (!bar || !scroller || !tabs) return;
    const parts = [...scroller.querySelectorAll<HTMLElement>("[data-toolbar-part]")];
    const measure = () => {
      setShared(sharesOneRow({
        tabs: tabs.getBoundingClientRect().width,
        toolbar: parts.map((part) => part.getBoundingClientRect().width),
        available: bar.clientWidth,
      }));
      measureEdges();
    };
    measure();
    const observer = new ResizeObserver(() => flushSync(measure));
    for (const el of [bar, tabs, scroller, ...parts]) observer.observe(el);
    return () => observer.disconnect();
  }, [hasViews, hasControls, measureEdges]);

  const header = hasViews || hasControls;
  const oneRow = shared && header;
  const mask = oneRow ? undefined : edgeFadeMask(edges.left, edges.right);
  return (
    <div ref={barRef} data-nav-rows={oneRow ? "one" : "two"} className={`@container/navbar ${oneRow ? "flex items-center gap-6 px-1.5 py-0.5" : ""}`}>
      {/* On its own row the strip fits itself to the bar, with a More menu
          (SectionTabStrip). On a shared row it gets every tab's width. */}
      <div className={`flex min-h-11 min-w-0 items-center gap-1 ${oneRow ? "flex-1" : "w-full px-1.5 py-0.5"}`} data-section-bar>{left}</div>
      {header ? (
        <div
          ref={scrollerRef}
          data-page-header-row
          onScroll={measureEdges}
          {...dragScroll}
          // Positioned, so controls' absolute sr-only labels scroll inside it;
          // outside, they'd let focus scroll the whole bar, tabs included.
          // The minimized bot strip only covers the row above, so this row
          // runs the bar's full width under it (TASK-3882).
          // On a phone held sideways this row is level with the camera cutout,
          // so it scrolls between the side safe areas. An open bot list
          // already covers the right one.
          className={oneRow ? "relative shrink-0" : "relative overflow-x-auto overflow-y-hidden overscroll-x-contain border-t border-white/[0.07] [scrollbar-color:#547089_transparent] ml-[env(safe-area-inset-left,0px)] mr-[max(0px,calc(env(safe-area-inset-right,0px)-var(--app-bot-row-clear,0px)))] [html[data-bot-strip]_&]:mr-[calc(env(safe-area-inset-right,0px)-var(--app-bot-row-clear,0px))]"}
          style={mask ? { maskImage: mask, WebkitMaskImage: mask } : undefined}
        >
          <div className={`flex min-h-11 items-center gap-2 ${oneRow ? "" : "w-max min-w-full px-1.5 py-0.5"}`}>
            {views ? <div data-toolbar-part className="flex shrink-0 items-center">{views}</div> : null}
            {right ? (
              // Beside views the controls take the right; alone under the tabs
              // they start at the left edge, not across a dead gap.
              <div data-toolbar-part role="toolbar" aria-label={rightLabel} className={`${views ? "ml-auto " : ""}flex shrink-0 items-center gap-1.5`}>
                {right}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
