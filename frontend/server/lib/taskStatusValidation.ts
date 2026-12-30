import type { $Enums } from "@prisma/client";
import { isArchivable } from "@/lib/taskArchive";
import { clearsFocus } from "@/lib/taskFocus";
import { parseCheckLinks, readCheckLinks, type CheckLink } from "@/lib/taskCheckLinks";
import { TASK_STATUSES, TASK_WAITING_ON, type TaskPriority, type TaskStatus, type TaskWaitingOn } from "@/lib/taskStatuses";
import type { Actor } from "./agentActivity";
import { normalizeStatus } from "./statusValidation";

export { TASK_STATUSES, type TaskStatus };

// Fail the typecheck if Prisma's enums and the shared lists drift apart.
type SameMembers<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const TASK_STATUSES_MATCH_SCHEMA: SameMembers<TaskStatus, $Enums.TaskStatus> = true;
void TASK_STATUSES_MATCH_SCHEMA;
const TASK_WAITING_ON_MATCH_SCHEMA: SameMembers<TaskWaitingOn, $Enums.TaskWaitingOn> = true;
void TASK_WAITING_ON_MATCH_SCHEMA;
const TASK_PRIORITIES_MATCH_SCHEMA: SameMembers<TaskPriority, $Enums.TaskPriority> = true;
void TASK_PRIORITIES_MATCH_SCHEMA;

export function normalizeTaskStatus(value: unknown, field = "status") {
  return normalizeStatus(value, TASK_STATUSES, field);
}

// ── WAITING (TASK-2115) ────────────────────────────────────────────────────
export const WAITING_REASON_MAX = 2000;

export type WaitingResult =
  | { ok: true; waitingOn: TaskWaitingOn | null | undefined; waitingReason: string | null | undefined; waitingSince: Date | null | undefined }
  | { ok: false; error: string };

/**
 * The waiting columns a write must store, given the row's status before it and
 * the status it asks for. Same shape as resolveBlockedReason: entering WAITING
 * needs a kind and a reason and stamps waitingSince; staying may update either;
 * the fields are rejected outside WAITING and cleared on exit.
 */
export function resolveWaiting(
  currentStatus: string,
  nextStatus: string | undefined,
  rawOn: unknown,
  rawReason: unknown,
  now: Date = new Date(),
): WaitingResult {
  const target = nextStatus ?? currentStatus;
  const given = (v: unknown) => v !== undefined && v !== null;
  if (target !== "WAITING") {
    if (given(rawOn) || given(rawReason)) {
      return { ok: false, error: "waitingOn and waitingReason are only allowed when status is WAITING" };
    }
    const leaving = currentStatus === "WAITING";
    return leaving
      ? { ok: true, waitingOn: null, waitingReason: null, waitingSince: null }
      : { ok: true, waitingOn: undefined, waitingReason: undefined, waitingSince: undefined };
  }
  const entering = currentStatus !== "WAITING";
  let waitingOn: TaskWaitingOn | undefined;
  if (rawOn !== undefined || entering) {
    const on = typeof rawOn === "string" ? rawOn.trim().toUpperCase() : "";
    if (!(TASK_WAITING_ON as readonly string[]).includes(on)) {
      return { ok: false, error: `waitingOn is required for WAITING: one of ${TASK_WAITING_ON.join(", ")}` };
    }
    waitingOn = on as TaskWaitingOn;
  }
  let waitingReason: string | undefined;
  if (rawReason !== undefined || entering) {
    const reason = typeof rawReason === "string" ? rawReason.trim() : "";
    if (!reason) {
      return { ok: false, error: "waitingReason is required for WAITING: say what releases it, e.g. \"claude-code-bridge restart\"" };
    }
    if (reason.length > WAITING_REASON_MAX) {
      return { ok: false, error: `waitingReason must be at most ${WAITING_REASON_MAX} characters` };
    }
    waitingReason = reason;
  }
  return { ok: true, waitingOn, waitingReason, waitingSince: entering ? now : undefined };
}

// ── BLOCKED (TASK-1368) ────────────────────────────────────────────────────
// BLOCKED is open work that only the operator can unblock. Invariant: blockedReason
// is non-null exactly while status is BLOCKED. Entry goes through
// resolveStatusEntry (task create and PATCH, taskWrites/); every exit, from
// any writer, goes through clearBlockedReasonOnExit (applyTaskStatusInvariants,
// applied to each task row write in taskWrites/rows.ts).

export const BLOCKED_REASON_MAX = 2000;

export type BlockedReasonResult =
  | { ok: true; blockedReason: string | null | undefined }
  | { ok: false; error: string };

/**
 * The blockedReason a write must store, given the row's status before it and
 * the status it asks for (undefined = unchanged). `undefined` in the result
 * means "leave the column alone".
 */
export function resolveBlockedReason(
  currentStatus: string,
  nextStatus: string | undefined,
  rawReason: unknown,
): BlockedReasonResult {
  const target = nextStatus ?? currentStatus;
  if (target !== "BLOCKED") {
    if (rawReason !== undefined && rawReason !== null) {
      return { ok: false, error: "blockedReason is only allowed when status is BLOCKED" };
    }
    return { ok: true, blockedReason: currentStatus === "BLOCKED" ? null : undefined };
  }
  const entering = currentStatus !== "BLOCKED";
  if (rawReason === undefined && !entering) return { ok: true, blockedReason: undefined };
  const reason = typeof rawReason === "string" ? rawReason.trim() : "";
  if (!reason) {
    return {
      ok: false,
      error: "blockedReason is required for BLOCKED: say what is needed to unblock it",
    };
  }
  if (reason.length > BLOCKED_REASON_MAX) {
    return { ok: false, error: `blockedReason must be at most ${BLOCKED_REASON_MAX} characters` };
  }
  return { ok: true, blockedReason: reason };
}

// ── Owner of started work (TASK-4591) ──────────────────────────────────────
// QUEUED and REFINED are not started: bots file unassigned cards on purpose.
const STARTED_STATUSES = new Set(["PLANNING", "IN_PROGRESS", "WAITING", "REVIEW", "NEEDS_USER"]);

/**
 * The bot that owns a card nobody owns once this write puts it in a started
 * status: the bot making the write. Undefined when the write names an owner
 * (null = explicitly none), a person makes it, or the status isn't started.
 */
export function startingBot(actor: Actor, status: string | undefined, agentBotId: string | null | undefined): string | undefined {
  if (agentBotId !== undefined || actor.actorType !== "bot" || !actor.actorId) return undefined;
  return status && STARTED_STATUSES.has(status) ? actor.actorId : undefined;
}

// ── Status entry rules ─────────────────────────────────────────────────────
// What a status requires when a write leaves a task in it, decided by one
// function for every create and PATCH: the route's fast 400 check and the
// task write handler's re-check under the row lock. A new per-status rule
// (a field a status requires on entry) is a new member of StatusEntryInput
// and StatusEntryFields, checked here.

/** The raw request fields a status entry rule reads (undefined = not provided). */
export interface StatusEntryInput {
  blockedReason?: unknown;
  /** TASK-2115: WAITING's kind and release condition. */
  waitingOn?: unknown;
  waitingReason?: unknown;
  /** TASK-1422: the request's checkLinks (replace semantics). */
  checkLinks?: unknown;
  /** The row's stored checkLinks, which satisfy NEEDS_USER when the request sends none. */
  currentCheckLinks?: unknown;
  /** Whether NEEDS_USER needs check links for this writer: bots and automation, not a person moving a card. */
  requireCheckLinks?: boolean;
}

/** The columns a status entry rule stores; undefined = leave the column alone. */
export interface StatusEntryFields {
  blockedReason?: string | null;
  waitingOn?: TaskWaitingOn | null;
  waitingReason?: string | null;
  waitingSince?: Date | null;
  checkLinks?: CheckLink[];
}

export type StatusEntryResult = { ok: true; fields: StatusEntryFields } | { ok: false; error: string };

/** The status-required columns a write must store, given the row's status before it and the status it asks for (undefined = unchanged). */
export function resolveStatusEntry(
  currentStatus: string,
  nextStatus: string | undefined,
  input: StatusEntryInput,
): StatusEntryResult {
  const blocked = resolveBlockedReason(currentStatus, nextStatus, input.blockedReason);
  if (!blocked.ok) return blocked;
  const waiting = resolveWaiting(currentStatus, nextStatus, input.waitingOn, input.waitingReason);
  if (!waiting.ok) return waiting;
  const links = resolveCheckLinks(currentStatus, nextStatus, input);
  if (!links.ok) return links;
  return {
    ok: true,
    fields: {
      ...(blocked.blockedReason !== undefined && { blockedReason: blocked.blockedReason }),
      ...(waiting.waitingOn !== undefined && { waitingOn: waiting.waitingOn }),
      ...(waiting.waitingReason !== undefined && { waitingReason: waiting.waitingReason }),
      ...(waiting.waitingSince !== undefined && { waitingSince: waiting.waitingSince }),
      ...(links.checkLinks !== undefined && { checkLinks: links.checkLinks }),
    },
  };
}

// ── NEEDS_USER (TASK-1422, TASK-4685) ──────────────────────────────────────
// NEEDS_USER is the operator's queue of things only they can do, so a bot
// entering it says where: at least one check link. Any status may carry links;
// leaving NEEDS_USER keeps them as history. While a task is in it a bot cannot empty
// them. A person moving a card is not held to it (requireCheckLinks false).

type CheckLinksEntry = { ok: true; checkLinks: CheckLink[] | undefined } | { ok: false; error: string };

function resolveCheckLinks(currentStatus: string, nextStatus: string | undefined, input: StatusEntryInput): CheckLinksEntry {
  let provided: CheckLink[] | undefined;
  if (input.checkLinks !== undefined) {
    const parsed = parseCheckLinks(input.checkLinks);
    if (!parsed.ok) return parsed;
    provided = parsed.links;
  }
  const target = nextStatus ?? currentStatus;
  const entering = target === "NEEDS_USER" && currentStatus !== "NEEDS_USER";
  const emptying = target === "NEEDS_USER" && provided !== undefined;
  if (input.requireCheckLinks && (entering || emptying)) {
    const effective = provided ?? readCheckLinks(input.currentCheckLinks);
    if (effective.length === 0) {
      return {
        ok: false,
        error: "checkLinks is required for NEEDS_USER: list the pages to open, each as {label, path, steps}, "
          + "with plain-language steps saying what the user must do or decide",
      };
    }
  }
  return { ok: true, checkLinks: provided };
}

function statusValue(status: unknown): unknown {
  return status && typeof status === "object" && "set" in status ? (status as { set: unknown }).set : status;
}

/**
 * Prisma write data with the BLOCKED exit applied: a write that sets status to
 * anything but BLOCKED also clears blockedReason. Other data passes through.
 */
export function clearBlockedReasonOnExit<T>(data: T): T {
  if (!data || typeof data !== "object" || !("status" in data)) return data;
  const status = statusValue((data as { status?: unknown }).status);
  if (status === undefined || status === "BLOCKED") return data;
  return { ...data, blockedReason: null };
}

/**
 * TASK-1380: Prisma write data with the focus exit applied: a write that sets
 * a focus-clearing status (COMPLETED, FAILED, CANCELLED, DELETED) also clears
 * focusRank and focusedAt, so no finished task stays in the focus order.
 */
export function clearFocusOnFinish<T>(data: T): T {
  if (!data || typeof data !== "object" || !("status" in data)) return data;
  if (!clearsFocus(statusValue((data as { status?: unknown }).status))) return data;
  return { ...data, focusRank: null, focusedAt: null };
}

/**
 * TASK-1380: Prisma write data with the archive exit applied: a write that
 * sets a status that cannot be archived (anything but COMPLETED, FAILED,
 * CANCELLED) also clears archivedAt, so reopening a task unarchives it.
 */
export function clearArchiveOnReopen<T>(data: T): T {
  if (!data || typeof data !== "object" || !("status" in data)) return data;
  const status = statusValue((data as { status?: unknown }).status);
  if (status === undefined || isArchivable(status)) return data;
  return { ...data, archivedAt: null };
}

/**
 * TASK-2115: Prisma write data with the WAITING exit applied: a write that
 * sets status to anything but WAITING also clears the waiting columns.
 */
export function clearWaitingOnExit<T>(data: T): T {
  if (!data || typeof data !== "object" || !("status" in data)) return data;
  const status = statusValue((data as { status?: unknown }).status);
  if (status === undefined || status === "WAITING") return data;
  return { ...data, waitingOn: null, waitingReason: null, waitingSince: null };
}

/** Every status-driven column rule, applied to each task row write (taskWrites/rows.ts). */
export function applyTaskStatusInvariants<T>(data: T): T {
  return clearArchiveOnReopen(clearFocusOnFinish(clearWaitingOnExit(clearBlockedReasonOnExit(data))));
}
