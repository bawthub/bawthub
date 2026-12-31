"use client";

// TASK-1332: task board at /tasks/board. Every task (GET /api/tasks/grid via
// useTasksGrid) in kanban lanes (To do / Doing / Done) or, in the status view,
// one column per status (boardModel). The view switch, search, filters and the
// Columns menu live in the Tasks toolbar (BoardViewControls: URL state, plus
// the useBoardColumns store); the fleet strip toggles the same agent filter.
// A click opens the shared task modal; dragging a card to another column (or,
// on phones, onto a pager tab) changes its status (useTaskMutation). TASK-1380:
// To do is the focus order. Dropping a card between two To do cards places it
// there, and the Backlog drawer under To do holds unfocused not-started work;
// a drop on it leaves the order (boardDrop, boardModel dropIntent). Done
// holds the finished work nobody has archived: each card's check archives
// it into the Archived drawer under Done, whose cards unarchive the same way.
// A move never dispatches a bot.
//
// Layout: the board fills the viewport below the Tasks toolbar and each column
// scrolls on its own, so the page itself never scrolls. With room for it (the
// task-cards variant, globals.css: the pane's width beside a chat, else the
// window's) all columns show side by side under the fleet strip. With less, a
// pager row of status tabs sits above one full-width column at a time; swiping
// the column strip and tapping a tab stay in step. On phones the chrome above
// the tabs also scrolls away with the active column (useBoardChrome).

import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  DndContext,
  DragOverlay,
  MouseSensor,
  TouchSensor,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragMoveEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { createPortal } from "react-dom";
import { useBotColors } from "@/lib/bots/useBotColors";
import { MOUSE_DRAG_START_PX } from "@/lib/mouseDragStart";
import { useTaskModalStore } from "@/lib/useTaskModalStore";
import { isAgentBot, useBots } from "@/lib/useBots";
import { useTasksGrid, type AllTasksRow } from "../_components/useTasksGrid";
import RetryButton from "../_components/RetryButton";
import { BoardCard, BoardDraggable } from "./BoardCard";
import { BoardColumn } from "./BoardColumn";
import { BoardDrawer } from "./BoardDrawer";
import { WaitingGroups } from "./WaitingGroups";
import { BoardEmptyState } from "./BoardEmptyState";
import { InboxTaskRow } from "./InboxTaskRow";
import { BacklogRow, BacklogSortBar } from "./BacklogRow";
import { sortBacklog, type BacklogSort } from "./backlogSort";
import { boardCollision, dropSlot, isBoardGap, type BoardDropData } from "./boardDrop";
import { BoardFleet } from "./BoardFleet";
import { useFleetTasks } from "./useFleetTasks";
import { useStreamingBotIds } from "@/app/chat/stream/useStreamingBotIds";
import { MoveErrorAlert } from "./MoveErrorAlert";
import { useBoardParams } from "./BoardViewControls";
import { activeTaskRowFilterCount } from "@/lib/taskRowFilters";
import { useBoardColumns } from "./useBoardColumns";
import { useTaskMutation } from "@/app/tasks/taskEdits";
import { useArchiveAll } from "./useArchiveAll";
import { ArchiveAllButton, ArchivedUndoBar } from "./ArchiveAllControls";
import { useBoardChrome } from "./useBoardChrome";
import { MOBILE_CHROME_ATTR } from "@/lib/mobileChrome";
import { ViewTabs } from "@/lib/ui/ViewTabs";
import { SideArrows } from "@/lib/ui/SideArrows";
import { useMouseDragScroll } from "@/lib/toolbarScroll";
import { BlockedReasonDialog, WaitingReasonDialog } from "../_components/BlockedReasonDialog";
import {
  BOARD_DRAWERS,
  BOARD_LANES,
  boardLanes,
  archiveAllLane,
  archiveAllTargets,
  boardLayout,
  focusOrder,
  isFocused,
  laneOf,
  laneUpdatedWindow,
  type BoardLane,
} from "@/lib/taskBoard";
import {
  DRAWER_HINTS,
  archiveToggle,
  columnCards,
  dropIntent,
  focusSlot,
  laneLook,
  openTasksByBot,
  type DropSlot,
} from "./boardModel";
import { Notice } from "@/lib/ui/Notice";

// First-paint estimate only (viewport less the app nav and the Tasks section
// bar); useFillToShellBottom replaces it with the measured height.
const BOARD_HEIGHT_ESTIMATE =
  "calc(100dvh - var(--app-nav-height, 56px) - var(--app-secondary-nav-height, 0px) - var(--ops-strip-offset, 0px) - var(--event-row-offset, 0px) - 2.5rem)";

/** Whose lane it is, at the end of its header (TASK-4685). */
const LANE_NOTES: Partial<Record<string, string>> = { "needs-you": "In Look at", review: "Coordinators" };

/** Notices above the page: they come and go while the board is open. */
const NOTICE_VARS = ["--ops-strip-offset", "--event-row-offset"];

/**
 * Holding a card near an edge scrolls that way. Sideways only in the outer 8%:
 * at dnd-kit's 20%, reordering a card in the last column on screen slid the
 * next column under the finger and moved the card there.
 */
const EDGE_SCROLL = { threshold: { x: 0.08, y: 0.2 } };

/** Whether the board is a one-column pager: its tabs show only then, so the CSS (task-cards) decides. */
const isPager = (board: HTMLElement | null) =>
  (board?.querySelector("[data-board-pager]")?.getClientRects().length ?? 0) > 0;

/**
 * Height that makes the board end exactly at its PageShell's bottom padding,
 * so the page never scrolls. Measured, not computed: PageShell's padding
 * changes by breakpoint (it clears the fixed mobile nav on phones) and owns
 * those values, so the board reads them instead of copying them. The notices'
 * height is left to CSS, so the board follows as they appear and clear.
 */
function useFillToShellBottom(enabled: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<string | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    const shell = el?.parentElement;
    if (!enabled || !el || !shell) return;
    const scroller = el.closest(".app-scroll-container");
    const measure = () => {
      const top = el.getBoundingClientRect().top + (scroller?.scrollTop ?? 0);
      const shellBottom = parseFloat(getComputedStyle(shell).paddingBottom) || 0;
      const root = getComputedStyle(document.documentElement);
      const notices = NOTICE_VARS.reduce((sum, name) => sum + (parseFloat(root.getPropertyValue(name)) || 0), 0);
      const room = Math.floor(window.innerHeight - top - shellBottom + notices);
      setHeight(`max(240px, calc(${room}px${NOTICE_VARS.map((name) => ` - var(${name}, 0px)`).join("")}))`);
    };
    measure();
    // The Tasks toolbar can change height (the filter row opens, controls wrap).
    const header = new ResizeObserver(measure);
    if (el.previousElementSibling) header.observe(el.previousElementSibling);
    window.addEventListener("resize", measure);
    return () => {
      header.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [enabled]);
  return { ref, height };
}

/** A pager tab is also a drop target, so a phone can move a card to any column. */
function PagerDrop({ lane, children }: { lane: BoardLane; children: ReactNode }) {
  const data: BoardDropData = { lane };
  const { setNodeRef, isOver } = useDroppable({ id: `tab:${lane.id}`, data });
  return (
    <span ref={setNodeRef} className={`inline-flex shrink-0 rounded-lg ${isOver ? "ring-2 ring-cyan-300/60" : ""}`}>
      {children}
    </span>
  );
}

function PagerTabs({
  lanes,
  counts,
  active,
  onPick,
}: {
  lanes: BoardLane[];
  counts: (id: string) => number;
  active: string;
  onPick: (id: string) => void;
}) {
  const byId = new Map(lanes.map((l) => [l.id, l]));
  const items = lanes.map((lane) => {
    const { icon: Icon, color } = laneLook(lane);
    return {
      key: lane.id,
      label: lane.label,
      count: counts(lane.id),
      icon: <Icon className={`h-4 w-4 ${color}`} aria-hidden />,
      controls: `board-col-${lane.id}`,
    };
  });
  return (
    <div data-board-pager {...{ [MOBILE_CHROME_ATTR]: "pin" }} className="relative z-10 shrink-0 pb-2 task-cards:hidden">
      <ViewTabs
        label="Board columns"
        idBase="board-lanes"
        items={items}
        value={active}
        onChange={onPick}
        panel={false}
        wrapTab={(key, tab) => {
          const lane = byId.get(key);
          return lane ? <PagerDrop lane={lane}>{tab}</PagerDrop> : tab;
        }}
      />
    </div>
  );
}

export default function TasksBoardPage() {
  const { data, isLoading, isError, isFetching, refetch, dataUpdatedAt } = useTasksGrid();
  const { bots } = useBots();
  const colorMap = useBotColors();
  const openTask = useTaskModalStore((s) => s.openTask);
  // TASK-1754: each bot's current task and the quiet Doing tasks; refetched
  // whenever a bot starts or ends a turn.
  const streaming = useStreamingBotIds();
  const workingKey = useMemo(() => [...streaming].sort().join(","), [streaming]);
  const fleetQuery = useFleetTasks(workingKey);
  const fleet = fleetQuery.isError ? undefined : fleetQuery.data;
  const stale = useMemo(() => new Set(fleet?.stale ?? []), [fleet]);
  const { view, query, filters, setFilter, updated, setUpdated, lane } = useBoardParams();
  const inbox = view === "kanban";
  const [doneHistory, setDoneHistory] = useState<typeof updated | null>(null);
  const showAllDone = inbox && doneHistory === updated && updated !== "all";
  const hidden = useBoardColumns((s) => s.hidden[view]);
  const allLanes = BOARD_LANES[view];
  const drawers = BOARD_DRAWERS[view];
  const taskLanes = useMemo(() => boardLanes(view), [view]);

  const rows = useMemo(() => data?.tasks ?? [], [data]);
  const taskById = useMemo(() => new Map(rows.map((t) => [t.id, t])), [rows]);
  const narrowed = query.trim() !== "" || activeTaskRowFilterCount(filters) > 0;
  // Ages are relative to the last fetch, or to opening the page on tasks
  // already loaded, so render stays pure.
  const [openedAt] = useState(() => Date.now());
  const now = dataUpdatedAt ? Math.max(dataUpdatedAt, openedAt) : 0;
  // The columns and drawers, laid out by the same rules GET /api/tasks/board
  // uses (lib/taskBoard). Windowed lanes show the tasks updated within the
  // toolbar's time filter (?updated=); the rest are counted for the lane's
  // "older" footer.
  const layout = useMemo(
    () => boardLayout(rows, { view, query, filters, updated, lane }, now, new Set(hidden), showAllDone),
    [rows, view, query, filters, updated, lane, now, hidden, showAllDone],
  );
  const lanes = useMemo(() => layout.columns.map((c) => c.lane), [layout]);
  // TASK-1679: what the Done lane's Archive all clears: the same rule the
  // server archives by, so the confirm's count is the server's set.
  const archiveTargets = useMemo(
    () => archiveAllTargets(rows, { view, query, filters, updated }).map((t) => t.id),
    [rows, view, query, filters, updated],
  );
  // Fleet chips follow the same visible columns and drawers as the board,
  // without letting a selected bot erase every other bot's count.
  const fleetLayout = useMemo(
    () => filters.bot === "all" ? layout : boardLayout(rows, { view, query, filters: { ...filters, bot: "all" }, updated, lane }, now, new Set(hidden)),
    [layout, rows, view, query, filters, updated, lane, now, hidden],
  );
  const assigned = useMemo(() => openTasksByBot(fleetLayout.columns), [fleetLayout]);
  const agentBots = useMemo(() => bots.filter(isAgentBot), [bots]);
  const botBySlug = useMemo(() => new Map(bots.map((b) => [b.slug, b])), [bots]);
  const countOf = useCallback((id: string) => layout.slices.get(id)?.items.length ?? 0, [layout]);
  const tabCounts = useMemo(() => new Map(layout.columns.map((c) => [c.lane.id, columnCards(c).count])), [layout]);

  // Phone pager: the tab picks the column, and swiping the strip moves the tab.
  // It opens on Needs you when something needs the operator, else on the lane
  // holding in-progress work.
  const [picked, setPicked] = useState<string | null>(null);
  // TASK-3015: with nothing in progress, open on the first lane holding work
  // (a brand-new task), not an empty Doing.
  const doingId = laneOf(allLanes, { status: "IN_PROGRESS", focusRank: null })?.id;
  const holdsWork = (id: string) =>
    countOf(id) > 0 || (layout.columns.find((c) => c.lane.id === id)?.drawers.some((d) => d.lane.focus === "unfocused" && d.items.length > 0) ?? false);
  const opening = countOf("needs-you") > 0 ? "needs-you"
    : doingId && countOf(doingId) > 0 ? doingId
    : lanes.find((l) => l.id !== "done" && holdsWork(l.id))?.id ?? doingId;
  const active = [picked, opening].find((id) => lanes.some((l) => l.id === id)) ?? lanes[0]?.id ?? "";
  // TASK-2718: the inbox is back on the side-scrolling column strip.
  const pagerReady = !isLoading && !isError;
  const { ref: boardRef, height: boardHeight } = useFillToShellBottom(pagerReady);
  const scroller = useRef<HTMLDivElement>(null);
  const scrollToColumn = useCallback((id: string, behavior: ScrollBehavior) => {
    const strip = scroller.current;
    const col = strip?.querySelector<HTMLElement>(`[data-lane="${id}"]`);
    if (strip && col && strip.scrollWidth > strip.clientWidth) {
      strip.scrollTo({ left: col.offsetLeft - strip.offsetLeft, behavior });
    }
  }, []);
  const pick = (id: string) => {
    setPicked(id);
    scrollToColumn(id, "smooth");
  };
  // Side by side, the empty space between and under the columns drags the board
  // sideways; a card there keeps its own drag. The pager's tabs do that job.
  const dragBoard = useMouseDragScroll((target, strip) => isBoardGap(target, strip) && !isPager(boardRef.current));
  const stripWidth = useRef(0);
  const syncTabToSwipe = () => {
    const strip = scroller.current;
    if (!strip || strip.clientWidth === 0 || !isPager(boardRef.current)) return;
    // A width change scrolls the strip too; that is not a swipe, so put the
    // active column back instead of picking a tab from the new offset.
    if (strip.clientWidth !== stripWidth.current) {
      stripWidth.current = strip.clientWidth;
      scrollToColumn(active, "instant");
      return;
    }
    const index = Math.round(strip.scrollLeft / strip.clientWidth);
    const id = lanes[index]?.id;
    if (id && id !== active) setPicked(id);
  };
  // The pager shows the active tab's column: once the columns exist, and again
  // whenever the board narrows into pager mode: a smaller window, or a chat
  // opened beside it (side by side, the strip may sit anywhere). Side by side,
  // the board starts at the first column.
  const activeRef = useRef(active);
  useEffect(() => {
    activeRef.current = active;
  }, [active]);
  useEffect(() => {
    const board = boardRef.current;
    if (!pagerReady || !board) return;
    let wasPager = false;
    const align = () => {
      const pager = isPager(board);
      if (pager && !wasPager) scrollToColumn(activeRef.current, "instant");
      wasPager = pager;
    };
    align();
    const resize = new ResizeObserver(align);
    resize.observe(board);
    return () => resize.disconnect();
  }, [pagerReady, view, scrollToColumn, boardRef]);

  // Drag a card to another column to change its status, or within and into
  // To do to place it in the focus order. The mouse needs a
  // small move and touch a short hold, so a click still opens the card and a
  // swipe still scrolls.
  const [moveError, setMoveError] = useState<string | null>(null);
  const { onColumnScroll } = useBoardChrome({ board: boardRef, strip: scroller, active, ready: pagerReady, layoutKey: !!moveError });
  const move = useTaskMutation((m, message) => setMoveError(`Couldn’t move ${m.shortId}: ${message}`));
  const archiveAll = useArchiveAll((message) => setMoveError(`Couldn’t archive all: ${message}`));
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: MOUSE_DRAG_START_PX } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 120, tolerance: 12 } }),
  );
  const [dragging, setDragging] = useState<{ task: AllTasksRow; width: number } | null>(null);
  const [blocking, setBlocking] = useState<AllTasksRow | null>(null);
  const [parking, setParking] = useState<AllTasksRow | null>(null);
  const [creatingFirst, setCreatingFirst] = useState(false);
  const [backlogSort, setBacklogSort] = useState<BacklogSort>("priority");
  // Where the dragged card would land in the focus order, drawn on the card it sits next to.
  const [hint, setHint] = useState<DropSlot | null>(null);
  // The column to light while the pointer is over a card that isn't in focus: the
  // drop lands elsewhere in that column (focusSlot), maybe with no card to draw it on.
  const [litLane, setLitLane] = useState<BoardLane["id"] | null>(null);
  const slotOf = (event: DragMoveEvent | DragEndEvent): DropSlot | null => {
    const { over, active: drag } = event;
    const target = over?.data.current as BoardDropData | undefined;
    if (!over || target?.lane.focus !== "focused") return null;
    const slot = dropSlot({ data: target, rect: over.rect }, drag.rect.current.translated);
    return focusSlot(slot, String(drag.id), focusOrder(rows));
  };
  const onDragStart = ({ active: drag }: DragStartEvent) => {
    const task = taskById.get(String(drag.id));
    if (task) setDragging({ task, width: drag.rect.current.initial?.width ?? 280 });
  };
  const onDragMove = (event: DragMoveEvent) => {
    const slot = slotOf(event);
    const next = slot && slot.anchorId !== String(event.active.id) ? slot : null;
    setHint((prev) => (prev?.anchorId === next?.anchorId && prev?.placement === next?.placement ? prev : next));
    const target = event.over?.data.current as BoardDropData | undefined;
    const redirected = !!target && "cardId" in target && target.cardId !== String(event.active.id) && !focusOrder(rows).includes(target.cardId);
    setLitLane(redirected ? target.lane.id : null);
  };
  const endDrag = () => {
    setDragging(null);
    setHint(null);
    setLitLane(null);
  };
  const onDragEnd = (event: DragEndEvent) => {
    endDrag();
    const task = taskById.get(String(event.active.id));
    const target = (event.over?.data.current as BoardDropData | undefined)?.lane;
    if (!task || !target) return;
    const slot = slotOf(event);
    const intent = dropIntent(target, task, focusOrder(rows), slot);
    if (!intent) return;
    setMoveError(null);
    // BLOCKED needs a reason first (TASK-1368); the card stays put until given.
    // The Blocked lane has no focus side, so the status is the whole move.
    if (intent.status === "BLOCKED") setBlocking(task);
    // WAITING needs what it waits on and why (TASK-2115); the Waiting lane has no focus side either.
    else if (intent.status === "WAITING" && task.status !== "WAITING") setParking(task);
    else move.mutate({ id: task.id, shortId: task.shortId, ...intent });
  };
  const card = (task: AllTasksRow, lane: BoardLane | undefined) => (
    <BoardCard
      task={task}
      bot={task.agentBotId ? botBySlug.get(task.agentBotId) : undefined}
      colorMap={colorMap}
      now={now}
      offFocus={(!!lane?.focusFirst || lane?.focus === "focused") && !isFocused(task)}
      staleHours={task.status === "IN_PROGRESS" && stale.has(task.id) ? fleet?.windowHours : undefined}
      archiveTo={lane && archiveToggle(lane)}
      onArchive={(archived) => {
        setMoveError(null);
        move.mutate({ id: task.id, shortId: task.shortId, archived });
      }}
      onOpen={openTask}
    />
  );
  const draggable = (task: AllTasksRow, lane: BoardLane) => (
    <BoardDraggable
      key={task.id}
      id={task.id}
      slotIn={lane.focus === "focused" ? lane : undefined}
      hint={hint?.anchorId === task.id ? hint.placement : null}
    >
      {inbox && lane.id === "waiting"
        ? <InboxTaskRow task={task} onOpen={openTask} />
        : card(task, lane)}
    </BoardDraggable>
  );

  if (isLoading) {
    return <p className="px-1 py-10 text-center text-body text-white/40">Loading tasks…</p>;
  }
  if (isError) {
    return (
      <Notice tone="error" title="Couldn’t load tasks" action={<RetryButton onRetry={() => void refetch()} retrying={isFetching} />}>The task service did not return the board.</Notice>
    );
  }

  const fleetStrip = (
    <BoardFleet
      bots={agentBots}
      colorMap={colorMap}
      assigned={assigned}
      selected={filters.bot === "all" ? null : filters.bot}
      onSelect={(slug) => setFilter("bot", slug ?? "all")}
      executing={fleet?.executing ?? null}
      activityLoading={fleetQuery.isPending}
    />
  );
  return (
    <div
      ref={boardRef}
      onScrollCapture={onColumnScroll}
      className="flex flex-col gap-2"
      style={{ height: boardHeight ?? BOARD_HEIGHT_ESTIMATE }}
    >
      <div {...{ [MOBILE_CHROME_ATTR]: "slide" }} className="relative z-10 shrink-0">
        {fleetStrip}
      </div>
      {creatingFirst || (rows.length === 0 && !narrowed) ? <BoardEmptyState creating={creatingFirst} setCreating={setCreatingFirst} /> : <>
      {blocking && (
        <BlockedReasonDialog
          shortId={blocking.shortId}
          onClose={() => setBlocking(null)}
          onSubmit={(blockedReason) => {
            setBlocking(null);
            move.mutate({ id: blocking.id, shortId: blocking.shortId, status: "BLOCKED", blockedReason });
          }}
        />
      )}
      {parking && (
        <WaitingReasonDialog
          shortId={parking.shortId}
          onClose={() => setParking(null)}
          onSubmit={(waitingOn, waitingReason) => {
            setParking(null);
            move.mutate({ id: parking.id, shortId: parking.shortId, status: "WAITING", waitingOn, waitingReason });
          }}
        />
      )}
      {/* The target is the column under the pointer, not the one the card
          overlaps most: a wide card over a column edge must not land next door. */}
      <DndContext
        sensors={sensors}
        collisionDetection={boardCollision}
        autoScroll={EDGE_SCROLL}
        onDragStart={onDragStart}
        onDragMove={onDragMove}
        onDragEnd={onDragEnd}
        onDragCancel={endDrag}
      >
        <PagerTabs lanes={lanes} counts={(id) => tabCounts.get(id) ?? 0} active={active} onPick={pick} />
        {/* Under the tabs, so on phones it pins with them and stays usable. */}
        {moveError && <MoveErrorAlert message={moveError} onDismiss={() => setMoveError(null)} />}
        {archiveAll.batch && (
          <ArchivedUndoBar
            count={archiveAll.batch.count}
            working={archiveAll.working}
            onUndo={archiveAll.undo}
            onDismiss={archiveAll.dismiss}
          />
        )}
        <div className="relative flex min-h-0 flex-1">
        <div
          ref={scroller}
          onScroll={syncTabToSwipe}
          {...dragBoard}
          className="flex min-w-0 flex-1 snap-x snap-mandatory gap-2.5 overflow-x-auto pb-1 max-[767px]:mt-[calc(-1*var(--board-chrome-inset,0px))] task-cards:snap-none task-cards:pointer-fine:[mask-image:var(--side-fade)] data-dragging:cursor-grabbing data-dragging:select-none"
        >
          {layout.columns.map((column) => {
            const { lane, items, older } = column;
            const focusDrawer = drawers.find((d) => d.in === lane.id && d.lane.focus === "unfocused");
            const { offFocus, footerDrawers } = columnCards(column);
            const promoted = offFocus.length > 0;
            const laneItems = promoted ? [...items, ...sortBacklog(offFocus, backlogSort)] : items;
            return (
            <BoardColumn
              key={lane.id}
              lane={lane}
              lit={litLane === lane.id}
              items={laneItems}
              caption={promoted && items.length === 0 ? "Not in focus yet · drag to set the order" : lane.id === "done" && laneUpdatedWindow(lane.id, updated) === "24h" && !showAllDone ? "Finished in the last 24 hours" : undefined}
              note={LANE_NOTES[lane.id]}
              groupedItems={lane.id === "waiting" ? <WaitingGroups items={items} renderItem={(task) => draggable(task, lane)} /> : undefined}
              itemId={(task) => task.id}
              older={older}
              onShowOlder={lane.id === "done" ? () => setDoneHistory(updated) : () => setUpdated("all")}
              onHideOlder={lane.id === "done" && showAllDone ? () => setDoneHistory(null) : undefined}
              headerAction={archiveTargets.length > 0 && lane.id === archiveAllLane(view)?.id && (
                <ArchiveAllButton
                  count={archiveTargets.length}
                  shown={items.length}
                  working={archiveAll.working}
                  onConfirm={() => archiveAll.archiveAll({ view, query, filters, updated }, archiveTargets)}
                />
              )}
              emptyLabel={narrowed ? "No matching tasks"
                : lane.focus === "focused" && focusDrawer ? `Nothing in focus. Drag tasks up from ${focusDrawer.lane.label}.`
                : "Nothing here"}
              renderItem={(task) => draggable(task, lane)}
              footer={footerDrawers.map((d) => (
                d.lane.focus === "unfocused" ? (
                  // TASK-1401: the Backlog is where focus is picked: it fills
                  // the column when open, lists compact rows with a one-click
                  // Focus, and sorts on its own.
                  <BoardDrawer
                    key={d.lane.id}
                    lane={d.lane}
                    hint={DRAWER_HINTS[d.lane.id]}
                    items={sortBacklog(d.items, backlogSort)}
                    older={d.older}
                    onShowOlder={() => setUpdated("all")}
                    emptyLabel={narrowed ? "No matching tasks" : "Nothing waiting"}
                    fill
                    controls={<BacklogSortBar value={backlogSort} onChange={setBacklogSort} />}
                    renderItem={(task, inSheet) => inSheet ? (
                      <BacklogRow key={task.id} task={task} now={now} onOpen={openTask} />
                    ) : (
                      <BoardDraggable key={task.id} id={task.id}>
                        <BacklogRow task={task} now={now} onOpen={openTask} />
                      </BoardDraggable>
                    )}
                  />
                ) : (
                  <BoardDrawer
                    key={d.lane.id}
                    lane={d.lane}
                    hint={DRAWER_HINTS[d.lane.id]}
                    items={d.items}
                    older={d.older}
                    onShowOlder={() => setUpdated("all")}
                    emptyLabel={narrowed ? "No matching tasks" : "Nothing waiting"}
                    renderItem={(task) => draggable(task, d.lane)}
                  />
                )
              ))}
            />
            );
          })}
        </div>
        {/* Level with the column headers and half in the page's side padding,
            clear of the headers' own buttons. The pager has its tabs instead. */}
        <div className="hidden task-cards:contents">
          <SideArrows row={scroller} label="columns" step="item" leftClass="-left-5 top-2" rightClass="-right-5 top-2" />
        </div>
        </div>
        {/* Portaled: a transformed ancestor would offset the fixed overlay. */}
        {createPortal(
          <DragOverlay dropAnimation={null}>
            {dragging && (
              <div style={{ width: dragging.width }} className="cursor-grabbing rounded-2xl shadow-2xl shadow-black/60">
                {card(dragging.task, laneOf(taskLanes, dragging.task))}
              </div>
            )}
          </DragOverlay>,
          document.body,
        )}
      </DndContext>
      </>}
    </div>
  );
}
