import { rowIsSide } from "../sideChat/sideChatStore";
import { parseSteerCaps, type SteerCaps } from "./steerCaps";

interface ActiveTurnRecord {
  id?: string;
  status?: string;
  trigger_message_id?: string | null;
  /** Joined from the owned trigger message, never the bridge session key. */
  session_id?: string | null;
  /** TASK-3888: "side" turns are never steered. */
  lane?: string | null;
  /** TASK-1243: the run's pinned steer capabilities; absent on older llm-bawt. */
  steer_caps?: unknown;
}

interface ActiveTurnsPayload {
  turns?: ActiveTurnRecord[];
}

export type SteerTurnResolution =
  | {
      ok: true;
      turnId: string | null;
      triggerMessageId: string | null;
      sessionId: string | null;
      /** The active run's own capabilities; null when idle or not reported. */
      steerCaps: SteerCaps | null;
    }
  | { ok: false; detail: string };

/**
 * 409 details that are the bridge's definitive answer that the steer never
 * reached the run found during the authoritative lookup: `no_active_run` (it
 * ended before the steer RPC landed) and `run_finishing` (TASK-1344: its final
 * result was already out, so the bridge refused before writing anything).
 * Reusing the already-created user message in a normal completion is safe;
 * retrying the stale turn again is not. A system hold is also a definitive
 * rejection before the bridge RPC, but it is shown in place, never turned into
 * the next turn without the user choosing it (TASK-2853).
 */
// `steer_unsupported_transport` (TASK-1243): the run's bridge cannot steer at
// all, so the message waits for the turn to end like any other send.
const FRESH_TURN_DETAILS = new Set([
  "no_active_run", "run_finishing", "steer_unsupported_transport",
  // TASK-774: the run can't take this steer's images; send it as the next turn.
  "steer_images_unsupported",
  // TASK-1412: the user's own earlier send (a /new, an image send) is still
  // queued; this message queues behind it instead of steering past it.
  "queued_send_ahead",
  // TASK-2730: the turn ended between lookup and steer. llm-bawt raises this
  // only before any bridge RPC (or after a definite no_active_run), so the
  // message was not delivered and becomes the next turn under the same UUID.
  "Turn is no longer active",
]);

export function shouldSendOrdinaryCompletionAfterSteerFailure(
  status: number,
  payload: unknown,
): boolean {
  if (status !== 409 || !payload || typeof payload !== "object") return false;
  const detail = (payload as { detail?: unknown }).detail;
  // TASK-2853: a held steer is no longer quietly queued as the next turn. It
  // stays in place as "Not delivered" and the user chooses to queue it.
  return typeof detail === "string" && FRESH_TURN_DETAILS.has(detail);
}

/**
 * Resolve whether an agent send should steer an existing turn.
 *
 * The Zustand active-turn cache is an SSE-fed rendering optimization, not a
 * safe send-routing authority: Vite Fast Refresh, a reconnect gap, or mounting
 * after turn_start can leave it empty while the backend is still running. A
 * missed steer must not silently become a second queued chat completion.
 *
 * Steering remains intentionally limited to exactly one open turn. Multiple
 * active rows are ambiguous (one may be queued behind another), so callers keep
 * normal send routing disabled rather than guessing which SDK run to interrupt.
 */
export async function resolveSteerTurn(
  botId: string,
  userId: string,
  fetcher: typeof fetch = fetch,
): Promise<SteerTurnResolution> {
  try {
    const params = new URLSearchParams({
      bot_id: botId,
      user_id: userId,
      active_only: "true",
      limit: "10",
    });
    const response = await fetcher(`/api/chat/turn-logs?${params.toString()}`, {
      cache: "no-store",
    });
    const contentType = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
    const isJson = contentType === "application/json" || /^application\/[\w.+-]+\+json$/.test(contentType ?? "");
    if (!response.ok) {
      if (response.status === 503 && isJson) {
        const failure = await response.json().catch(() => null);
        if (failure?.detail === "preview_unavailable") {
          return { ok: false, detail: "This preview is not running. Your message was not sent. Open the main app to continue." };
        }
      }
      return { ok: false, detail: `turn-state lookup failed: HTTP ${response.status}` };
    }
    if (!isJson) {
      return { ok: false, detail: "turn-state lookup returned a page instead of JSON; your message was not sent" };
    }
    const payload = (await response.json().catch(() => null)) as ActiveTurnsPayload | null;
    if (!payload || !Array.isArray(payload.turns)) {
      return { ok: false, detail: "turn-state lookup returned invalid data; your message was not sent" };
    }
    const activeTurns = payload.turns.filter(
          (turn): turn is ActiveTurnRecord & { id: string } =>
            !!turn && typeof turn.id === "string" && turn.id.trim().length > 0 && !rowIsSide(turn),
        );
    if (activeTurns.length === 0) {
      return { ok: true, turnId: null, triggerMessageId: null, sessionId: null, steerCaps: null };
    }
    if (activeTurns.length > 1) {
      return { ok: false, detail: "multiple active turns found; refusing to guess which run to steer" };
    }
    const active = activeTurns[0];
    return {
      ok: true,
      turnId: active.id.trim(),
      triggerMessageId: typeof active.trigger_message_id === "string"
        ? active.trigger_message_id.trim() || null
        : null,
      sessionId: typeof active.session_id === "string" ? active.session_id.trim() || null : null,
      steerCaps: parseSteerCaps(active.steer_caps),
    };
  } catch (error) {
    return {
      ok: false,
      detail: `turn-state lookup failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
