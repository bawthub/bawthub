/**
 * TASK-2458: HTTP monitors that must authenticate (e.g. Home Assistant's
 * REST API) name a credential, never hold one. `config.bearerSecret` is the
 * `<name>` of llm-bawt's service-gated named secret `monitor/<name>`; the
 * value is cached briefly in memory and never logged or put in a reason.
 * Rotating it is a PUT of the same name; a 401 drops the cached copy.
 */
import { llmFetch } from "./llmFetch";
import { resolveLlmUrl } from "./llmUrl";
import { readServiceToken } from "./auth/serviceToken";

const CACHE_MS = 5 * 60_000;
const TIMEOUT_MS = 5_000;
const cache = new Map<string, { value: string; at: number }>();

export class CredentialUnavailable extends Error {}

type Deps = { fetch: typeof fetch; baseUrl: () => Promise<string>; token: () => string | null; now: () => number };
const defaults: Deps = { fetch: (...a) => fetch(...a), baseUrl: resolveLlmUrl, token: () => readServiceToken(), now: () => Date.now() };

export async function monitorCredential(name: string, deps: Deps = defaults): Promise<string> {
  const hit = cache.get(name);
  if (hit && deps.now() - hit.at < CACHE_MS) return hit.value;
  const token = deps.token();
  if (!token) throw new CredentialUnavailable("no service token");
  let res: Response;
  try {
    res = await llmFetch(null, `${(await deps.baseUrl()).replace(/\/+$/, "")}/v1/internal/secrets/bawthub-auth/monitor/${encodeURIComponent(name)}`, {
      fetchImpl: deps.fetch, headers: { Authorization: `Bearer ${token}` }, redirect: "error", timeoutMs: TIMEOUT_MS,
    });
  } catch {
    throw new CredentialUnavailable("secret store unreachable");
  }
  if (res.status === 404) throw new CredentialUnavailable("not stored");
  if (!res.ok) throw new CredentialUnavailable(`secret store HTTP ${res.status}`);
  const value = ((await res.json().catch(() => null)) as { value?: unknown } | null)?.value;
  if (typeof value !== "string" || !value) throw new CredentialUnavailable("stored value malformed");
  cache.set(name, { value, at: deps.now() });
  return value;
}

/** After the probed service rejects the credential, read it fresh next time. */
export function forgetMonitorCredential(name: string): void {
  cache.delete(name);
}

/** Test seam. */
export function clearMonitorCredentials(): void {
  cache.clear();
}

/**
 * TASK-2458: Home Assistant history is served from the recorder database, so
 * the newest `last_changed` of an entity that changes state often proves a
 * recent committed write. The body is `[[{last_changed|lu …}, …], …]` (one
 * array per entity; minimal_response rows may carry only `last_changed`).
 * The first row of a window can be the entity's older initial state, so the
 * newest valid timestamp of the configured entity wins. Returns null when
 * the body has no usable row.
 */
export function newestHistoryChange(body: unknown, entity: string): number | null {
  if (!Array.isArray(body)) return null;
  let newest: number | null = null;
  for (const series of body) {
    if (!Array.isArray(series) || series.length === 0) continue;
    // A series belongs to the first row's entity_id; minimal rows omit it after.
    const first = series[0] as Record<string, unknown> | null;
    if (!first || typeof first !== "object" || first.entity_id !== entity) continue;
    for (const row of series) {
      if (!row || typeof row !== "object") continue;
      const r = row as Record<string, unknown>;
      const raw = r.last_changed ?? r.last_updated;
      const ms = typeof raw === "string" ? Date.parse(raw) : typeof raw === "number" ? raw * 1000 : NaN;
      if (Number.isFinite(ms) && (newest === null || ms > newest)) newest = ms;
    }
  }
  return newest;
}

/** The HA history path for one entity over the last `windowSeconds`. */
export function historyPath(entity: string, nowMs: number, windowSeconds: number): string {
  const start = new Date(nowMs - windowSeconds * 1000).toISOString();
  return `/api/history/period/${encodeURIComponent(start)}?filter_entity_id=${encodeURIComponent(entity)}&minimal_response&no_attributes`;
}
