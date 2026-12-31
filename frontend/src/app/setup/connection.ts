/**
 * TASK-4077: setup's connection check. "Connected" means a model answered over
 * the route the bots will use, and that model becomes theirs.
 */
export type ConnectionBilling = "claude-plan" | "chatgpt-plan" | "openrouter" | "key" | "local";

export interface ModelChoice {
  model_id: string;
  name: string;
  reason: string;
  /** Ollama: it runs on Ollama's servers. Missing when that isn't known. */
  remote?: boolean;
}

export interface ReadyConnection {
  status: "ready";
  provider_id: string;
  access_key: string;
  endpoint_id: number;
  model_id: string;
  /** The model in use and a few good alternatives, best first. */
  options: ModelChoice[];
  model_count: number;
  billing: ConnectionBilling;
  /** Titles, summaries and memory search have a model they can run on. */
  small_jobs: boolean;
}

export interface FailedConnection {
  status: "no_credit" | "refused" | "no_answer" | "no_models" | "too_slow" | "very_small" | "no_room";
  provider_id: string;
  detail: string | null;
  /** The model that was too slow, too small or too big. */
  model_id?: string;
  /** too_slow: about how long the first answer takes. */
  minutes?: number;
  /** too_slow, very_small: the person may use it anyway. */
  can_continue?: boolean;
  /** So few parameters that its answers are often wrong. */
  small?: boolean;
  /** no_models on Ollama: one to download that this computer can hold, or null when it can't hold any. */
  starter?: { model_id: string; download: string } | null;
}

export type ConnectionResult = ReadyConnection | FailedConnection;

/** A model from the short list, or any endpoint added from the full one. */
export type ModelPick = { model_id: string; /** Warned that it's slow or very small, and wants it. */ accept_slow?: boolean } | { endpoint_id: number };

const PATH = "/api/chat/proxy/v1/setup/connection";
/** The check whose outcome this tab hasn't heard yet. Session storage outlives a reload but isn't shared, so another tab can't give up this one's check. */
const PENDING_CHECK_KEY = "bawthub-setup-pending-check";

function settled(checkId: string) {
  if (window.sessionStorage.getItem(PENDING_CHECK_KEY) === checkId) window.sessionStorage.removeItem(PENDING_CHECK_KEY);
}

async function read<T>(response: Response): Promise<T> {
  const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    throw new Error(typeof payload.detail === "string" ? payload.detail : `The connection check failed (${response.status})`);
  }
  return payload as T;
}

/** The connection setup's bots use, or null when none was chosen yet. A check this tab left behind on reload is given up first. */
export async function getConnection(fetcher: typeof fetch = fetch): Promise<ReadyConnection | null> {
  const pending = window.sessionStorage.getItem(PENDING_CHECK_KEY);
  if (pending) return dropCheck(pending, fetcher);
  const { chosen } = await read<{ chosen: ReadyConnection | null }>(await fetcher(PATH, { cache: "no-store" }));
  return chosen;
}

/** Gives up that check, so it can't change the choice even if it arrives later. Returns the choice that holds. */
export async function dropCheck(checkId: string, fetcher: typeof fetch = fetch): Promise<ReadyConnection | null> {
  const { chosen } = await read<{ chosen: ReadyConnection | null }>(await fetcher(`${PATH}/check?${new URLSearchParams({ check_id: checkId })}`, { method: "DELETE" }));
  settled(checkId);
  return chosen;
}

/** Picks a model (or takes `pick`), sends it a test message and keeps it if it answers. `checkId` is what `dropCheck` takes. */
export async function checkConnection(
  checkId: string,
  providerId: string,
  pick?: ModelPick,
  fetcher: typeof fetch = fetch,
): Promise<ConnectionResult> {
  window.sessionStorage.setItem(PENDING_CHECK_KEY, checkId);
  const result = await read<ConnectionResult>(await fetcher(PATH, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ check_id: checkId, provider_id: providerId, ...pick }),
  }));
  settled(checkId);
  return result;
}
