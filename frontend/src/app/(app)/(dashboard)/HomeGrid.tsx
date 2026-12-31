"use client";

import {
  type Collision,
  DndContext,
  type DragEndEvent,
  DragOverlay,
  MouseSensor,
  TouchSensor,
  useDraggable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import clsx from "clsx";
import { Check, ChevronDown, EyeOff, GripVertical, Plus } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { homeWidget, startingLayout, type HomeLayout, type HomeWidgetId, type Side, type useHomeWidgets } from "@/lib/homeWidgets";
import { MOUSE_DRAG_START_PX } from "@/lib/mouseDragStart";
import { SegmentedControl } from "@/lib/ui/SegmentedControl";
import { HomePagesPicker, TileSizeControl } from "./HomeTilesEditor";
import type { useHomePages } from "./useHomePages";
import { type Box, type Drop, dropAt, fillSides, homeBands, moveTo, neighbor, reorder } from "./homeArrange";

const WIDTHS = [{ key: "full", label: "Full" }, { key: "half", label: "Half" }] as const;
type Width = (typeof WIDTHS)[number]["key"];
type Direction = "up" | "down" | Side;
const SIDES: readonly Side[] = ["left", "right"];
const ARROWS: Partial<Record<string, Direction>> = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" };

const BAR_BUTTON = "inline-flex min-h-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-white/15 bg-white/5 px-3 text-body font-medium text-white/85 transition-colors hover:border-white/25 hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:pointer-events-none disabled:opacity-50";

/** Holding a section near the top or bottom scrolls the page, never sideways. */
const EDGE_SCROLL = { threshold: { x: -1, y: 0.2 }, acceleration: 6 };
const LIFTED_STYLE = { pointerEvents: "none" } as const;
/** The grid announces moves itself, in the page's own words. */
const QUIET = {
  announcements: { onDragStart: () => undefined, onDragOver: () => undefined, onDragEnd: () => undefined, onDragCancel: () => undefined },
  screenReaderInstructions: { draggable: "" },
};

const boxOf = (element: Element): Box => {
  const { left, top, right, bottom } = element.getBoundingClientRect();
  return { left, top, right, bottom };
};

/**
 * Home's sections as the person arranged them, and the editor on top of them
 * (TASK-4712). The sections are the same ones either way, so leaving the editor
 * reloads nothing.
 */
export function HomeGrid({ content, wide, editing, widgets, pages, onDone, className }: {
  content: Record<HomeWidgetId, ReactNode>;
  wide: boolean;
  editing: boolean;
  widgets: ReturnType<typeof useHomeWidgets>;
  pages: ReturnType<typeof useHomePages>;
  onDone: () => void;
  className?: string;
}) {
  const { isOn, setOn, setLayout, tileSize, setTileSize, reset } = widgets;
  const saved = widgets.layout ?? startingLayout(wide, isOn);
  const isHalf = (id: HomeWidgetId) => saved.half.includes(id);
  const shown = saved.order.filter(isOn);
  const hidden = saved.order.filter((id) => !isOn(id));
  const layout: HomeLayout = { ...saved, side: fillSides(shown, isHalf, saved.side) };
  /** Null on a narrow screen, where everything is one stack. */
  const bands = wide ? homeBands(shown, isHalf, layout.side) : null;

  const [menu, setMenu] = useState<"add" | "reset" | "pages" | null>(null);
  /** The section whose move buttons show. */
  const [open, setOpen] = useState<HomeWidgetId | null>(null);
  const [said, setSaid] = useState("");
  const gridRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const pagesRef = useRef<HTMLButtonElement>(null);
  const unitOf = (id: string) => gridRef.current?.querySelector<HTMLElement>(`[data-home-widget="${id}"]`);

  // Moving a section takes the focus off its handle; it gets it back once it is in place.
  const focusNext = useRef<HomeWidgetId | "add" | "pages" | null>(null);
  useLayoutEffect(() => {
    const target = focusNext.current;
    if (!target) return;
    focusNext.current = null;
    if (target === "add" || target === "pages") { (target === "add" ? addRef : pagesRef).current?.focus({ preventScroll: true }); return; }
    const unit = unitOf(target);
    unit?.querySelector<HTMLElement>(".home-unit__grip")?.focus({ preventScroll: true });
    unit?.scrollIntoView({ block: "nearest" });
  });

  const close = () => { setMenu(null); setOpen(null); };
  /** Saves with a column for every Half on screen, so later changes never deal them out again. */
  const save = (change: Partial<HomeLayout>, on: readonly HomeWidgetId[] = shown) => {
    const next = { ...layout, ...change };
    setLayout({ ...next, side: fillSides(on, (id) => next.half.includes(id), next.side) });
  };

  const place = (id: HomeWidgetId, next: readonly HomeWidgetId[], side: Side | null = null) => {
    const { label } = homeWidget(id);
    focusNext.current = id;
    if (next.join() === shown.join() && (!side || side === layout.side[id])) { setSaid(`${label} stayed where it was`); return; }
    save({ order: reorder(layout.order, next), side: side ? { ...layout.side, [id]: side } : layout.side });
    const column = wide && isHalf(id) ? `${(side ?? layout.side[id]) === "right" ? "Right" : "Left"} column. ` : "";
    setSaid(`${label} moved. ${column}${wide ? "Phone position" : "Position"} ${next.indexOf(id) + 1} of ${next.length}`);
  };
  const beside = (id: HomeWidgetId, by: -1 | 1) => neighbor(shown, (other) => wide && isHalf(other), layout.side, id, by);
  const move = (id: HomeWidgetId, to: Direction) => {
    if (to === "left" || to === "right") {
      if (wide && isHalf(id)) place(id, shown, to);
      return;
    }
    const other = beside(id, to === "up" ? -1 : 1);
    if (other) place(id, moveTo(shown, id, shown.indexOf(other)));
  };
  const resize = (id: HomeWidgetId, width: Width) => {
    save({ half: width === "half" ? [...layout.half, id] : layout.half.filter((other) => other !== id) });
    setSaid(`${homeWidget(id).label}: ${width === "half" ? "Half" : "Full"} width${width === "half" && !wide ? " on wider screens" : ""}`);
  };
  const hide = (id: HomeWidgetId) => {
    save({});
    setOn(id, false);
    close();
    focusNext.current = "add";
    setSaid(`${homeWidget(id).label} hidden. Use Add to bring it back.`);
  };
  const add = (id: HomeWidgetId) => {
    save({}, layout.order.filter((other) => other === id || isOn(other)));
    setOn(id, true);
    close();
    focusNext.current = id;
    setSaid(`${homeWidget(id).label} added`);
  };

  // Escape closes what is open; a drag handles its own.
  useEffect(() => {
    if (!menu && !open) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      focusNext.current = menu === "pages" ? "pages" : open;
      setMenu(null);
      setOpen(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [menu, open]);

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: MOUSE_DRAG_START_PX } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 230, tolerance: 8 } }),
  );
  const [lifted, setLifted] = useState<{ id: HomeWidgetId; unit: HTMLElement | null } | null>(null);
  const [drop, setDrop] = useState<Drop<HomeWidgetId> | null>(null);

  const dropUnder = (id: HomeWidgetId, pointer: { x: number; y: number }): Drop<HomeWidgetId> | null => {
    const grid = gridRef.current;
    const units = shown.map(unitOf);
    if (!grid || units.some((unit) => !unit)) return null;
    return dropAt({
      shown, bands,
      boxes: new Map(shown.map((other, index) => [other, boxOf(units[index]!)])),
      bandBoxes: bands ? [...grid.children].map(boxOf) : [],
      area: boxOf(grid),
    }, id, pointer);
  };
  const dropOf = (collisions: Collision[] | null) => (collisions?.[0]?.data as { drop: Drop<HomeWidgetId> } | undefined)?.drop ?? null;
  const endDrag = () => { setLifted(null); setDrop(null); };
  const onDragEnd = ({ active, collisions }: DragEndEvent) => {
    const id = active.id as HomeWidgetId, target = dropOf(collisions);
    endDrag();
    place(id, target?.shown ?? shown, target?.side);
  };

  const unit = (id: HomeWidgetId) => (
    <HomeUnit key={id} id={id} half={isHalf(id)} wide={wide} editing={editing} dimmed={lifted?.id === id} below={!!drop?.below.includes(id)} open={open === id}
      moves={editing && open === id ? [
        { to: "up", disabled: !beside(id, -1) },
        { to: "down", disabled: !beside(id, 1) },
        ...(wide && isHalf(id) ? [{ to: layout.side[id] === "right" ? "left" as const : "right" as const, disabled: false }] : []),
      ] : []}
      onOpen={() => { setMenu(null); setOpen(open === id ? null : id); }}
      onMove={(to) => move(id, to)}
      onResize={(width) => resize(id, width)}
      onHide={() => hide(id)}
      controls={id === "tiles" ? <>
        <TileSizeControl value={tileSize} onChange={(size) => { setTileSize(size); setSaid(`App tiles: ${size === "full" ? "Full size" : "Compact"} on all screens`); }} />
        {pages.payload.canAdmin ? (
          <button ref={pagesRef} type="button" aria-expanded={menu === "pages"} aria-controls="home-pages" onClick={() => { setOpen(null); setMenu(menu === "pages" ? null : "pages"); }} className="home-unit__pages">
            Pages <ChevronDown className="h-4 w-4 shrink-0" aria-hidden />
          </button>
        ) : null}
      </> : null}
      panel={id === "tiles" && menu === "pages" ? (
        <HomePagesPicker id="home-pages" payload={pages.payload} onChange={(key, label, on) => { pages.setPage(key, on); setSaid(`${label} ${on ? "added to" : "removed from"} Home`); }} />
      ) : null}
    >
      {content[id]}
    </HomeUnit>
  );

  return (
    <DndContext
      sensors={sensors}
      autoScroll={EDGE_SCROLL}
      accessibility={QUIET}
      collisionDetection={({ active, pointerCoordinates }) => {
        const target = pointerCoordinates && dropUnder(active.id as HomeWidgetId, pointerCoordinates);
        return target ? [{ id: "drop", data: { drop: target } }] : [];
      }}
      onDragStart={({ active }) => {
        close();
        const id = active.id as HomeWidgetId;
        setLifted({ id, unit: unitOf(id) ?? null });
        try { navigator.vibrate?.(10); } catch { /* no haptics */ }
      }}
      onDragMove={({ collisions }) => {
        const next = dropOf(collisions);
        if (!next) { setDrop(null); return; }
        // The line stays between the bar and the screen's edge.
        const { mark } = next;
        const top = Math.min(Math.max(mark.top, (barRef.current?.getBoundingClientRect().bottom ?? 0) + 4), window.innerHeight - 6);
        setDrop({ ...next, mark: { ...mark, top, bottom: top + mark.bottom - mark.top } });
      }}
      onDragEnd={onDragEnd}
      onDragCancel={() => { endDrag(); setSaid("Move cancelled"); }}
    >
      {editing ? (
        <div ref={barRef} role="region" aria-label="Edit Home" className="home-edit-bar">
          <div className="flex items-center gap-1.5">
            <h1 className="home-edit-bar__title mr-auto text-reading font-semibold text-white">Edit Home</h1>
            <button ref={addRef} type="button" disabled={!hidden.length} aria-expanded={menu === "add"} onClick={() => { setOpen(null); setMenu(menu === "add" ? null : "add"); }} className={clsx("home-edit-bar__add", BAR_BUTTON)}>
              <Plus className="h-4 w-4" aria-hidden /> Add{hidden.length ? ` (${hidden.length})` : ""}
            </button>
            <button type="button" aria-expanded={menu === "reset"} onClick={() => { setOpen(null); setMenu(menu === "reset" ? null : "reset"); }} className={BAR_BUTTON}>Reset</button>
            <button type="button" onClick={onDone} className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-[#aa96ff] bg-[#7451db] px-3 text-body font-medium text-white transition-colors hover:bg-[#8462ee] focus-visible:outline-2 focus-visible:outline-cyan-300">
              <Check className="h-4 w-4" aria-hidden /> Done
            </button>
          </div>
          <p className="mt-1 text-label text-slate-300">
            {wide ? "Drag a Half into either column. Tap a handle for move options."
              : "Drag to change the order. Half remembers its side on wider screens."}
          </p>
          {menu === "add" && hidden.length ? (
            <div role="group" aria-label="Hidden widgets" className="flex flex-wrap gap-2 pt-2">
              {hidden.map((id) => (
                <button key={id} type="button" onClick={() => add(id)} className={BAR_BUTTON}><Plus className="h-4 w-4" aria-hidden /> {homeWidget(id).label}</button>
              ))}
            </div>
          ) : null}
          {menu === "reset" ? (
            <div role="group" aria-label="Reset Home" className="flex flex-wrap items-center gap-2 pt-2 text-body text-slate-200">
              <span>Restore the original order, widths, tile size and visibility?</span>
              <button type="button" onClick={() => setMenu(null)} className={BAR_BUTTON}>Cancel</button>
              <button type="button" onClick={() => { reset(); close(); setSaid("Original Home restored"); }} className={BAR_BUTTON}>Reset Home</button>
            </div>
          ) : null}
          <p role="status" className="sr-only">{said}</p>
        </div>
      ) : null}

      <div ref={gridRef} className={clsx("home-grid", wide && "home-grid--wide", className)}>
        {bands ? bands.map((band, index) => {
          if ("full" in band) return unit(band.full);
          const before = bands[index - 1];
          return (
            <div key={`under-${before && "full" in before ? before.full : "top"}`} className="home-band">
              {SIDES.map((side) => {
                const hot = drop?.band === index && drop.side === side;
                return (
                  <div key={side} data-home-side={side} className={clsx("home-stack", hot && "home-stack--hot")}>
                    {band[side].map(unit)}
                    {editing && !band[side].length ? <div className={clsx("home-grid__well text-body", hot && "home-grid__well--hot")}>Drop a Half here</div> : null}
                  </div>
                );
              })}
            </div>
          );
        }) : shown.map(unit)}
      </div>

      {createPortal(<>
        <DragOverlay dropAnimation={null} zIndex={99} style={LIFTED_STYLE}>
          {lifted ? <Lifted unit={lifted.unit} /> : null}
        </DragOverlay>
        {drop ? <DropMark box={drop.mark} /> : null}
      </>, document.body)}
    </DndContext>
  );
}

function HomeUnit({ id, half, wide, editing, dimmed, below, open, moves, onOpen, onMove, onResize, onHide, controls, panel, children }: {
  id: HomeWidgetId;
  half: boolean;
  wide: boolean;
  editing: boolean;
  dimmed: boolean;
  /** A Full section held above it would push it down. */
  below: boolean;
  open: boolean;
  moves: { to: Direction; disabled: boolean }[];
  onOpen: () => void;
  onMove: (to: Direction) => void;
  onResize: (width: Width) => void;
  onHide: () => void;
  /** This section's own settings, in its bar; `panel` opens under it. */
  controls: ReactNode;
  panel: ReactNode;
  children: ReactNode;
}) {
  const { label, fixed } = homeWidget(id);
  const { setNodeRef, setActivatorNodeRef, listeners } = useDraggable({ id, disabled: !editing });
  const onKeyDown = (event: KeyboardEvent) => {
    const to = ARROWS[event.key];
    if (!to) return;
    event.preventDefault();
    onMove(to);
  };
  return (
    <div ref={setNodeRef} data-home-widget={id}
      className={clsx("home-unit", wide && (half ? "home-unit--half" : "home-unit--full"), editing && "home-unit--editing", dimmed && "home-unit--dimmed", below && "home-unit--below")}>
      {editing ? (
        <div className={clsx("home-unit__bar", controls && "home-unit__bar--tiles")}>
          <button ref={setActivatorNodeRef} type="button" {...listeners} onClick={onOpen} onKeyDown={onKeyDown} onContextMenu={(event) => event.preventDefault()}
            aria-expanded={open} aria-label={`Move ${label}`} title="Drag or tap to move" className="home-unit__grip">
            <GripVertical className="h-5 w-5 shrink-0 text-cyan-300" aria-hidden /> <span>{label}</span>
          </button>
          <SegmentedControl label={`${label} width`} size="sm" items={WIDTHS} value={half ? "half" : "full"} onChange={onResize} />
          {controls}
          {fixed ? null : (
            <button type="button" onClick={onHide} aria-label={`Hide ${label}`} title="Hide" className="home-unit__hide">
              <EyeOff className="h-4 w-4 shrink-0" aria-hidden /> <span>Hide</span>
            </button>
          )}
        </div>
      ) : null}
      {moves.length ? (
        <div className="home-unit__moves">
          {moves.map(({ to, disabled }) => <button key={to} type="button" disabled={disabled} onClick={() => onMove(to)}>Move {to}</button>)}
        </div>
      ) : null}
      {editing ? panel : null}
      {/* Live while editing too: only the handle drags, and each change is saved as it is made (TASK-4934). */}
      <div className="home-unit__body">{children}</div>
    </div>
  );
}

/** A copy of the section, held under the pointer. */
function Lifted({ unit }: { unit: HTMLElement | null }) {
  const holder = useCallback((node: HTMLDivElement | null) => {
    if (!node || !unit) return;
    const copy = unit.cloneNode(true) as HTMLElement;
    copy.removeAttribute("data-home-widget");
    copy.classList.remove("home-unit--dimmed");
    node.replaceChildren(copy);
  }, [unit]);
  return <div ref={holder} aria-hidden inert className="home-lifted" />;
}

/** The line where the section would land. */
function DropMark({ box }: { box: Box }) {
  return <div aria-hidden className="home-drop-mark" style={{ left: box.left, top: box.top, width: box.right - box.left, height: box.bottom - box.top }} />;
}
