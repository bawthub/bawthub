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

import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useDroppable } from "@dnd-kit/core";
import { ChevronsRightLeft } from "lucide-react";
import type { BoardLane } from "@/lib/taskBoard";
import { laneLook } from "./boardModel";
import { BOARD_FRAME_ATTR, CARD_SCROLL_ATTR, COLUMN_DROP_PREFIX, type LaneDropData } from "./boardDrop";
import { useBoardColumns } from "./useBoardColumns";

export const BOARD_PAGE_SIZE = 20;

/** TASK-2922: lanes that start minimized while empty, until the user picks (kanban ids, then status ids). */
const MINIMIZED_WHEN_EMPTY: ReadonlySet<string> = new Set(["todo", "waiting", "WAITING"]);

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

/**
 * The column mirrors its drawer's fill as its own attribute, so its children
 * style off `group-data-[drawer-filled]/column` instead of a `:has()` group:
 * a `.group:has(…) *` rule anywhere in the app made every keystroke restyle
 * the whole page (TASK-3277, noGroupHas.test.ts).
 */
type DrawerState = "filled" | "open" | null;
const DrawerFillContext = createContext<((state: DrawerState) => void) | null>(null);

/**
 * A drawer reports whether it fills its column or is just open (no-op outside
 * a column). Open alone still matters side by side: the column is otherwise
 * only as tall as its content, so the drawer's max-h-[50%] has no height to
 * resolve against and a long list (Archived) grows past the column unscrollable
 * (TASK-3559).
 */
export function useReportDrawerFill(filled: boolean, open = filled) {
  const report = useContext(DrawerFillContext);
  const state: DrawerState = filled ? "filled" : open ? "open" : null;
  useLayoutEffect(() => {
    if (!report || !state) return;
    report(state);
    return () => report(null);
  }, [report, state]);
}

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

/**
 * Scrolls the strip sideways just far enough to show the whole column, or its
 * left edge when the strip is narrower. Not scrollIntoView: that may also move
 * the page or the pane around the board.
 */
function revealColumn(column: HTMLElement) {
  const strip = column.parentElement;
  if (!strip) return;
  const view = strip.getBoundingClientRect();
  const box = column.getBoundingClientRect();
  const before = box.left - view.left;
  const after = box.right - view.right;
  const left = before < 0 ? before : Math.min(before, Math.max(0, after));
  if (Math.abs(left) < 1) return;
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  strip.scrollBy({ left, behavior: reduceMotion ? "instant" : "smooth" });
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
  groupedItems,
  caption,
  note,
  rail,
  lit = false,
}: {
  lane: BoardLane;
  /** Shows the column as the drop target although the pointer is over one of its cards. */
  lit?: boolean;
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
  /** A custom body for a lane with its own grouping and pagination. */
  groupedItems?: ReactNode;
  caption?: string;
  /** Two or three words at the header's end: whose lane it is. */
  note?: string;
  /** Extra stats on the minimized rail, under the count (Waiting's per-kind counts). */
  rail?: ReactNode;
}) {
  const { icon: Icon, color } = laneLook(lane);
  const { shown, more } = usePagedCards(items, BOARD_PAGE_SIZE);
  const last = shown.at(-1);
  const data: LaneDropData = { lane, ...(lane.focus === "focused" && last !== undefined && { lastId: itemId(last) }) };
  const { setNodeRef, isOver } = useDroppable({ id: `${COLUMN_DROP_PREFIX}${lane.id}`, data });
  // TASK-2718: Needs you is the one lane that needs the operator.
  const attention = lane.id === "needs-you";
  // Side by side, a column is only as tall as its cards (a shut drawer sits
  // right under them), and an empty one without drawers is slim rather than a
  // wide empty box. An open drawer takes the column back to full height.
  const fit = " task-cards:h-auto task-cards:max-h-full task-cards:self-start task-cards:data-[drawer-filled]:h-full! task-cards:data-[drawer-filled]:self-stretch! task-cards:data-[drawer-open]:h-full! task-cards:data-[drawer-open]:self-stretch!";
  // TASK-2922: side by side, any column minimizes to a narrow rail (icon,
  // count, vertical name, `rail` stats) by its header button and gives its
  // width to the others; clicking the rail opens it again. The choice is kept
  // per browser. Until the user picks, an empty To do or Waiting starts
  // minimized and opens when a card arrives. A rail stays a drop target.
  // Phones keep the one-column pager.
  const [drawerState, setDrawerFilled] = useState<DrawerState>(null);
  const choice = useBoardColumns((s) => s.minimized[lane.id]);
  const setMinimized = useBoardColumns((s) => s.setMinimized);
  const collapsed = choice ?? (items.length === 0 && MINIMIZED_WHEN_EMPTY.has(lane.id));
  // The 264px minimum applies only when open: with both classes present the
  // arbitrary min-w wins the cascade and the strip never narrows.
  const slim = collapsed ? " task-cards:flex-[0_0_3rem] task-cards:min-w-0 task-cards:self-stretch!" : " task-cards:min-w-[264px]";
  // Opening a rail can push the column past the strip's edge, so bring it into
  // view once it has its open width. Only when a person opened it: a column
  // that opens as a card arrives must not move the board.
  const opened = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (collapsed || !opened.current) return;
    revealColumn(opened.current);
    opened.current = null;
  }, [collapsed]);

  return (
    <section
      ref={setNodeRef}
      id={`board-col-${lane.id}`}
      data-lane={lane.id}
      data-collapsed={collapsed || undefined}
      data-drawer-filled={drawerState === "filled" || undefined}
      data-drawer-open={drawerState === "open" || undefined}
      aria-label={`${lane.label}, ${items.length} tasks`}
      className={`group/column relative isolate flex h-full w-full shrink-0 snap-start flex-col task-cards:w-auto task-cards:flex-1 task-cards:basis-0${fit}${slim}`}
    >
      {collapsed && (
        <button
          type="button"
          onClick={(event) => {
            opened.current = event.currentTarget.closest("section");
            setMinimized(lane.id, false);
          }}
          title={`Open ${lane.label}`}
          aria-label={`Open ${lane.label}, ${items.length} tasks`}
          className="hidden min-h-0 flex-1 flex-col items-center gap-2 rounded-2xl px-1 py-3 transition-colors hover:bg-white/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 task-cards:flex"
        >
          <Icon className={`h-4 w-4 shrink-0 ${attention ? "text-amber-300" : color}`} aria-hidden />
          <span
            className={`min-w-6 rounded-md px-1.5 py-0.5 text-center text-label font-semibold tabular-nums ${
              attention && items.length > 0 ? "bg-amber-300/20 text-amber-100" : "bg-white/[0.08] text-white/80"
            }`}
          >
            {items.length}
          </span>
          {rail}
          <span className={`text-label font-semibold [writing-mode:vertical-rl] ${attention ? "text-amber-100/90" : "text-white/70"}`}>{lane.label}</span>
        </button>
      )}
      <div
        {...{ [BOARD_FRAME_ATTR]: "" }}
        aria-hidden
        className={`pointer-events-none absolute inset-0 -z-10 rounded-2xl border motion-safe:transition-colors ${
          isOver || lit ? "border-cyan-300/60 bg-cyan-300/[0.08]" : attention ? "border-amber-300/20 bg-amber-300/[0.035]" : "border-transparent bg-white/[0.02]"
        }`}
      />
      {/* Vertical only: overflow-y alone makes x scrollable too, and a column
          that took a sideways trackpad swipe moved its cards instead of the
          board. Containment is on y alone so sideways swipes reach the board. */}
      <div
        {...{ [CARD_SCROLL_ATTR]: "" }}
        // Literal BOARD_CHROME_*_VAR names: Tailwind only generates classes it reads verbatim.
        className={"flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden overscroll-y-contain px-2 py-2 max-[767px]:pt-[calc(var(--board-chrome-inset,0px)+0.5rem)] task-cards:contents task-cards:group-data-[collapsed]/column:hidden! group-data-[drawer-filled]/column:grow-0 group-data-[drawer-filled]/column:basis-auto group-data-[drawer-filled]/column:min-h-[calc(var(--board-chrome-inset,0px)+7rem)] group-data-[drawer-filled]/column:max-h-[calc(var(--board-chrome-inset,0px)+11rem)]"}
      >
        {/* One action instance: scrolls below the phone chrome; on desktop
            display:contents keeps the header outside the card scroller.
            The pager already names the lane, but must not hide its actions. */}
        <header className={`${headerAction || caption || note ? "flex" : "hidden"} min-h-11 shrink-0 flex-wrap items-center gap-x-2 gap-y-0 px-1 pb-2 task-cards:flex task-cards:px-3 task-cards:pb-0`}>
          <span className="hidden items-center gap-2 task-cards:contents">
            <Icon className={`h-4 w-4 ${attention ? "text-amber-300" : color}`} aria-hidden />
            <h2 className={`text-label font-semibold ${attention ? "text-amber-100" : "text-white/90"}`}>{lane.label}</h2>
            <span className="text-caption tabular-nums text-white/50">
              {items.length}
            </span>
            {note && <span className="ml-auto text-caption text-white/65">{note}</span>}
            {/* In the desktop-only span: the phone pager shows one column at a time. */}
            <button
              type="button"
              onClick={() => setMinimized(lane.id, true)}
              title={`Minimize ${lane.label}`}
              aria-label={`Minimize ${lane.label}`}
              className={`-mr-1.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-white/45 transition-colors hover:bg-white/[0.06] hover:text-white/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 ${note ? "" : "ml-auto"}`}
            >
              <ChevronsRightLeft className="h-4 w-4" aria-hidden />
            </button>
          </span>
          {note && <p className="basis-full text-caption text-white/65 task-cards:hidden">{note}</p>}
          {caption && <p className="basis-full text-caption text-white/65">{caption}</p>}
          {headerAction}
        </header>
        <div
          {...{ [CARD_SCROLL_ATTR]: "" }}
          className={"flex shrink-0 flex-col gap-2 max-[767px]:min-h-[calc(100%+var(--board-chrome-travel,0px))] task-cards:min-h-0 task-cards:flex-1 task-cards:overflow-y-auto task-cards:overflow-x-hidden task-cards:overscroll-y-contain task-cards:px-2 task-cards:py-2 task-cards:group-data-[drawer-filled]/column:grow-0 task-cards:group-data-[drawer-filled]/column:basis-auto task-cards:group-data-[drawer-filled]/column:min-h-28 task-cards:group-data-[drawer-filled]/column:max-h-44"}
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
      <DrawerFillContext.Provider value={setDrawerFilled}>
        {collapsed ? <div className="contents task-cards:hidden">{footer}</div> : footer}
      </DrawerFillContext.Provider>
    </section>
  );
}
