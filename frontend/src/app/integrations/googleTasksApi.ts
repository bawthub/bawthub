import { integrationError } from "./api";

/** TASK-905: BawtHub-side Google Tasks configuration (lists, delivery, import). */
const BASE = "/api/tasks/integrations/google-tasks";

export type GoogleTasksMode = "IMPORT_ONLY" | "DELIVER";
export interface GoogleTasksSourceState {
  id: string;
  enabled: boolean;
  mode: GoogleTasksMode;
  deliveryBotId: string | null;
  projectId: string | null;
  baselined: boolean;
  running: boolean;
  lastRunAt: string | null;
  lastRunResult: string | null;
  imported: number;
  importable: number;
}
export interface GoogleTasksList { tasklistId: string; title: string; missing: boolean; source: GoogleTasksSourceState | null }
export interface GoogleTasksStatus { connected: boolean; subject: string | null; lists: GoogleTasksList[]; listsError: string | null }
export interface GoogleTasksSourcePatch { enabled?: boolean; mode?: GoogleTasksMode; deliveryBotId?: string | null; projectId?: string | null; title?: string }
export interface GoogleTasksSyncSummary { sources: number; created: number; updated: number; skipped: number; errors: Array<{ source: string; error: string }> }

const MESSAGES: Record<string, string> = {
  not_connected: "Connect Google Tasks first.",
  bot_not_eligible: "That bot can't take delivered tasks. Choose another bot.",
  connection_in_progress: "A Google sign-in is finishing. Try again in a moment.",
  sync_failed: "Sync couldn't run. Try again shortly.",
  tasks_api_disabled: "The Google Tasks API is disabled in the OAuth client's Cloud project. Enable it, then try again.",
  tasks_rate_limited: "Google's Tasks rate limit was reached. The next sync will retry.",
  tasks_token_rejected: "Google rejected the saved sign-in. Reconnect Google Tasks.",
  tasks_too_many_pages: "This list has too many changes for one run; the next sync continues where it stopped.",
  bawthub_unavailable: "BawtHub couldn't record the sync. The next sync will retry.",
};

export function googleTasksMessage(code: string | null | undefined): string {
  if (!code) return "";
  return MESSAGES[code] ?? integrationError(code);
}

async function request<T>(path = "", method = "GET", body?: unknown): Promise<T> {
  const response = await fetch(`${BASE}${path}`, {
    method, cache: "no-store",
    ...(body !== undefined ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const json = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) throw new Error(googleTasksMessage(typeof json.error === "string" ? json.error : "sync_failed"));
  return json as T;
}

export const googleTasksApi = {
  status: () => request<GoogleTasksStatus>(),
  configure: (tasklistId: string, patch: GoogleTasksSourcePatch) =>
    request<{ id: string }>(`/lists/${encodeURIComponent(tasklistId)}`, "PUT", patch),
  importPreview: (sourceId: string) => request<{ count: number }>(`/sources/${encodeURIComponent(sourceId)}/import-existing`),
  importExisting: (sourceId: string) => request<{ ok: true; created: number }>(`/sources/${encodeURIComponent(sourceId)}/import-existing`, "POST"),
  sync: () => request<GoogleTasksSyncSummary>("/sync", "POST"),
};
