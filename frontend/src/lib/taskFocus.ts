/**
 * TASK-1380: task focus, the hand-ordered list of work to get done next.
 * focusRank (lower = sooner; null = unfocused) and focusedAt live on
 * AgentTask. Shared by the Hono server, which applies every focus write under
 * one lock, and the board, which applies the same placement optimistically.
 */

import { ARCHIVABLE_STATUSES } from "./taskArchive";

/** Statuses that clear focus: the finished ones and DELETED. Every task write applies this (server/lib/taskWrites/rows.ts). */
export const FOCUS_CLEARING_STATUSES = [...ARCHIVABLE_STATUSES, "DELETED"] as const;

export function clearsFocus(status: unknown): boolean {
  return (FOCUS_CLEARING_STATUSES as readonly unknown[]).includes(status);
}

export const FOCUS_PLACEMENTS = ["top", "bottom", "before", "after"] as const;
export type FocusPlacement = (typeof FOCUS_PLACEMENTS)[number];

/**
 * A focus change. `on` without a placement focuses an unfocused task at the
 * bottom and leaves a focused one where it is. before/after need an anchor:
 * another focused task.
 */
export type FocusOp =
  | { on: false }
  | { on: true; placement?: FocusPlacement; anchorId?: string };

export type FocusParseResult = { ok: true; value: FocusOp } | { ok: false; error: string };

/** Validate the PATCH `focus` field (request shape only; state is checked under the lock). */
export function parseFocusInput(value: unknown): FocusParseResult {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, error: "focus must be an object: {on, placement?, anchorId?}" };
  }
  const { on, placement, anchorId, ...rest } = value as Record<string, unknown>;
  if (Object.keys(rest).length > 0) {
    return { ok: false, error: `focus has unknown fields: ${Object.keys(rest).join(", ")}` };
  }
  if (typeof on !== "boolean") return { ok: false, error: "focus.on must be true or false" };
  if (!on) {
    if (placement !== undefined || anchorId !== undefined) {
      return { ok: false, error: "focus.placement and focus.anchorId apply only when focus.on is true" };
    }
    return { ok: true, value: { on: false } };
  }
  if (placement !== undefined && !(FOCUS_PLACEMENTS as readonly unknown[]).includes(placement)) {
    return { ok: false, error: `focus.placement must be one of ${FOCUS_PLACEMENTS.join(", ")}` };
  }
  const relative = placement === "before" || placement === "after";
  if (anchorId !== undefined && (typeof anchorId !== "string" || !anchorId.trim())) {
    return { ok: false, error: "focus.anchorId must be a task id or TASK-N" };
  }
  if (relative && anchorId === undefined) {
    return { ok: false, error: `focus.placement "${placement}" needs focus.anchorId` };
  }
  if (!relative && anchorId !== undefined) {
    return { ok: false, error: "focus.anchorId needs focus.placement \"before\" or \"after\"" };
  }
  return {
    ok: true,
    value: {
      on: true,
      ...(placement !== undefined && { placement: placement as FocusPlacement }),
      ...(anchorId !== undefined && { anchorId: (anchorId as string).trim() }),
    },
  };
}

/**
 * The focused order after applying `op` to `taskId`, given the current focused
 * order (ids, highest focus first). Returns null when the anchor is not in the
 * order. Tasks the op does not move keep their relative order.
 */
export function placeFocused(order: readonly string[], taskId: string, op: FocusOp): string[] | null {
  const rest = order.filter((id) => id !== taskId);
  if (!op.on) return rest;
  switch (op.placement) {
    case undefined:
      return order.includes(taskId) ? [...order] : [...rest, taskId];
    case "top":
      return [taskId, ...rest];
    case "bottom":
      return [...rest, taskId];
    default: {
      const at = op.anchorId === undefined ? -1 : rest.indexOf(op.anchorId);
      if (at < 0) return null;
      const next = [...rest];
      next.splice(op.placement === "before" ? at : at + 1, 0, taskId);
      return next;
    }
  }
}
