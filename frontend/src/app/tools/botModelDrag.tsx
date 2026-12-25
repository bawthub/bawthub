"use client";

import {
  type CollisionDetection,
  DndContext,
  type DragEndEvent,
  type DragStartEvent,
  DragOverlay,
  MouseSensor,
  TouchSensor,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import clsx from "clsx";
import { createContext, type ReactNode, useCallback, useContext, useRef, useState } from "react";

import { BotChip } from "@/app/chat/BotChip";
import type { MovableBot } from "@/app/tools/useBotModelMove";
import { derivePalette } from "@/lib/botColorUtils";

/**
 * Bot-chip drag between model rows. Pointer-event based (dnd-kit) so it works
 * on touch screens, where native HTML5 drag never fires. Mouse drags start
 * after a few pixels; touch drags start on a short hold, so a swipe still
 * scrolls the page and a quick tap still opens the "Move to…" picker.
 */
const MOUSE_DRAG_DISTANCE_PX = 4;
const TOUCH_HOLD_MS = 250;
const TOUCH_HOLD_TOLERANCE_PX = 8;

/**
 * Holding a bot in the top or bottom 15% of the page scrolls it, faster nearer
 * the edge. The negative x threshold keeps a drag from ever scrolling sideways.
 */
const EDGE_SCROLL = { threshold: { x: -1, y: 0.15 }, acceleration: 5 };
/** The floating chip lets the mouse wheel through to the page under it. */
const OVERLAY_STYLE = { pointerEvents: "none" } as const;

const BOT_ID_PREFIX = "bot:";
const MODEL_ID_PREFIX = "model:";
const ROUTE_ID_PREFIX = "route:";

/** Where a bot was dropped: a model row, or one route of it (TASK-1424). */
export interface BotDropTarget {
  modelKey: string;
  /** Set when the drop named a route; the bot moves to exactly this endpoint. */
  endpointId?: number;
  /** The program the row's bots run in, for a "Who runs what" row, where it tells rows on one endpoint apart. */
  harness?: string;
}

/** Route sub-rows sit inside their model row: the more specific target wins. */
export const routeFirst: CollisionDetection = (args) => {
  const hits = pointerWithin(args);
  const route = hits.find((hit) => String(hit.id).startsWith(ROUTE_ID_PREFIX));
  return route ? [route] : hits;
};

/** Reads a droppable id (+ its data) back into a drop target; exported for tests. */
export function dropTarget(overId: string, data: unknown): BotDropTarget | null {
  if (overId.startsWith(MODEL_ID_PREFIX)) return { modelKey: overId.slice(MODEL_ID_PREFIX.length) };
  if (!overId.startsWith(ROUTE_ID_PREFIX)) return null;
  const target = data as Partial<BotDropTarget> | undefined;
  return target?.modelKey && typeof target.endpointId === "number"
    ? { modelKey: target.modelKey, endpointId: target.endpointId, ...(target.harness ? { harness: target.harness } : {}) } : null;
}

/** The bot a drag carries; chips in a scoped list ("Who runs what") carry it in their data. */
export function draggedSlug(activeId: string, data: unknown): string {
  const slug = (data as { slug?: unknown } | undefined)?.slug;
  return typeof slug === "string" ? slug : activeId.slice(BOT_ID_PREFIX.length);
}

interface DragState {
  /** True right after a drag, so the chip's trailing click doesn't also open the picker. */
  consumeDragClick: () => boolean;
}

const DragStateContext = createContext<DragState>({ consumeDragClick: () => false });

export function BotModelDragProvider({ bots, onDrop, children }: { bots: MovableBot[]; onDrop: (bot: MovableBot, target: BotDropTarget) => void; children: ReactNode }) {
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: MOUSE_DRAG_DISTANCE_PX } }),
    useSensor(TouchSensor, { activationConstraint: { delay: TOUCH_HOLD_MS, tolerance: TOUCH_HOLD_TOLERANCE_PX } }),
  );
  const [active, setActive] = useState<MovableBot | null>(null);
  const recentDrag = useRef(false);

  // The flag must not outlive the gesture: touch drops don't always fire a
  // trailing click, and a stale flag would eat the user's next tap.
  const clearRecentDragSoon = useCallback(() => { setTimeout(() => { recentDrag.current = false; }, 350); }, []);
  const consumeDragClick = useCallback(() => {
    if (!recentDrag.current) return false;
    recentDrag.current = false;
    return true;
  }, []);

  const onDragStart = useCallback((event: DragStartEvent) => {
    recentDrag.current = true;
    const slug = draggedSlug(String(event.active.id), event.active.data.current);
    setActive(bots.find((bot) => bot.slug === slug) ?? null);
    try { navigator.vibrate?.(10); } catch { /* no haptics */ }
  }, [bots]);

  const onDragEnd = useCallback((event: DragEndEvent) => {
    clearRecentDragSoon();
    setActive(null);
    const target = event.over ? dropTarget(String(event.over.id), event.over.data.current) : null;
    if (!target) return;
    const slug = draggedSlug(String(event.active.id), event.active.data.current);
    const bot = bots.find((item) => item.slug === slug);
    if (bot) onDrop(bot, target);
  }, [bots, onDrop, clearRecentDragSoon]);

  const onDragCancel = useCallback(() => { clearRecentDragSoon(); setActive(null); }, [clearRecentDragSoon]);

  return <DragStateContext.Provider value={{ consumeDragClick }}>
    <DndContext sensors={sensors} collisionDetection={routeFirst} autoScroll={EDGE_SCROLL} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragCancel={onDragCancel}>
      {children}
      <DragOverlay dropAnimation={null} zIndex={1000} style={OVERLAY_STYLE}>{active ? <span className="inline-flex scale-110 rounded-full shadow-xl shadow-black/60 ring-2 ring-cyan-300/80"><BotChip name={active.name} avatar={active.avatar} palette={active.color ? derivePalette(active.color) : null} size="md" uppercase={false} /></span> : null}</DragOverlay>
    </DndContext>
  </DragStateContext.Provider>;
}

export function DroppableModelRow({ modelKey, className, children, title }: { modelKey: string; className: (isOver: boolean) => string; children: ReactNode; title?: string }) {
  const { setNodeRef, isOver, active } = useDroppable({ id: `${MODEL_ID_PREFIX}${modelKey}` });
  return <div ref={setNodeRef} title={title} className={className(isOver && Boolean(active))}>{children}</div>;
}

/** What a row looks like while a bot is held over it, in both lists. */
export const DROP_HIGHLIGHT = "bg-cyan-400/[0.14] ring-2 ring-inset ring-cyan-300/60";

/**
 * `scope` keeps the id unique in a second list that shows the same endpoints
 * ("Who runs what"), where two rows can even share one endpoint.
 */
export function DroppableRouteRow({ modelKey, endpointId, harness, scope, as: Row = "div", className, children, title }: { modelKey: string; endpointId: number; harness?: string; scope?: string; as?: "div" | "li"; className: (isOver: boolean) => string; children: ReactNode; title?: string }) {
  const { setNodeRef, isOver, active } = useDroppable({ id: `${ROUTE_ID_PREFIX}${scope ? `${scope}/` : ""}${endpointId}`, data: { modelKey, endpointId, harness } satisfies BotDropTarget });
  return <Row ref={setNodeRef} title={title} className={className(isOver && Boolean(active))}>{children}</Row>;
}

/**
 * `scope` names a second list that shows the same bots (the "Who runs what"
 * summary), since a drag id must be unique on the page.
 */
export function MovableBotChip({ bot, moving, onMove, scope }: { bot: MovableBot; moving: boolean; onMove: (bot: MovableBot) => void; scope?: string }) {
  const { consumeDragClick } = useContext(DragStateContext);
  const { setNodeRef, attributes, listeners, isDragging } = useDraggable({ id: `${BOT_ID_PREFIX}${scope ? `${scope}/` : ""}${bot.slug}`, data: { slug: bot.slug }, disabled: moving });
  return <button ref={setNodeRef} type="button" {...attributes} {...listeners} disabled={moving}
    onClick={() => { if (!consumeDragClick()) onMove(bot); }}
    onContextMenu={(event) => event.preventDefault()}
    title={`Move ${bot.name}: drag onto another model (hold to drag on touch), or click to pick one`} aria-label={`Move ${bot.name} to another model`}
    className={clsx("inline-flex cursor-grab touch-manipulation select-none items-center justify-center rounded-full [-webkit-touch-callout:none] pointer-coarse:min-h-11 pointer-coarse:min-w-11 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-cyan-300 active:cursor-grabbing disabled:cursor-progress", moving && "animate-pulse opacity-60", isDragging && "opacity-30")}>
    <BotChip name={bot.name} avatar={bot.avatar} palette={bot.color ? derivePalette(bot.color) : null} size="md" uppercase={false} />
  </button>;
}
