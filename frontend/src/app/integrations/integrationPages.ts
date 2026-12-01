/** Integrations list then detail (TASK-2168): pure URL helpers. */

export const INTEGRATIONS_PATH = "/settings/integrations";

/** The list path the server accepts as an OAuth `return_to` (it allows only this
 *  and /setup); its alias forwards to the list with query and hash intact. */
export const OAUTH_RETURN_PATH = "/tools/settings/integrations";

const PENDING_CONNECT_KEY = "bawthub.integrations.pendingConnect";
/** Matches the server's 10-minute OAuth state cookie. */
const PENDING_CONNECT_TTL_MS = 10 * 60 * 1000;

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
function sessionStore(): Store | null {
  try { return typeof window === "undefined" ? null : window.sessionStorage; } catch { return null; }
}

/** The OAuth callback names no integration, so the tab remembers which one it started. */
export function rememberPendingConnect(id: string, store = sessionStore(), now = Date.now()): void {
  try { store?.setItem(PENDING_CONNECT_KEY, JSON.stringify({ id, at: now })); } catch { /* storage unavailable */ }
}

export function pendingConnect(store = sessionStore(), now = Date.now()): string | null {
  try {
    const saved = JSON.parse(store?.getItem(PENDING_CONNECT_KEY) ?? "null") as { id?: unknown; at?: unknown } | null;
    if (typeof saved?.id !== "string" || typeof saved.at !== "number") return null;
    return now - saved.at <= PENDING_CONNECT_TTL_MS ? saved.id : null;
  } catch { return null; }
}

export function clearPendingConnect(store = sessionStore()): void {
  try { store?.removeItem(PENDING_CONNECT_KEY); } catch { /* storage unavailable */ }
}

export type IntegrationView = "notes" | "import" | "connection";

export const INTEGRATION_VIEWS: Array<{ key: IntegrationView; label: string }> = [
  { key: "notes", label: "Notes" },
  { key: "import", label: "Task import" },
  { key: "connection", label: "Connection" },
];

export function isIntegrationView(value: string): value is IntegrationView {
  return INTEGRATION_VIEWS.some((view) => view.key === value);
}

export function integrationDetailPath(id: string): string {
  return `${INTEGRATIONS_PATH}/${encodeURIComponent(id)}`;
}

/**
 * Old `/settings/integrations?integration=<id>&…` links open that integration's
 * page. An OAuth return (`?integration_result=` or `?integration_error=`, which
 * the server sends to the list without an id) opens the page of the
 * integration this tab started connecting (`pending`). Every other query
 * parameter and the hash are kept, so the result still reaches the detail
 * page. Null when no integration is known.
 */
export function integrationDetailTarget(search: string, hash: string, pending: string | null = null): string | null {
  const params = new URLSearchParams(search);
  const isReturn = params.has("integration_result") || params.has("integration_error");
  const id = params.get("integration") || (isReturn ? pending : null);
  if (!id) return null;
  params.delete("integration");
  const query = params.toString();
  return `${integrationDetailPath(id)}${query ? `?${query}` : ""}${hash}`;
}
