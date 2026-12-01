import { APPROVAL_SNAPSHOT_GRACE_MS, useChatStore, type PendingApproval } from "../chat/useChatStore";
import { hydrateApprovalRows, type ApprovalApiRow } from "../chat/approvalHost";
import { approvalGeneration, mayApplyApprovalSnapshot } from "../chat/approvalHydrationGuard";
import { fetchPendingApprovals } from "../chat/attentionQueueFetch";
import { groupRowsByBot } from "../(app)/(dashboard)/homeAttentionRows";
import { reportStaleApprovalsCleared } from "./staleApprovalReport";

/** Margin past an ID's grace boundary so its recheck lands after the store would drop it. */
export const GRACE_RECHECK_MARGIN_MS = 250;
/** Recheck cadence for an omitted ID already past grace (the snapshot that saw it was discarded). */
export const STALE_RECHECK_MS = 5_000;
/** Fetch-failure backoff while a known mismatch is outstanding: 5s doubling to 60s, uncapped count. */
export const ERROR_BACKOFF_INITIAL_MS = 5_000;
export const ERROR_BACKOFF_MAX_MS = 60_000;

type Bucket = Readonly<Record<string, PendingApproval>> | undefined;

/** What started a load (TASK-1672). "recheck" is the loader's own convergence timer. */
export type ApprovalHydrationTrigger = "initial" | "connect" | "pageshow" | "online" | "focus" | "visibility" | "open" | "recheck";

/** An ID the client still held as pending that a server snapshot removed: its live resolve was missed. */
export interface StaleApprovalCleared {
  botId: string;
  requestId: string;
  heldMs: number;
  trigger: ApprovalHydrationTrigger;
}

/**
 * Per-ID convergence due time for one bot's bucket against the server snapshot.
 *
 * Every ID the store still holds but the server omitted gets its own due time:
 * inside grace → just after its grace lapses; past grace → STALE_RECHECK_MS
 * (only possible when the race guard discarded the snapshot). The bucket's due
 * is the minimum over IDs, so no ID can starve another. Null = converged.
 */
export function convergenceDelay(
  bucket: Bucket,
  serverIds: ReadonlySet<string>,
  now: number,
  graceMs = APPROVAL_SNAPSHOT_GRACE_MS,
): number | null {
  let best: number | null = null;
  for (const [id, approval] of Object.entries(bucket ?? {})) {
    if (serverIds.has(id)) continue;
    const age = now - (approval.receivedAt ?? 0);
    const due = age < graceMs ? graceMs - age + GRACE_RECHECK_MARGIN_MS : STALE_RECHECK_MS;
    if (best === null || due < best) best = due;
  }
  return best;
}

export interface CrossBotApprovalsSyncDeps {
  fetchRows?: (botIds: readonly string[]) => Promise<ApprovalApiRow[]>;
  apply?: (botId: string, rows: ApprovalApiRow[]) => void;
  now?: () => number;
  isHidden?: () => boolean;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  onStaleCleared?: (cleared: StaleApprovalCleared[]) => void;
}

const documentHidden = () => typeof document !== "undefined" && document.visibilityState === "hidden";

/**
 * Snapshot loader behind useCrossBotApprovalsHydration (TASK-1363).
 *
 * Callers trigger `load()` on real signals. The only self-scheduled work is
 * convergence-bounded recovery: after each load, if any ID is still held
 * locally but omitted by the server, ONE timer is armed at the earliest per-ID
 * due time (see convergenceDelay). Once local state matches the snapshot
 * nothing is scheduled, so a converged tab never polls. Never armed or fired
 * while the document is hidden; the caller's visibility signal resumes it.
 * Snapshot race guards (generation + reference) are applied per bot.
 *
 * A failed fetch keeps recovery alive only if a mismatch is already known: the
 * omitted IDs from the last successful load are retained, and while any is
 * still held locally the loader retries with exponential backoff (5s → 60s,
 * no count cap; reset on the next success). A failure with no known mismatch
 * (e.g. the first-ever fetch) schedules nothing.
 */
export function createCrossBotApprovalsSync(botIds: readonly string[], deps: CrossBotApprovalsSyncDeps = {}) {
  const fetchRows = deps.fetchRows ?? fetchPendingApprovals;
  const apply = deps.apply ?? hydrateApprovalRows;
  const now = deps.now ?? Date.now;
  const isHidden = deps.isHidden ?? documentHidden;
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const onStaleCleared = deps.onStaleCleared ?? reportStaleApprovalsCleared;

  let disposed = false;
  let inFlight = false;
  let rerun = false;
  let timer: unknown = null;
  /** Per bot: IDs still held locally that the last successful snapshot omitted. */
  let knownOmitted = new Map<string, ReadonlySet<string>>();
  let errorBackoff = ERROR_BACKOFF_INITIAL_MS;

  const knownMismatchHeld = () => {
    const byBot = useChatStore.getState().pendingApprovalsByBot;
    for (const [botId, ids] of knownOmitted) {
      for (const id of ids) if (byBot[botId]?.[id]) return true;
    }
    return false;
  };

  const cancelTimer = () => {
    if (timer !== null) clearTimer(timer);
    timer = null;
  };

  let rerunTrigger: ApprovalHydrationTrigger = "recheck";

  const load = async (trigger: ApprovalHydrationTrigger = "initial"): Promise<void> => {
    if (disposed) return;
    if (inFlight) { rerun = true; rerunTrigger = trigger; return; }
    inFlight = true;
    cancelTimer();
    const state = useChatStore.getState();
    const snapshots = new Map(botIds.map((id) => [id, {
      generation: approvalGeneration(id),
      before: state.pendingApprovalsByBot[id],
    }]));
    let nextDelay: number | null = null;
    try {
      const rows = await fetchRows(botIds);
      if (disposed) return;
      const groups = groupRowsByBot(rows, botIds);
      const omitted = new Map<string, ReadonlySet<string>>();
      const cleared: StaleApprovalCleared[] = [];
      for (const botId of botIds) {
        const snapshot = snapshots.get(botId)!;
        const group = groups.get(botId)!;
        const current = useChatStore.getState().pendingApprovalsByBot[botId];
        if (mayApplyApprovalSnapshot(botId, snapshot.generation, snapshot.before, current)) {
          apply(botId, group);
          const after = useChatStore.getState().pendingApprovalsByBot[botId] ?? {};
          for (const [id, held] of Object.entries(current ?? {})) {
            if (!after[id]) cleared.push({ botId, requestId: id, heldMs: Math.max(0, now() - (held.receivedAt ?? now())), trigger });
          }
        }
        const bucket = useChatStore.getState().pendingApprovalsByBot[botId];
        const serverIds = new Set(group.map((row) => row.id));
        const held = Object.keys(bucket ?? {}).filter((id) => !serverIds.has(id));
        if (held.length) omitted.set(botId, new Set(held));
        const due = convergenceDelay(bucket, serverIds, now());
        if (due !== null && (nextDelay === null || due < nextDelay)) nextDelay = due;
      }
      knownOmitted = omitted;
      errorBackoff = ERROR_BACKOFF_INITIAL_MS;
      if (cleared.length) {
        try { onStaleCleared(cleared); } catch { /* reporting is best-effort */ }
      }
    } catch {
      // Recover only a known mismatch; otherwise wait for the next real signal.
      if (!disposed && knownMismatchHeld()) {
        nextDelay = errorBackoff;
        errorBackoff = Math.min(errorBackoff * 2, ERROR_BACKOFF_MAX_MS);
      }
    } finally {
      inFlight = false;
      if (rerun && !disposed) {
        rerun = false; // the rerun recomputes the schedule from a fresh snapshot
        const next = rerunTrigger;
        rerunTrigger = "recheck";
        void load(next);
      } else if (nextDelay !== null && !disposed && !isHidden()) {
        timer = setTimer(() => {
          timer = null;
          // Skip if hidden (visibility resumes) or the mismatch already resolved live.
          if (!isHidden() && knownMismatchHeld()) void load("recheck");
        }, nextDelay);
      }
    }
  };

  return {
    load,
    dispose: () => { disposed = true; cancelTimer(); },
  };
}
