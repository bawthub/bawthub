/**
 * Credentials BawtHub reads from llm-bawt's encrypted connection store
 * (TASK-1476 slice 6), instead of holding them in env:
 *
 *   GET {llm}/v1/internal/connections/{kind}/{id}
 *   Authorization: Bearer <service token>
 *
 *   200 {kind, id, status: "connected", meta: {...}, secret: {...}}
 *   404 not_configured   → null: the caller may use its legacy env fallback
 *   409 not_connected    → throws ConnectionUnavailable; no env fallback
 *   503 unreadable | store_unavailable → throws; no env fallback
 *   401                  → throws (bad bearer); no env fallback
 *
 * Only a 404 (or an install with no service token at all, which has no way
 * to reach the route) may fall back to env. A record that exists but is not
 * usable must never be silently replaced by a stale env value. Secret values
 * are never logged or put in an error message; errors name the connection
 * and a reason only.
 *
 * Results are cached per connection for 60s; a failure is remembered for 5s
 * so an llm-bawt outage is not hammered (same shape as auth/secrets.ts).
 */

import { resolveLlmUrl } from "./llmUrl";
import { readServiceToken, ServiceTokenError } from "./auth/serviceToken";

/** The allowlist llm-bawt serves to BawtHub (frozen contract, TASK-1476). */
export type ConnectionKey =
  | "provider/xai"
  | "integration/unraid"
  | "integration/object-store"
  | "integration/azure-speech"
  | "integration/home-assistant";

export interface Connection {
  meta: Record<string, string>;
  secret: Record<string, string>;
}

export type ConnectionFailure =
  | "not_connected"
  | "unreadable"
  | "store_unavailable"
  | "unauthorized"
  | "unreachable"
  | "malformed"
  | "token_invalid"
  | "unexpected_status";

/** A configured connection that cannot be used right now. Never falls back to env. */
export class ConnectionUnavailable extends Error {
  constructor(
    readonly key: ConnectionKey,
    readonly reason: ConnectionFailure,
  ) {
    super(`connection ${key} unavailable: ${reason}`);
    this.name = "ConnectionUnavailable";
  }
}

export const CACHE_TTL_MS = 60_000;
export const RETRY_INTERVAL_MS = 5_000;
const TIMEOUT_MS = 5_000;

export interface ConnectionDeps {
  fetch: typeof fetch;
  baseUrl: () => Promise<string>;
  /** The service token; null when none is configured; throws when configured but unusable. */
  token: () => string | null;
  now: () => number;
  warn: (message: string) => void;
}

const defaultDeps: ConnectionDeps = {
  fetch: (...args) => fetch(...args),
  baseUrl: resolveLlmUrl,
  token: () => readServiceToken(),
  now: () => Date.now(),
  warn: (message) => console.warn(message),
};

function stringRecord(value: unknown): Record<string, string> | null {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) return null;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value)) {
    if (typeof v !== "string") return null;
    out[k] = v;
  }
  return out;
}

const STATUS_FAILURES: Record<number, ConnectionFailure> = {
  401: "unauthorized",
  409: "not_connected",
};

export function createConnectionClient(deps: ConnectionDeps = defaultDeps) {
  const cache = new Map<ConnectionKey, { value: Connection | null; at: number }>();
  const failures = new Map<ConnectionKey, { at: number; error: ConnectionUnavailable }>();
  const pending = new Map<ConnectionKey, Promise<Connection | null>>();
  let warnedNoToken = false;

  async function load(key: ConnectionKey): Promise<Connection | null> {
    let token: string | null;
    try {
      token = deps.token();
    } catch (err) {
      if (err instanceof ServiceTokenError) throw new ConnectionUnavailable(key, "token_invalid");
      throw err;
    }
    if (!token) {
      // No token means this install cannot reach the route at all: the same
      // state as "not configured", so the legacy env path still applies.
      if (!warnedNoToken) {
        warnedNoToken = true;
        deps.warn("[connections] no service token configured; credentials come from legacy env only");
      }
      return null;
    }
    let res: Response;
    try {
      res = await deps.fetch(`${await deps.baseUrl()}/v1/internal/connections/${key}`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new ConnectionUnavailable(key, "unreachable");
    }
    if (res.status === 404) return null;
    if (res.status === 503) {
      const detail = ((await res.json().catch(() => null)) as { detail?: unknown } | null)?.detail;
      throw new ConnectionUnavailable(key, detail === "unreadable" ? "unreadable" : "store_unavailable");
    }
    if (!res.ok) throw new ConnectionUnavailable(key, STATUS_FAILURES[res.status] ?? "unexpected_status");
    const body = (await res.json().catch(() => null)) as { status?: unknown; meta?: unknown; secret?: unknown } | null;
    const meta = stringRecord(body?.meta);
    const secret = stringRecord(body?.secret);
    if (!body || body.status !== "connected" || !meta || !secret) throw new ConnectionUnavailable(key, "malformed");
    return { meta, secret };
  }

  /**
   * The connection, or null when llm-bawt has none configured (404 / no
   * token). Throws ConnectionUnavailable for every other outcome.
   */
  async function get(key: ConnectionKey): Promise<Connection | null> {
    const now = deps.now();
    const hit = cache.get(key);
    if (hit && now - hit.at < CACHE_TTL_MS) return hit.value;
    const failed = failures.get(key);
    if (failed && now - failed.at < RETRY_INTERVAL_MS) throw failed.error;
    const inflight = pending.get(key);
    if (inflight) return inflight;
    const attempt = load(key)
      .then((value) => {
        cache.set(key, { value, at: deps.now() });
        failures.delete(key);
        return value;
      })
      .catch((err: unknown) => {
        const error = err instanceof ConnectionUnavailable ? err : new ConnectionUnavailable(key, "unexpected_status");
        failures.set(key, { at: deps.now(), error });
        cache.delete(key);
        deps.warn(`[connections] ${error.message}`);
        throw error;
      })
      .finally(() => pending.delete(key));
    pending.set(key, attempt);
    return attempt;
  }

  return { get };
}

export type ConnectionClient = ReturnType<typeof createConnectionClient>;

export const connections = createConnectionClient();

/** A required field of a connected record; a missing one is a malformed record, never an env fallback. */
export function requireField(key: ConnectionKey, conn: Connection, part: "meta" | "secret", name: string): string {
  const value = conn[part][name]?.trim();
  if (!value) throw new ConnectionUnavailable(key, "malformed");
  return value;
}

const warnedEnv = new Set<string>();

/**
 * Log, once per process and env name, that a deprecated env fallback is in
 * use. Names the variable and the connection that replaces it, never the value.
 */
export function noteLegacyEnv(key: ConnectionKey, names: string[], env: NodeJS.ProcessEnv = process.env, warn: (m: string) => void = console.warn): void {
  for (const name of names) {
    if (!env[name]?.trim() || warnedEnv.has(name)) continue;
    warnedEnv.add(name);
    warn(`[connections] ${name} is a deprecated env fallback; configure the ${key} connection in llm-bawt instead`);
  }
}

/** Test hook: forget which deprecation warnings were already logged. */
export function resetLegacyEnvWarnings(): void {
  warnedEnv.clear();
}

/**
 * Resolve a consumer's config: the llm-bawt connection when it exists,
 * otherwise (404 / no token only) the legacy env reader. Any other outcome
 * throws ConnectionUnavailable, so a broken record never silently becomes
 * a stale env value.
 */
export async function resolveConnection<T>(
  key: ConnectionKey,
  opts: { fromConnection: (conn: Connection) => T; fromEnv: () => T | null; client?: ConnectionClient },
): Promise<T | null> {
  const conn = await (opts.client ?? connections).get(key);
  return conn ? opts.fromConnection(conn) : opts.fromEnv();
}
