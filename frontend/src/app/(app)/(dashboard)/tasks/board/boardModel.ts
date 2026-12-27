// The board page's own model, on top of the shared lane rules in
// lib/taskBoard (TASK-1460: the page and GET /api/tasks/board import the same
// rules). What stays here is the UI's: each lane's look, the drawers' notes,
// which columns are hidden by default, and what a drop or an archive click
// changes. No React, so it is unit-tested directly (boardModel.test.ts).

import type { LucideIcon } from "lucide-react";
import type { TaskStatus } from "@/app/tasks/api";
import type { TaskWaitingOn } from "@/lib/taskStatuses";
import { STATUS_META } from "@/app/tasks/taskStatus";
import { clearsFocus, placeFocused, type FocusOp } from "@/lib/taskFocus";
import { isArchivable, isArchived } from "@/lib/taskArchive";
import { focusOrder, isFocused, type BoardLane, type BoardRow, type BoardView, type ColumnSlice } from "@/lib/taskBoard";
import type { AllTasksRow } from "../_components/useTasksGrid";

/** A lane's icon and icon color class: its drop status's (STATUS_META). */
export function laneLook(l: BoardLane): { icon: LucideIcon; color: string } {
  const { icon, color } = STATUS_META[l.drop];
  return { icon, color };
}

/** Each drawer's header note, shut and open, by lane id (lib/taskBoard BOARD_DRAWERS). */
export const DRAWER_HINTS: Record<string, { shut: string; open: string }> = {
  backlog: { shut: "Not focused", open: "Focus or drag up" },
  archived: { shut: "Show", open: "Hidden from Done" },
};

/** Lanes hidden until the user turns them on, per view. */
export const DEFAULT_HIDDEN_LANES: Record<BoardView, readonly string[]> = {
  kanban: [],
  status: ["CANCELLED"],
};

/** What a card's archive button in lane `l` sets `archived` to: undefined = the lane has no button. */
export function archiveToggle(l: BoardLane): boolean | undefined {
  return l.archived === undefined ? undefined : !l.archived;
}

/** Where a card lands among a focused lane's cards: next to `anchorId`. */
export interface DropSlot {
  placement: "before" | "after";
  anchorId: string;
}

/**
 * The slot for `task` beside a card that may not be in focus. To do shows
 * unfocused cards under the focused ones, and those have no place in the order
 * to land next to, so such a drop goes after the last focused card (none: the
 * bottom). A card dropped on itself keeps its slot, which moves nothing.
 */
export function focusSlot(slot: DropSlot | null, taskId: string, order: readonly string[]): DropSlot | null {
  if (!slot || slot.anchorId === taskId || order.includes(slot.anchorId)) return slot;
  const last = order.at(-1);
  return last ? { placement: "after", anchorId: last } : null;
}

/** What a move changes: a status, a focus change, an archive change, or several in one PATCH. */
export interface MoveIntent {
  status?: TaskStatus;
  focus?: FocusOp;
  archived?: boolean;
}

/**
 * What dropping `task` on `target` changes, or null when nothing would.
 * Status: the lane's drop status, unless the task's status already belongs
 * there. Focus: a "focused" lane places the task at `slot` (the visible card
 * it was dropped next to; none = the bottom of the order), an "unfocused"
 * lane unfocuses it; other lanes leave focus alone. Archive: a lane narrowed
 * by archive sets it (Done unarchives, the Archived drawer archives); other
 * lanes leave it to the status (reopening unarchives). `order` is the global
 * focus order (focusOrder), used to drop a reorder that moves nothing.
 */
export function dropIntent(
  target: BoardLane,
  task: AllTasksRow,
  order: readonly string[],
  slot: DropSlot | null = null,
): MoveIntent | null {
  const status = target.statuses.includes(task.status) ? undefined : target.drop;
  let focus: FocusOp | undefined;
  if (target.focus === "unfocused" && isFocused(task)) focus = { on: false };
  if (target.focus === "focused" && slot?.anchorId !== task.id) {
    const op: FocusOp = slot ? { on: true, ...slot } : { on: true, placement: "bottom" };
    // Dropped onto its own lane's empty space with nothing to anchor to: it stays put.
    const stays = isFocused(task) && (!slot || sameOrder(placeFocused(order, task.id, op), order));
    if (!stays) focus = op;
  }
  const archived = target.archived !== undefined && target.archived !== isArchived(task) ? target.archived : undefined;
  return status || focus || archived !== undefined
    ? { ...(status && { status }), ...(focus && { focus }), ...(archived !== undefined && { archived }) }
    : null;
}

function sameOrder(a: readonly string[] | null, b: readonly string[]): boolean {
  return !!a && a.length === b.length && a.every((id, i) => id === b[i]);
}

/**
 * Whether the user may turn lane `id` off. At least one lane that renders even
 * when empty must stay on: a when-not-empty lane does not count, or hiding
 * everything but an empty one would leave a blank board.
 */
export function canHideLane(lanes: readonly BoardLane[], hidden: ReadonlySet<string>, id: string): boolean {
  return lanes.some((l) => l.id !== id && !hidden.has(l.id) && !l.whenNotEmpty);
}

/**
 * The grid rows after a board move, for the optimistic update while the PATCH
 * is in flight: the server's result, computed the same way. A status change
 * touches the task at `at` (ISO) and carries blockedReason exactly while
 * BLOCKED (TASK-1368). A focus change applies placeFocused, the server's own
 * placement, to the global order and re-ranks it 1..n; it does not touch
 * updatedAt. A status that clears focus unfocuses the task. Archiving keeps
 * the first archivedAt and does not touch updatedAt either; a status that
 * cannot be archived unarchives the task. Same array when nothing changes.
 */
export function applyMove(
  rows: readonly AllTasksRow[],
  id: string,
  intent: MoveIntent,
  at: string,
  blockedReason?: string,
): readonly AllTasksRow[] {
  const i = rows.findIndex((t) => t.id === id);
  if (i < 0) return rows;
  let next = rows;
  const task = rows[i];
  const status = intent.status ?? task.status;
  const fields = movedFields(task, intent, at, { blockedReason });
  if (fields) {
    const moved = rows.slice();
    moved[i] = { ...task, ...fields };
    next = moved;
  }
  const op: FocusOp | undefined = clearsFocus(status) ? (isFocused(task) ? { on: false } : undefined) : intent.focus;
  const placed = op ? placeFocused(focusOrder(next), id, op) : null;
  return placed ? rerank(next, placed, at) : next;
}

/**
 * What a move changes on the task itself, null when nothing: the status with
 * its time and reasons (BLOCKED and WAITING carry theirs only while in them),
 * and archivedAt.
 */
export function movedFields(
  task: { status: TaskStatus; archivedAt?: string | null },
  intent: MoveIntent,
  at: string,
  reasons: { blockedReason?: string | null; waitingOn?: TaskWaitingOn | null; waitingReason?: string | null } = {},
) {
  const status = intent.status ?? task.status;
  const archivedAt = movedArchivedAt(task, status, intent.archived, at);
  const moves = status !== task.status;
  if (!moves && archivedAt === (task.archivedAt ?? null)) return null;
  const waiting = status === "WAITING";
  return {
    archivedAt,
    ...(moves && {
      status, updatedAt: at, statusSince: at,
      blockedReason: status === "BLOCKED" ? reasons.blockedReason ?? null : null,
      waitingOn: waiting ? reasons.waitingOn ?? null : null,
      waitingReason: waiting ? reasons.waitingReason ?? null : null,
      waitingSince: waiting ? at : null,
    }),
  };
}

/**
 * A task's archivedAt after a move to `status` that sets `archived`
 * (undefined = leaves it), the way the server stores it: a status that cannot
 * be archived clears it, and re-archiving keeps the first time.
 */
export function movedArchivedAt(
  task: { archivedAt?: string | null },
  status: TaskStatus,
  archived: boolean | undefined,
  at: string,
): string | null {
  if (!isArchivable(status) || archived === false) return null;
  return archived ? task.archivedAt ?? at : task.archivedAt ?? null;
}

/** `rows` with `order` as focus ranks 1..n and everyone else unfocused. */
function rerank(rows: readonly AllTasksRow[], order: readonly string[], at: string): readonly AllTasksRow[] {
  const rank = new Map(order.map((id, i) => [id, i + 1]));
  let changed = false;
  const next = rows.map((t) => {
    const to = rank.get(t.id) ?? null;
    if (to === (t.focusRank ?? null)) return t;
    changed = true;
    return { ...t, focusRank: to, focusedAt: to === null ? null : t.focusedAt ?? at };
  });
  return changed ? next : rows;
}

/**
 * Open task counts from the columns and drawers the board actually renders.
 * The caller supplies a layout with the bot filter cleared so selecting one
 * bot leaves the other fleet chips in place. The layout already applies lane
 * visibility, search, other filters, and each lane's time-window rule.
 */
export function openTasksByBot<T extends BoardRow>(columns: readonly ColumnSlice<T>[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const column of columns) {
    for (const slice of [column, ...column.drawers]) {
      for (const task of slice.items) {
        if (STATUS_META[task.status].group !== "open" || !task.agentBotId) continue;
        counts.set(task.agentBotId, (counts.get(task.agentBotId) ?? 0) + 1);
      }
    }
  }
  return counts;
}

/**
 * What a column lists. TASK-3015: To do lists the unfocused not-started work
 * (`offFocus`) under its focused cards, so a new task never hides in a shut
 * drawer; that drawer then leaves the footer. `count` is every card listed,
 * for the column's header and its phone tab alike.
 */
export function columnCards<T extends BoardRow>({ lane, items, drawers }: ColumnSlice<T>) {
  const backlog = lane.focus === "focused" ? drawers.find((d) => d.lane.focus === "unfocused") : undefined;
  const offFocus = backlog?.items ?? [];
  return {
    offFocus,
    footerDrawers: offFocus.length > 0 ? drawers.filter((d) => d !== backlog) : drawers,
    count: items.length + offFocus.length,
  };
}

/**
 * TASK-1679: the Archive all confirm. `count` is what it archives (lib/taskBoard
 * archiveAllTargets); `shown` how many of those the lane shows, the rest being
 * older than the time filter, which the action clears too and says so.
 */
export function archiveAllPrompt(count: number, shown: number): string {
  const noun = count === 1 ? "finished task" : "finished tasks";
  const older = count - shown;
  return older > 0
    ? `Archive ${count.toLocaleString()} ${noun}? Includes ${older.toLocaleString()} older than the time filter.`
    : `Archive ${count.toLocaleString()} ${noun}?`;
}

/**
 * TASK-1679: the grid with `ids` archived (archivedAt = `at`, kept if already
 * set) or unarchived (`at` null), for Archive all's optimistic update and its
 * Undo. Rows not named, or that can't be archived, are left as they are.
 */
export function withArchived<T extends Pick<AllTasksRow, "id" | "status" | "archivedAt">>(
  rows: readonly T[],
  ids: ReadonlySet<string>,
  at: string | null,
): T[] {
  return rows.map((t) => {
    if (!ids.has(t.id)) return t;
    if (at === null) return t.archivedAt == null ? t : { ...t, archivedAt: null };
    return isArchivable(t.status) && t.archivedAt == null ? { ...t, archivedAt: at } : t;
  });
}
