/** The user-Stop queue hold, client side (TASK-1327).
 *
 * A user Stop (`/v1/chat/abort` with source `chat_stop` | `bot_list_stop`)
 * opens or extends a per-bot hold in llm-bawt (`user_stop_hold.py`), so the
 * bot's queued deliveries wait instead of starting its next turn. The abort
 * answer carries `queue_hold: {gate_id, expires_at, queued_count}` (seeded here
 * by `stopTurn.sendStop`); `GET /v1/bots/{bot}/queue-hold` rehydrates it, and
 * `POST .../resume` and `POST .../cancel-all` end it. The hold expires on its
 * own at `expires_at`, and expiry runs the held rows.
 *
 * One store per app, keyed by bot: a Stop from the bot list seeds the same
 * entry the chat pane reads. */
import { create } from "zustand";
import { notify } from "../../notifications/notify";

export interface QueueHold {
  gateId: number;
  expiresAt: number;
  queuedCount: number;
}

interface QueueHoldState {
  byBot: Record<string, QueueHold | null>;
}

export const useQueueHolds = create<QueueHoldState>(() => ({ byBot: {} }));

const holdUrl = (botId: string, action = "") =>
  `/api/chat/proxy/v1/bots/${encodeURIComponent(botId)}/queue-hold${action ? `/${action}` : ""}`;

/** Read an app hold summary (`{gate_id, expires_at, queued_count}`); anything
 * malformed reads as no hold. */
export function parseQueueHold(raw: unknown): QueueHold | null {
  if (!raw || typeof raw !== "object") return null;
  const { gate_id, expires_at, queued_count } = raw as Record<string, unknown>;
  const expiresAt = typeof expires_at === "string" ? Date.parse(expires_at) : NaN;
  if (typeof gate_id !== "number" || Number.isNaN(expiresAt)) return null;
  const queuedCount = typeof queued_count === "number" && queued_count > 0 ? queued_count : 0;
  return { gateId: gate_id, expiresAt, queuedCount };
}

/** The hold to show for a bot right now: null when there is none or it has expired. */
export function liveQueueHold(hold: QueueHold | null | undefined, now: number): QueueHold | null {
  return hold && hold.expiresAt > now ? hold : null;
}

export const selectQueueHold = (botId: string | null | undefined) =>
  (state: QueueHoldState): QueueHold | null => (botId ? state.byBot[botId] ?? null : null);

export function setQueueHold(botId: string, hold: QueueHold | null): void {
  useQueueHolds.setState((state) => ({ byBot: { ...state.byBot, [botId]: hold } }));
}

/** Seed from a Stop's abort answer. An answer without the field (an older app)
 * leaves the entry alone; an explicit null (hold off, or none opened) clears it. */
export function seedQueueHoldFromAbort(botId: string, body: unknown): void {
  if (!body || typeof body !== "object" || !("queue_hold" in body)) return;
  setQueueHold(botId, parseQueueHold((body as { queue_hold: unknown }).queue_hold));
}

/** Rehydrate one bot's hold from the app. A failed read keeps what we have. */
export async function fetchQueueHold(botId: string): Promise<void> {
  try {
    const res = await fetch(holdUrl(botId));
    if (!res.ok) return;
    const body = await res.json().catch(() => null) as { hold?: unknown } | null;
    if (body && "hold" in body) setQueueHold(botId, parseQueueHold(body.hold));
  } catch {
    // Offline or app down: the strip keeps its last known state and expires on its own.
  }
}

async function postHoldAction(botId: string, action: "resume" | "cancel-all"): Promise<boolean> {
  const title = action === "resume" ? "Could not resume the queue" : "Could not cancel the queue";
  const dedupeKey = `queue-hold:${botId}:${action}`;
  try {
    const res = await fetch(holdUrl(botId, action), { method: "POST" });
    if (res.ok || res.status === 409) {
      // 409 = no live hold any more (expired or resumed elsewhere): nothing is held.
      setQueueHold(botId, null);
      return res.ok;
    }
    const body = await res.json().catch(() => null) as { detail?: unknown } | null;
    const detail = typeof body?.detail === "string" ? body.detail : res.statusText;
    notify.error(`HTTP ${res.status}${detail ? `: ${detail}` : ""}`, { title, source: "chat", dedupeKey });
  } catch (err) {
    notify.error(err instanceof Error ? err.message : "Please retry.", { title, source: "chat", dedupeKey });
  }
  await fetchQueueHold(botId);
  return false;
}

/** Release the hold; the held messages run in order. */
export const resumeQueueHold = (botId: string) => postHoldAction(botId, "resume");

/** Cancel every held message (each bot sender is told), then release the hold. */
export const cancelAllQueueHold = (botId: string) => postHoldAction(botId, "cancel-all");

export function __resetQueueHoldsForTests(): void {
  useQueueHolds.setState({ byBot: {} });
}
