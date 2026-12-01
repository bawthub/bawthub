"use client";

// One board lane (a kanban lane or one status): header (icon, label, count)
// and the card stack, revealed a page at a time. The column scrolls on its own
// inside the board. Below the task-cards breakpoint it is one full-width pager
// page. The column is a drop target: a card dropped here takes the lane's
// drop status, focus and archive (boardModel dropIntent). Drawers (To do's
// Backlog, Done's Archived) sit under the cards as the column's footer.
//
// On phones the column also runs up under the board's chrome, which scrolls
// away over it (the board page drives this). The card stack is padded down by
// BOARD_CHROME_INSET_VAR so it rests below the chrome, and the frame is its
// own layer (BOARD_FRAME_ATTR) the board moves up with the chrome. Every
// column can scroll at least BOARD_CHROME_TRAVEL_VAR, so a short one still
// takes the chrome all the way off rather than stopping part-way.

import { useState, type ReactNode } from "react";
import { useDroppable } from "@dnd-kit/core";
import type { BoardLane } from "@/lib/taskBoard";
import { laneLook } from "./boardModel";
import { BOARD_FRAME_ATTR, CARD_SCROLL_ATTR, type LaneDropData } from "./boardDrop";

export const BOARD_PAGE_SIZE = 20;

/** Pager mode: how far the column reaches up under the board's chrome. */
export const BOARD_CHROME_INSET_VAR = "--board-chrome-inset";
/** Pager mode: how far the chrome travels before the tabs pin. */
export const BOARD_CHROME_TRAVEL_VAR = "--board-chrome-travel";

/**
 * TASK-1401: set on an open drawer that fills the column (BoardDrawer
 * `fill`). The column's card stack then stops growing and keeps a fixed-height
 * drop zone, so the drawer gets the free height but a drag can still land in
 * the column. Literal in the classes below: Tailwind reads them verbatim.
 */
export const DRAWER_FILL_ATTR = "data-drawer-fill";

export const FOOTER_BUTTON_CLASS =
  "min-h-11 shrink-0 rounded-lg text-label text-white/50 transition-colors hover:bg-white/[0.04] hover:text-white/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40";

/** A page of cards at a time, with "Show more" while any are left. */
export function usePagedCards<T>(items: readonly T[], pageSize = BOARD_PAGE_SIZE) {
  const [visible, setVisible] = useState(pageSize);
  const shown = items.slice(0, visible);
  const remaining = items.length - shown.length;
  const more = remaining > 0 && (
    <button type="button" onClick={() => setVisible((n) => n + pageSize)} className={FOOTER_BUTTON_CLASS}>
      Show {Math.min(pageSize, remaining)} more
      <span className="text-white/30"> · {remaining} left</span>
    </button>
  );
  return { shown, more };
}

export function BoardColumn<T>({
  lane,
  items,
  itemId,
  older = 0,
  onShowOlder,
  onHideOlder,
  renderItem,
  emptyLabel,
  footer,
  headerAction,
  inbox = false,
  wide = false,
  groupedItems,
  caption,
}: {
  lane: BoardLane;
  items: readonly T[];
  /** The task id of a card: a focused lane's column anchors a drop below its cards to the last one shown. */
  itemId: (item: T) => string;
  /** Tasks left out of `items` as updated before the board's time filter. */
  older?: number;
  onShowOlder?: () => void;
  onHideOlder?: () => void;
  renderItem: (item: T) => ReactNode;
  emptyLabel: string;
  /** Pinned under the card stack, outside its scroll (the drawers). */
  footer?: ReactNode;
  /** At the header's end, after the count (TASK-1679: Done's Archive all). */
  headerAction?: ReactNode;
  /** Action Inbox sections flow with the page instead of using the status pager. */
  inbox?: boolean;
  wide?: boolean;
  /** A custom body for a lane with its own grouping and pagination. */
  groupedItems?: ReactNode;
  caption?: string;
}) {
  const { icon: Icon, color } = laneLook(lane);
  const { shown, more } = usePagedCards(items, inbox && lane.id === "review" ? 3 : BOARD_PAGE_SIZE);
  const last = shown.at(-1);
  const data: LaneDropData = { lane, ...(lane.focus === "focused" && last !== undefined && { lastId: itemId(last) }) };
  const { setNodeRef, isOver } = useDroppable({ id: `col:${lane.id}`, data });
  const attention = inbox && lane.id === "review";
  const span = !wide ? "" : lane.id === "blocked" ? "@[42rem]:col-span-full" : lane.id === "waiting" || attention ? "@[64rem]:col-span-3" : "@[64rem]:col-span-2";
  const count = groupedItems ? items.length : shown.length;

  return (
    <section
      ref={setNodeRef}
      id={`board-col-${lane.id}`}
      data-lane={lane.id}
      aria-label={`${lane.label}, ${inbox ? count : items.length} tasks`}
      className={inbox
        ? `relative isolate flex min-w-0 flex-col self-start overflow-hidden rounded-2xl ${span}`
        : "group/column relative isolate flex h-full w-full shrink-0 snap-start flex-col task-cards:w-auto task-cards:min-w-[264px] task-cards:flex-1 task-cards:basis-0"}
    >
      <div
        {...{ [BOARD_FRAME_ATTR]: "" }}
        aria-hidden
        className={`pointer-events-none absolute inset-0 -z-10 rounded-2xl border motion-safe:transition-colors ${
          isOver ? "border-cyan-300/60 bg-cyan-300/[0.08]" : attention ? "border-amber-300/20 bg-amber-300/[0.035]" : "border-white/[0.08] bg-white/[0.025]"
        }`}
      />
      {/* Vertical only: overflow-y alone makes x scrollable too, and a column
          that took a sideways trackpad swipe moved its cards instead of the
          board. Containment is on y alone so sideways swipes reach the board. */}
      <div
        {...{ [CARD_SCROLL_ATTR]: "" }}
        // Literal BOARD_CHROME_*_VAR names: Tailwind only generates classes it reads verbatim.
        className={inbox ? "contents" : "flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden overscroll-y-contain px-2 py-2 max-[899px]:pt-[calc(var(--board-chrome-inset,0px)+0.5rem)] task-cards:contents group-has-[[data-drawer-fill]]/column:grow-0 group-has-[[data-drawer-fill]]/column:basis-auto group-has-[[data-drawer-fill]]/column:min-h-[calc(var(--board-chrome-inset,0px)+7rem)] group-has-[[data-drawer-fill]]/column:max-h-[calc(var(--board-chrome-inset,0px)+11rem)]"}
      >
        {/* One action instance: scrolls below the phone chrome; on desktop
            display:contents keeps the header outside the card scroller.
            The pager already names the lane, but must not hide its actions. */}
        <header className={inbox
          ? "flex min-h-11 flex-wrap items-center gap-x-2 px-3 pt-2"
          : `${headerAction ? "flex" : "hidden"} min-h-11 shrink-0 flex-wrap items-center gap-x-2 gap-y-0 px-1 pb-2 task-cards:flex task-cards:px-3 task-cards:pb-0`}>
          <span className={inbox ? "contents" : "hidden items-center gap-2 task-cards:contents"}>
            <Icon className={`h-4 w-4 ${attention ? "text-amber-300" : color}`} aria-hidden />
            <h2 className={`text-label font-semibold ${attention ? "text-amber-100" : "text-white/90"}`}>{lane.label}</h2>
            <span className="rounded-md bg-white/[0.08] px-1.5 py-px text-caption tabular-nums text-white/75">
              {inbox ? count : items.length}
            </span>
          </span>
          {caption && <p className="basis-full text-caption text-white/65">{caption}</p>}
          {headerAction}
        </header>
        <div
          {...{ [CARD_SCROLL_ATTR]: "" }}
          className={inbox ? "flex flex-col gap-2 p-2.5" : "flex shrink-0 flex-col gap-2 max-[899px]:min-h-[calc(100%+var(--board-chrome-travel,0px))] task-cards:min-h-0 task-cards:flex-1 task-cards:overflow-y-auto task-cards:overflow-x-hidden task-cards:overscroll-y-contain task-cards:px-2 task-cards:py-2 task-cards:group-has-[[data-drawer-fill]]/column:grow-0 task-cards:group-has-[[data-drawer-fill]]/column:basis-auto task-cards:group-has-[[data-drawer-fill]]/column:min-h-28 task-cards:group-has-[[data-drawer-fill]]/column:max-h-44"}
        >
          {groupedItems ?? <>
            {shown.map(renderItem)}
            {items.length === 0 && <p className="px-1 py-5 text-center text-caption text-white/60">{emptyLabel}</p>}
            {more}
          </>}
          {/* Shown alongside "Show more": the time filter hides these whatever
              the page, so the way to them never waits on paging to the end. */}
          {(onHideOlder || (older > 0 && onShowOlder)) && (
            <button type="button" onClick={onHideOlder ?? onShowOlder} className={FOOTER_BUTTON_CLASS}>
              {onHideOlder ? "Hide older tasks" : <>{older.toLocaleString()} older <span>· Show all</span></>}
            </button>
          )}
        </div>
      </div>
      {footer}
    </section>
  );
}
