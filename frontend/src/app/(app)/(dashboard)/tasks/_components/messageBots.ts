/**
 * "Message bots" (TASK-1431 S5): one message fanned out to several bots via
 * llm-bawt's `POST /v1/inter-bot-deliveries/batch`. This module is the pure
 * request/response contract; the dialog is MessageBotsDialog.tsx.
 */

import { stateTopicsOf } from "@/lib/notifications/liveRefresh";
import { onAppEvent } from "@/lib/appEvents";

export const MESSAGE_BOTS_ENDPOINT ="/api/chat/proxy/v1/inter-bot-deliveries/batch";

export type FanoutMode = "steer_or_idle" | "interrupt" | "when_idle" | "steer_only";

export const FANOUT_MODES: ReadonlyArray<{ value: FanoutMode; label: string; detail: string }> = [
  { value: "steer_or_idle", label: "At next step", detail: "Busy bots read it after the step they're on. Idle bots start right away." },
  { value: "interrupt", label: "Interrupt now", detail: "Tries to stop each busy bot's current step. Some bots read it later. Idle bots start now." },
  { value: "when_idle", label: "When idle", detail: "Queue it; each bot reads it after its current turn." },
  { value: "steer_only", label: "Running only", detail: "Only steer bots mid-turn; idle bots are skipped." },
];

export type FanoutTargets = { kind: "bots"; bots: string[] } | { kind: "all_agents" };

export type FanoutInput = {
  userId: string;
  message: string;
  targets: FanoutTargets;
  mode: FanoutMode;
  /** One per composed message; rotated after a send lands. */
  composeId: string;
};

/**
 * Who the send actually goes to. "Running only" can only steer a bot that is
 * mid-turn, so the dialog sends to the chosen bots it knows are in a turn and
 * lists the rest as skipped instead of asking the server about each one. The
 * server still settles a bot whose turn ended in between as skipped.
 */
export function resolveTargets(input: {
  allAgents: boolean;
  picked: Iterable<string>;
  agentSlugs: ReadonlyArray<string>;
  mode: FanoutMode;
  inTurn: ReadonlySet<string>;
}): { targets: FanoutTargets | null; skipped: string[] } {
  const chosen = input.allAgents ? [...input.agentSlugs] : [...input.picked];
  if (input.mode !== "steer_only") {
    if (input.allAgents) return { targets: { kind: "all_agents" }, skipped: [] };
    return { targets: chosen.length ? { kind: "bots", bots: chosen } : null, skipped: [] };
  }
  const running = chosen.filter((slug) => input.inTurn.has(slug));
  const skipped = chosen.filter((slug) => !input.inTurn.has(slug)).sort();
  return { targets: running.length ? { kind: "bots", bots: running } : null, skipped };
}

/** FNV-1a, 32-bit: a short, stable fingerprint for the idempotency key. */
function fingerprint(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/** The batch body. Only fields the route declares: it forbids unknown ones. */
export function buildFanoutRequest(input: FanoutInput) {
  const userId = input.userId.trim().toLowerCase();
  const message = input.message.trim();
  if (!userId) throw new Error("Select a user first");
  if (!message) throw new Error("Write a message first");
  let targets: { bots: string[] } | { all_agents: true };
  if (input.targets.kind === "all_agents") {
    targets = { all_agents: true };
  } else {
    const bots = [...new Set(input.targets.bots.map((slug) => slug.trim().toLowerCase()).filter(Boolean))].sort();
    if (bots.length === 0) throw new Error("Pick at least one bot");
    targets = { bots };
  }
  // The key covers what is sent (Loopy SF1): a retry of the same message is
  // idempotent, but an edited message, target set or mode is a new batch, never
  // a replay of the old rows or a 409 batch_conflict.
  const content = JSON.stringify([userId, message, targets, input.mode]);
  return {
    sender_bot_id: "unknown",
    author_entity_type: "user" as const,
    author_entity_id: userId,
    message,
    targets,
    mode: input.mode,
    idempotency_key: `message-bots:${input.composeId}:${fingerprint(content)}`,
    session_policy: "continue" as const,
    metadata: { source: "message-bots" },
  };
}

export type FanoutDelivery = { target: string; id: string | null; status: string | null; accepted: boolean; duplicate: boolean };
export type FanoutRefusal = { target: string; error: string; detail: string };
export type FanoutResult = {
  batchId: string;
  /** True when at least one bot accepted the message. */
  dispatched: boolean;
  deliveries: FanoutDelivery[];
  refused: FanoutRefusal[];
};

const str = (value: unknown): string | null => (typeof value === "string" && value ? value : null);

function detailText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value && typeof value === "object") {
    const nested = (value as Record<string, unknown>).detail;
    if (typeof nested === "string") return nested;
    try { return JSON.stringify(value); } catch { return ""; }
  }
  return "";
}

/** True when a non-2xx body still carries per-target refusals (every target refused). */
export function hasRefusals(payload: unknown): boolean {
  return Boolean(payload && typeof payload === "object" && Array.isArray((payload as Record<string, unknown>).refused));
}

/** Reads the batch response; malformed entries are dropped, never thrown. */
export function parseFanoutResult(payload: unknown): FanoutResult {
  const body = (payload && typeof payload === "object" ? payload : {}) as Record<string, unknown>;
  const deliveries = (Array.isArray(body.deliveries) ? body.deliveries : []).flatMap((raw): FanoutDelivery[] => {
    if (!raw || typeof raw !== "object") return [];
    const row = raw as Record<string, unknown>;
    const target = str(row.target_bot_id) ?? str(row.target);
    if (!target) return [];
    return [{
      target, id: str(row.delivery_id), status: str(row.status),
      accepted: row.success === true, duplicate: row.duplicate === true,
    }];
  });
  const refused = (Array.isArray(body.refused) ? body.refused : []).flatMap((raw): FanoutRefusal[] => {
    if (!raw || typeof raw !== "object") return [];
    const row = raw as Record<string, unknown>;
    const target = str(row.target);
    if (!target) return [];
    return [{ target, error: str(row.error) ?? "refused", detail: detailText(row.detail) }];
  });
  return {
    batchId: str(body.batch_id) ?? "",
    dispatched: typeof body.dispatched === "boolean" ? body.dispatched : deliveries.some((d) => d.accepted),
    deliveries,
    refused,
  };
}

// ── What actually happened (the user's review of S5) ────────────────────────────
// The batch response is the row at insert time: every accepted row is QUEUED.
// steer_only and when_idle resolve later, at dispatch, so the receipt reads
// each row back until it settles.

export const deliveryEndpoint = (id: string) =>
  `/api/chat/proxy/v1/inter-bot-deliveries/${encodeURIComponent(id)}`;

export type OutcomeKind = "interrupted" | "uninterruptible" | "steered" | "started" | "waiting" | "skipped" | "unsteerable" | "notSent" | "failed" | "cancelled" | "pending";

export type DeliveryOutcome = { kind: OutcomeKind; label: string; settled: boolean };

/**
 * A bot the dialog left out of a "Running only" send because this browser did
 * not see it in a turn. Kept apart from the server's "skipped: not running":
 * the in-turn view can lag (e.g. a missed turn_start), so this is not a stored
 * fact about the bot.
 */
export const NOT_SENT: DeliveryOutcome = { kind: "notSent", label: "not sent: not in a turn", settled: true };

/** llm-bawt's `last_error` on a row its bot can't take until the running turn ends. */
const WAITING_FOR_TURN_END = "Waiting for the target's running turn to end";

/** A stored delivery row (GET /v1/inter-bot-deliveries/{id}), read as an outcome. */
export function deliveryOutcome(row: unknown, mode: FanoutMode): DeliveryOutcome {
  const record = (row && typeof row === "object" ? row : {}) as Record<string, unknown>;
  const status = (str(record.status) ?? "").toUpperCase();
  const how = str(record.delivery_mode);
  const error = str(record.last_error) ?? "";
  if (mode === "interrupt") {
    const metadata = (record.metadata && typeof record.metadata === "object" ? record.metadata : {}) as Record<string, unknown>;
    // A run that can't be interrupted (Codex) is told at its next step; that is already decided while it steers.
    if (how === "steer" && metadata.steer_interrupts === false && (status === "DELIVERED" || status === "STEERING")) {
      return { kind: "uninterruptible", label: "can't be interrupted: reads it at its next step", settled: true };
    }
    if (how === "steer" && status === "DELIVERED") return { kind: "interrupted", label: "interrupted", settled: true };
    if (status === "QUEUED" && error === WAITING_FOR_TURN_END) {
      return { kind: "uninterruptible", label: "can't be interrupted: reads it when it's idle", settled: true };
    }
  }
  if (status === "DELIVERED") {
    return how === "steer"
      ? { kind: "steered", label: "steered into running turn", settled: true }
      : { kind: "started", label: "started a turn", settled: true };
  }
  if (status === "CANCELLED") {
    if (error === "not_needed:no_active_run") return { kind: "skipped", label: "skipped: not running", settled: true };
    if (error === "not_needed:unsupported_backend") return { kind: "unsteerable", label: "skipped: can't be steered", settled: true };
    return { kind: "cancelled", label: error ? `cancelled: ${error}` : "cancelled", settled: true };
  }
  if (status === "FAILED") return { kind: "failed", label: error ? `failed: ${error}` : "failed", settled: true };
  // when_idle is meant to wait: that is its answer, not an unknown.
  if (status === "QUEUED" && mode === "when_idle") return { kind: "waiting", label: "waiting until idle", settled: true };
  return { kind: "pending", label: "pending", settled: false };
}

const HEADLINE: ReadonlyArray<[OutcomeKind, (n: number) => string]> = [
  ["interrupted", (n) => `Interrupted ${n}`],
  ["steered", (n) => `Steered ${n}`],
  ["started", (n) => `Started ${n} turn${n === 1 ? "" : "s"}`],
  ["uninterruptible", (n) => `${n} can't be interrupted`],
  ["waiting", (n) => `${n} waiting until idle`],
  ["skipped", (n) => `Skipped ${n} (not running)`],
  ["unsteerable", (n) => `Skipped ${n} (can't be steered)`],
  ["notSent", (n) => `Not sent to ${n} (not in a turn)`],
  ["cancelled", (n) => `Cancelled ${n}`],
  ["failed", (n) => `Failed ${n}`],
  ["pending", (n) => `${n} still pending`],
];

/** e.g. "Steered 1 · Skipped 9 (not running) · Refused 1". */
export function outcomeHeadline(outcomes: ReadonlyArray<DeliveryOutcome>, refused: number): string {
  const counts = new Map<OutcomeKind, number>();
  for (const outcome of outcomes) counts.set(outcome.kind, (counts.get(outcome.kind) ?? 0) + 1);
  const parts = HEADLINE.flatMap(([kind, text]) => (counts.get(kind) ? [text(counts.get(kind)!)] : []));
  if (refused > 0) parts.push(`Refused ${refused}`);
  return parts.length ? parts.join(" · ") : "No bot accepted this message.";
}

type Fetcher = (url: string) => Promise<{ ok: boolean; json: () => Promise<unknown> }>;
type Waiter = { wait: (ms: number) => Promise<void>; dispose: () => void };

/**
 * Resolves `wait(ms)` on the next `state_changed` `deliveries` frame (llm-bawt
 * publishes one whenever a user-authored fan-out row moves, TASK-2109) or
 * after `ms`. A frame that lands between waits is remembered, never lost.
 */
export function deliveryChangeWaiter(win: EventTarget = window): Waiter {
  let pending = false;
  let wake: (() => void) | null = null;
  const offState = onAppEvent("app:state-changed", (detail) => {
    if (!stateTopicsOf(detail).includes("deliveries")) return;
    if (wake) wake();
    else pending = true;
  }, win);
  return {
    wait: (ms) => {
      if (pending) { pending = false; return Promise.resolve(); }
      return new Promise<void>((resolve) => {
        const timer = setTimeout(() => { wake = null; resolve(); }, ms);
        wake = () => { clearTimeout(timer); wake = null; resolve(); };
      });
    },
    dispose: () => {
      offState();
      wake?.();
    },
  };
}

/**
 * Reads each accepted row back, then again on each delivery change, until all
 * settle or the cap passes (one final read there repairs a missed event).
 * Calls `onUpdate` after every round; unsettled rows stay "pending", never "queued".
 */
export async function settleOutcomes(
  deliveries: ReadonlyArray<FanoutDelivery>,
  mode: FanoutMode,
  onUpdate: (outcomes: Record<string, DeliveryOutcome>) => void,
  { fetcher = fetch as unknown as Fetcher, wait, capMs = 10_000, now = Date.now, signal }: {
    fetcher?: Fetcher; wait?: (ms: number) => Promise<void>; capMs?: number;
    now?: () => number; signal?: { aborted: boolean };
  } = {},
): Promise<Record<string, DeliveryOutcome>> {
  const waiter = wait ? null : deliveryChangeWaiter();
  try {
    return await settleRounds(deliveries, mode, onUpdate, fetcher, wait ?? waiter!.wait, capMs, now, signal);
  } finally {
    waiter?.dispose();
  }
}

async function settleRounds(
  deliveries: ReadonlyArray<FanoutDelivery>, mode: FanoutMode,
  onUpdate: (outcomes: Record<string, DeliveryOutcome>) => void, fetcher: Fetcher,
  wait: (ms: number) => Promise<void>, capMs: number, now: () => number, signal?: { aborted: boolean },
): Promise<Record<string, DeliveryOutcome>> {
  const outcomes: Record<string, DeliveryOutcome> = {};
  for (const d of deliveries) {
    if (d.id && d.accepted) outcomes[d.id] = { kind: "pending", label: "pending", settled: false };
  }
  const deadline = now() + capMs;
  for (;;) {
    const open = Object.keys(outcomes).filter((id) => !outcomes[id].settled);
    if (open.length === 0) break;
    await Promise.all(open.map(async (id) => {
      try {
        const response = await fetcher(deliveryEndpoint(id));
        if (response.ok) outcomes[id] = deliveryOutcome(await response.json(), mode);
      } catch { /* one missed read stays pending */ }
    }));
    if (signal?.aborted) break;
    onUpdate({ ...outcomes });
    if (Object.values(outcomes).every((o) => o.settled) || now() >= deadline) break;
    await wait(Math.max(0, deadline - now()));
  }
  return outcomes;
}

/** A whole-request failure, worded for the dialog. */
export function fanoutErrorMessage(status: number, payload: unknown): string {
  if (status === 404 || status === 405) {
    return "Messaging several bots isn't available on this server yet. It arrives with the next llm-bawt restart.";
  }
  const body = (payload && typeof payload === "object" ? payload : {}) as Record<string, unknown>;
  const detail = body.detail;
  const error = detail && typeof detail === "object" ? str((detail as Record<string, unknown>).error) : null;
  if (status === 429) {
    return error === "fanout_busy"
      ? "Another send from you is still going out. Try again in a moment."
      : "Too many group messages in the last few minutes. Wait a bit and try again.";
  }
  const text = detailText(detail);
  return text ? `Send failed (${status}): ${text}` : `Send failed (${status}).`;
}
