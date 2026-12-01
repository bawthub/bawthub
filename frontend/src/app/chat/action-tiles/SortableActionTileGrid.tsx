"use client";

import React, { useCallback, useRef } from "react";
import {
  DndContext,
  DragEndEvent,
  MouseSensor,
  TouchSensor,
  closestCenter,
  pointerWithin,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
} from "@dnd-kit/core";
import { SortableContext, rectSortingStrategy, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GAP, dropOnGap, dropOnPad, moveTile } from "./order";

/**
 * DnD half of the action-tile grid: a @dnd-kit sortable grid with
 * iOS-home-screen displacement animation (rectSortingStrategy) and hold-to-
 * drag activation. Order/persistence algorithms live in order.ts /
 * useActionTileOrder; tile rendering stays with the caller via `renderTile`.
 *
 * Interaction (same on touch + mouse): press and hold ~300ms → tile lifts
 * (haptic tick where supported) → drag; moving before the hold fires cancels
 * it so panel scroll still works. Release commits.
 *
 * Accessibility note — deliberate omissions, not oversights: the repo's
 * SortableTaskList mounts KeyboardSensor + useSortable `attributes` on a
 * dedicated GripVertical handle. These tiles are 64px action BUTTONS with no
 * room for a handle, and mounting keyboard listeners on the button itself
 * would hijack Enter/Space away from the tile's primary action (dnd-kit
 * preventDefaults them to start a drag) — trading real keyboard operability
 * for keyboard reorder. Same for `attributes`: its aria-describedby promises
 * "press space to pick up", which would be false here. If keyboard reorder is
 * ever needed, it wants an explicit reorder mode, not sensors on the buttons.
 */

const HOLD_MS = 300;
const HOLD_TOLERANCE_PX = 8;
/** Droppable id prefixes. Gap = a persisted empty cell; pad = a trailing filler cell. */
const GAP_ID_PREFIX = "__tile-gap-";
const PAD_ID_PREFIX = "__tile-pad-";

/**
 * Pointer-inside-a-rect wins outright; distance-to-center only breaks ties in
 * the gutters. Pure closestCenter made empty cells nearly unreachable: the
 * tile directly above an empty cell is closer than anything else, so drops
 * kept resolving to it.
 */
const pointerFirstCollision: CollisionDetection = (args) => {
  const within = pointerWithin(args);
  return within.length > 0 ? within : closestCenter(args);
};

/** Per-tile props handed to the render callback — spread/apply onto the tile button. */
export interface SortableTileState {
  setNodeRef: (node: HTMLElement | null) => void;
  transformStyle: React.CSSProperties;
  /** dnd-kit activation listeners + post-drag click suppression. */
  handleProps: Record<string, unknown>;
  /** True while this tile is being dragged (apply the lifted styling). */
  isDragging: boolean;
}

function SortableTile({
  id,
  suppressClick,
  renderTile,
}: {
  id: string;
  suppressClick: (e: React.MouseEvent) => void;
  renderTile: (key: string, sortable: SortableTileState) => React.ReactNode;
}) {
  const { setNodeRef, listeners, transform, transition, isDragging } = useSortable({ id });

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(
      isDragging && transform ? { ...transform, scaleX: 1.06, scaleY: 1.06 } : transform,
    ),
    // The dragged tile must track the pointer 1:1 — the class-level
    // `transition-all` would otherwise smooth (lag) its transform.
    transition: isDragging ? "none" : transition,
  };

  const handleProps: Record<string, unknown> = {
    ...listeners,
    // Long-press must not summon the mobile context menu / text-selection
    // callout — those cancel the drag gesture on real devices.
    onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
    // A drag's trailing click must not fire the tile's action.
    onClickCapture: suppressClick,
  };

  return <>{renderTile(id, { setNodeRef, transformStyle: style, handleProps, isDragging })}</>;
}

/**
 * An empty droppable cell — either a persisted gap (holds its place in the
 * sequence) or a trailing pad (fills the last row out to a full 4). Invisible
 * at rest; glows faintly while a drag hovers it. Dropping places the dragged
 * tile at this exact cell.
 */
function EmptyCell({ id }: { id: string }) {
  const { setNodeRef, isOver } = useDroppable({ id });
  return (
    <div
      ref={setNodeRef}
      aria-hidden
      className={`min-h-12 rounded-lg transition-colors ${
        isOver ? "bg-white/[0.08]" : ""
      }`}
    />
  );
}

export function SortableActionTileGrid({
  seq,
  onCommit,
  className,
  columns = 4,
  renderTile,
}: {
  /** Visible display sequence: tile keys + GAP tokens, in cell order. */
  seq: string[];
  /** Called with the new sequence (keys + gaps) after a completed drag. */
  onCommit: (newSeq: string[]) => void;
  className: string;
  /** Visual column count, used to keep trailing droppable cells aligned. */
  columns?: number;
  renderTile: (key: string, sortable: SortableTileState) => React.ReactNode;
}) {
  // Hold-to-activate on both input types; small movement before the hold
  // cancels (so the panel still scrolls / a quick tap still clicks).
  const sensors = useSensors(
    useSensor(MouseSensor, {
      activationConstraint: { delay: HOLD_MS, tolerance: HOLD_TOLERANCE_PX },
    }),
    useSensor(TouchSensor, {
      activationConstraint: { delay: HOLD_MS, tolerance: HOLD_TOLERANCE_PX },
    }),
  );

  const recentDragRef = useRef(false);
  const suppressClick = useCallback((e: React.MouseEvent) => {
    if (recentDragRef.current) {
      e.preventDefault();
      e.stopPropagation();
      recentDragRef.current = false;
    }
  }, []);

  const onDragStart = useCallback(() => {
    recentDragRef.current = true;
    try {
      navigator.vibrate?.(10);
    } catch {
      /* no haptics */
    }
  }, []);

  // The suppression flag must not outlive the gesture: touch drops don't
  // always fire a trailing click, and a cancelled drag fires none — a stale
  // flag would silently eat the user's next tap.
  const armClickSuppressionReset = useCallback(() => {
    setTimeout(() => {
      recentDragRef.current = false;
    }, 350);
  }, []);

  const onDragEnd = useCallback(
    (e: DragEndEvent) => {
      armClickSuppressionReset();
      const { active, over } = e;
      if (!over) return;
      const key = String(active.id);
      const overId = String(over.id);
      if (key === overId) return;

      let next: string[];
      if (overId.startsWith(GAP_ID_PREFIX)) {
        next = dropOnGap(seq, key, parseInt(overId.slice(GAP_ID_PREFIX.length), 10));
      } else if (overId.startsWith(PAD_ID_PREFIX)) {
        next = dropOnPad(seq, key, parseInt(overId.slice(PAD_ID_PREFIX.length), 10));
      } else {
        next = moveTile(seq, key, overId);
      }
      if (JSON.stringify(next) !== JSON.stringify(seq)) onCommit(next);
    },
    [seq, onCommit, armClickSuppressionReset],
  );

  // Trailing pads fill the final row to the active desktop/mobile column count.
  const padCount = (columns - (seq.length % columns)) % columns;
  const tileKeys = seq.filter((k) => k !== GAP);

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={pointerFirstCollision}
      // No auto-scroll: the grid fits the panel, and autoScroll was nudging
      // ancestor scroll containers sideways mid-drag (the "empty 2nd page").
      autoScroll={false}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragCancel={armClickSuppressionReset}
    >
      <SortableContext items={tileKeys} strategy={rectSortingStrategy}>
        <div className={className}>
          {seq.map((k, i) =>
            k === GAP ? (
              <EmptyCell key={`${GAP_ID_PREFIX}${i}__`} id={`${GAP_ID_PREFIX}${i}__`} />
            ) : (
              <SortableTile key={k} id={k} suppressClick={suppressClick} renderTile={renderTile} />
            ),
          )}
          {Array.from({ length: padCount }, (_, p) => (
            <EmptyCell key={`${PAD_ID_PREFIX}${p}__`} id={`${PAD_ID_PREFIX}${p}__`} />
          ))}
        </div>
      </SortableContext>
    </DndContext>
  );
}
