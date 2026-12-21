import { deliveryLifecycleStatus } from "../unifiedInterBotDeliveryHandler";
import { normalizeMessageAuthor } from "../messageAuthor";
import { normalizeHistoryAttachments } from "../history/normalize";
import type { MessageAttachment } from "../messageTypes";
import { eventTargetsDisplayedThread } from "../threads/currentDisplayedThread";
import { useChatStore } from "../useChatStore";
import { useOrdinaryQueuedDeliveries } from "./ordinaryQueuedDeliveries";
import { parseWaitReason, type WaitReason } from "./queuedWaitReason";
import { useStartingOrdinaryTurns, type StartingTurn } from "./startingQueuedTurns";

const LIMIT = 200;

interface DeliveryRow {
  delivery_id?: unknown;
  status?: unknown;
  target_bot_id?: unknown;
  user_message_id?: unknown;
  author?: { entity_type?: unknown; entity_id?: unknown } | null;
  metadata?: Record<string, unknown> | null;
  wait_reason?: unknown;
  user_text?: unknown;
  user_attachments?: unknown;
  created_at?: unknown;
}

interface OpenDelivery {
  deliveryId: string;
  waitReason: WaitReason | null;
  /** TASK-1822: the held message's own text, absent from history until it dispatches. */
  text: string | null;
  /** TASK-3660: the held send's images, so its restored row shows them. */
  attachments: MessageAttachment[];
  createdAt: number | null;
  sessionId: string | null;
}

function heldSessionId(metadata: Record<string, unknown>): string | null {
  const chat = metadata.ordinary_chat;
  const id = chat && typeof chat === "object" ? (chat as { session_id?: unknown }).session_id : null;
  return typeof id === "string" && id ? id : null;
}

/** Exact ordinary-chat rows for this (bot, user): message ID → delivery. */
function openOrdinaryDeliveries(rows: unknown[], botId: string, userId: string): Map<string, OpenDelivery> {
  const open = new Map<string, OpenDelivery>();
  for (const value of rows) {
    if (!value || typeof value !== "object") continue;
    const row = value as DeliveryRow;
    if (row.status !== "QUEUED" || row.target_bot_id !== botId || !row.metadata?.ordinary_chat ||
        row.author?.entity_type !== "user" || row.author.entity_id !== userId ||
        typeof row.delivery_id !== "string" || !row.delivery_id ||
        typeof row.user_message_id !== "string" || !row.user_message_id) continue;
    const createdAt = typeof row.created_at === "string" ? Date.parse(row.created_at) : NaN;
    open.set(row.user_message_id, {
      deliveryId: row.delivery_id, waitReason: parseWaitReason(row.wait_reason),
      text: typeof row.user_text === "string" ? row.user_text : null,
      attachments: normalizeHistoryAttachments(row.user_attachments),
      createdAt: Number.isFinite(createdAt) ? createdAt : null,
      sessionId: heldSessionId(row.metadata),
    });
  }
  return open;
}

/** TASK-1822: a reload, second tab or thread switch has no local row for a
 * held send, so rebuild it from the durable delivery. A row already on screen
 * (this tab's own send or the persisted message) is left alone. */
function restoreHeldRow(botId: string, userId: string, messageId: string, held: OpenDelivery): void {
  if (held.text === null || !eventTargetsDisplayedThread(botId, held.sessionId)) return;
  const chat = useChatStore.getState();
  if (chat.getBotState(botId).messages.some((message) => message.id === messageId)) return;
  chat.upsertMessage(botId, {
    id: messageId,
    role: "user",
    content: held.text,
    ...(held.attachments.length ? { attachments: held.attachments } : {}),
    timestamp: held.createdAt ?? Date.now(),
    author: normalizeMessageAuthor({ entity_type: "user", entity_id: userId }),
  });
}

/**
 * The queued badge/Cancel control is otherwise fed only by this tab's HTTP
 * receipt and live SSE, so a reload or second tab would lose it. Rebuild it
 * from the durable outbox whenever history loads. Best-effort: on any error
 * the existing (live-fed) state stands.
 */
export async function hydrateOrdinaryQueuedDeliveries(
  botId: string, userId: string, fetchImpl: typeof fetch = fetch,
): Promise<void> {
  if (!botId || !userId) return;
  // Only entries that predate the request may be retired by its snapshot;
  // a receipt landing mid-request is newer than the list.
  const before = Object.entries(useOrdinaryQueuedDeliveries.getState().messages)
    // A failed bubble isn't QUEUED server-side; only Retry/Dismiss retire it.
    .filter(([, entry]) => entry.botId === botId && entry.state !== "failed");
  const startingBefore = Object.entries(useStartingOrdinaryTurns.getState().messages)
    .filter(([, entry]) => entry.botId === botId);
  let rows: unknown;
  try {
    const params = new URLSearchParams({ target_bot_id: botId, status: "QUEUED", limit: String(LIMIT) });
    const response = await fetchImpl(`/api/chat/proxy/v1/inter-bot-deliveries?${params}`, { cache: "no-store" });
    if (!response.ok) return;
    rows = ((await response.json()) as { deliveries?: unknown }).deliveries;
  } catch {
    return;
  }
  if (!Array.isArray(rows)) return;
  const open = openOrdinaryDeliveries(rows, botId, userId);
  const store = useOrdinaryQueuedDeliveries.getState();
  for (const [messageId, held] of open) {
    const { deliveryId, waitReason } = held;
    // Live lifecycle beats a snapshot taken before it, its reason included.
    const lifecycle = deliveryLifecycleStatus(deliveryId);
    if (!lifecycle) store.queued(messageId, botId, deliveryId, waitReason ?? undefined);
    else if (lifecycle === "QUEUED") store.queued(messageId, botId, deliveryId);
    if (!lifecycle || lifecycle === "QUEUED") restoreHeldRow(botId, userId, messageId, held);
  }
  if (rows.length >= LIMIT) return; // truncated: absence proves nothing
  for (const [messageId, entry] of before) {
    if (open.get(messageId)?.deliveryId !== entry.deliveryId) store.retire(messageId, entry.deliveryId);
  }
  await reconcileStartingMarkers(startingBefore, open, fetchImpl);
}

/**
 * TASK-2126: a starting marker whose terminal lifecycle was missed (reconnect,
 * sleep) would keep typing dots on an unanswered row. Leaving the QUEUED list
 * proves nothing on its own: a dispatching send is still about to start. So
 * each absent marker is settled by its delivery's own durable status.
 */
async function reconcileStartingMarkers(
  markers: [string, StartingTurn][], open: Map<string, OpenDelivery>, fetchImpl: typeof fetch,
): Promise<void> {
  const absent = markers.filter(([messageId, entry]) => open.get(messageId)?.deliveryId !== entry.deliveryId);
  await Promise.all(absent.map(async ([messageId, entry]) => {
    let status: unknown;
    try {
      const response = await fetchImpl(
        `/api/chat/proxy/v1/inter-bot-deliveries/${encodeURIComponent(entry.deliveryId)}`, { cache: "no-store" });
      if (!response.ok) return; // unknown: leave live state alone
      status = ((await response.json()) as { status?: unknown }).status;
    } catch {
      return;
    }
    if (typeof status !== "string") return;
    // Only touch the marker this check was about; a hand-off or newer
    // lifecycle during the request already settled it.
    const current = useStartingOrdinaryTurns.getState().messages[messageId];
    if (current?.deliveryId !== entry.deliveryId) return;
    if (status === "QUEUED" || status === "DISPATCHING") return;
    useStartingOrdinaryTurns.getState().end(messageId, entry.deliveryId);
  }));
}
