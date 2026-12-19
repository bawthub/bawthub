"use client";

// TASK-1380: a drawer under a column (lib/taskBoard BOARD_DRAWERS), collapsed by
// default: the Backlog under To do holds the not-started tasks nobody has
// focused, so To do reads as the focus order; Archived under Done holds the
// finished tasks someone archived, a peek to unarchive from. The whole
// drawer, open or shut, is a drop target taking its lane's narrowing (a drop
// on the Backlog leaves the focus order, one on Archived archives). Its cards
// drag up into the column to join it.

import { useId, useState, useSyncExternalStore, type ReactNode } from "react";
import { useDroppable } from "@dnd-kit/core";
import { ChevronDown, X } from "lucide-react";
import type { BoardLane } from "@/lib/taskBoard";
import { ViewportOverlay } from "@/lib/ui/ViewportOverlay";
import type { LaneDropData } from "./boardDrop";
import { DRAWER_FILL_ATTR, FOOTER_BUTTON_CLASS, usePagedCards, useReportDrawerFill } from "./BoardColumn";

const PAGER_QUERY = "(max-width: 767px)";
const subscribePager = (changed: () => void) => {
  const media = window.matchMedia(PAGER_QUERY);
  media.addEventListener("change", changed);
  return () => media.removeEventListener("change", changed);
};
const getPager = () => window.matchMedia(PAGER_QUERY).matches;
const serverPager = () => false;

export function BoardDrawer<T>({
  lane,
  hint,
  items,
  older = 0,
  onShowOlder,
  renderItem,
  emptyLabel,
  fill = false,
  controls,
}: {
  lane: BoardLane;
  /** The header's note, shut and open. */
  hint: { shut: string; open: string };
  items: readonly T[];
  /** Tasks left out of `items` as updated before the board's time filter. */
  older?: number;
  onShowOlder?: () => void;
  /** Sheet rows must not drag onto the columns hidden beneath the modal. */
  renderItem: (item: T, inSheet: boolean) => ReactNode;
  emptyLabel: string;
  /**
   * TASK-1401: open, the drawer takes the column's free height and the
   * column's cards shrink to a drop zone (BoardColumn DRAWER_FILL_ATTR),
   * instead of a half-height window. On phones it becomes a full-screen
   * sheet. For the Backlog, where focus is picked.
   */
  fill?: boolean;
  /** Shown under the header while open (the Backlog's sort). */
  controls?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const { shown, more } = usePagedCards(items);
  const data: LaneDropData = { lane, drawer: true };
  const { setNodeRef, isOver } = useDroppable({ id: `drawer:${lane.id}`, data });

  const pager = useSyncExternalStore(subscribePager, getPager, serverPager);
  const sheet = open && fill && pager;
  const filling = open && fill && !sheet;
  useReportDrawerFill(!!filling, open && !sheet);
  const contents = (
    <>
      {open && controls}
      <div id={listId} hidden={!open} className={`min-h-0 flex-col ${fill ? "gap-1.5" : "gap-2"} overflow-y-auto overflow-x-hidden overscroll-y-contain px-2 pb-2 [&:not([hidden])]:flex`}>
        {open && shown.map((item) => renderItem(item, sheet))}
        {open && items.length === 0 && <p className="px-1 py-4 text-center text-caption text-white/30">{emptyLabel}</p>}
        {open && more}
      </div>
      {/* Keep the time-filter escape visible even while the drawer is shut. */}
      {older > 0 && onShowOlder && (
        <button
          type="button"
          onClick={() => { setOpen(true); onShowOlder(); }}
          className={`${FOOTER_BUTTON_CLASS} mx-2 mb-2`}
        >
          {older.toLocaleString()} older
          <span className="text-white/30"> · Show all</span>
        </button>
      )}
    </>
  );
  return (
    <div
      ref={setNodeRef}
      {...(filling && { [DRAWER_FILL_ATTR]: "" })}
      className={`m-2 mt-0 flex min-h-0 flex-col rounded-xl border transition-colors ${
        isOver ? "border-white/25 bg-white/[0.06]" : "border-white/[0.08] bg-white/[0.02]"
      } ${filling ? "min-h-[45%] flex-1" : open && !sheet ? "max-h-[50%] shrink-0" : "shrink-0"}`}
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((o) => !o)}
        className="flex min-h-11 shrink-0 items-center gap-2 rounded-xl px-3 text-left text-label text-white/75 transition-colors hover:text-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
      >
        <ChevronDown className={`h-4 w-4 text-white/50 transition-transform motion-reduce:transition-none ${open ? "" : "-rotate-90"}`} aria-hidden />
        <span className="font-semibold">{lane.label}</span>
        <span className="rounded-md bg-white/[0.06] px-1.5 py-px text-caption tabular-nums text-white/55">{items.length}</span>
        <span className="ml-auto text-caption text-white/40">{open ? hint.open : hint.shut}</span>
      </button>
      {sheet ? (
        <ViewportOverlay onClose={() => setOpen(false)} className="fixed inset-0 z-[900] flex bg-slate-950">
          <section role="dialog" aria-modal="true" aria-label={lane.label} className="flex h-dvh w-full min-w-0 flex-col pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)]">
            <header className="flex shrink-0 items-center gap-2 px-3 py-2">
              <h2 className="min-w-0 flex-1 text-heading font-semibold text-white/90">{lane.label} · {items.length}</h2>
              <button type="button" aria-label={`Close ${lane.label}`} onClick={() => setOpen(false)} className="flex h-11 w-11 items-center justify-center rounded-lg text-white/70 hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40">
                <X className="h-5 w-5" aria-hidden />
              </button>
            </header>
            {contents}
          </section>
        </ViewportOverlay>
      ) : contents}
    </div>
  );
}
