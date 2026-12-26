/**
 * TASK-1380: the focus chip in the task popup's header. Pure state, so the
 * popup and its tests agree on what each task shows.
 */

import { clearsFocus, type FocusOp } from "@/lib/taskFocus";

/** The popup header's chip shape (TaskFocusChip, TaskArchiveChip). */
export const CHIP = "touch-hit inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-medium";

export type FocusChipState =
  /** Finished work, or an unfocused task the viewer can't change: no chip. */
  | { kind: "none" }
  /** An open, unfocused task: a "Focus" chip that opens the focus list to place it. */
  | { kind: "focus" }
  /** A focused task: "Focus #rank", opening the focus list when editable. */
  | { kind: "rank"; rank: number; menu: boolean };

export function focusChipState(status: string, focusRank: number | null | undefined, editable: boolean): FocusChipState {
  if (clearsFocus(status)) return { kind: "none" };
  if (focusRank == null) return editable ? { kind: "focus" } : { kind: "none" };
  return { kind: "rank", rank: focusRank, menu: editable };
}

/**
 * The task's focus rank to show while a focus PATCH is in flight. `fromGrid` is
 * the rank the board's optimistic placement gave it (undefined when the board
 * isn't loaded). Without the board only top and unfocus are knowable; anything
 * else keeps the current rank until the server answers.
 */
export function optimisticFocusRank(fromGrid: number | null | undefined, current: number | null, op: FocusOp): number | null {
  if (fromGrid !== undefined) return fromGrid;
  if (!op.on) return null;
  return op.placement === "top" ? 1 : current;
}

/**
 * TASK-1529: the focus list popover. The list shows the whole focus order with
 * the open task in place; the gaps between rows are where it can go. A gap is
 * numbered in the order without the open task (`slot` 0..n), so each place
 * appears once whether or not the task is focused now.
 */

/** The focus op that puts `taskId` at `slot` of the order without it, anchored to a neighbour; null when it would not move. */
export function focusOpForSlot(order: readonly string[], taskId: string, slot: number): FocusOp | null {
  const rest = order.filter((id) => id !== taskId);
  if (slot < 0 || slot > rest.length) return null;
  const at = order.indexOf(taskId);
  if (at >= 0 && at === slot) return null;
  if (rest.length === 0) return { on: true };
  return slot === 0
    ? { on: true, placement: "before", anchorId: rest[0] }
    : { on: true, placement: "after", anchorId: rest[slot - 1] };
}

/**
 * The popover's rows in display order: the focus order, plus the open task at
 * the end when it is unfocused (`pending`, shown as where Focus would put it
 * by default). `slotBefore` is the gap above each row, or null where moving
 * there would change nothing (the gaps next to the open task).
 */
export interface FocusListEntry {
  id: string;
  current: boolean;
  slotBefore: number | null;
}

export function focusListEntries(order: readonly string[], taskId: string): { entries: FocusListEntry[]; slotAfterLast: number | null } {
  const at = order.indexOf(taskId);
  const entries = order.map((id, i) => {
    const slot = at >= 0 && i > at ? i - 1 : i;
    const beside = at >= 0 && (i === at || i === at + 1);
    return { id, current: id === taskId, slotBefore: beside ? null : slot };
  });
  const restLength = order.length - (at >= 0 ? 1 : 0);
  return { entries, slotAfterLast: at >= 0 && at === order.length - 1 ? null : restLength };
}

/** One step up or down from the task's place (Alt+Arrow on its row); null at an end or when unfocused. */
export function focusStep(order: readonly string[], taskId: string, delta: -1 | 1): FocusOp | null {
  const at = order.indexOf(taskId);
  if (at < 0) return null;
  return focusOpForSlot(order, taskId, at + delta);
}
