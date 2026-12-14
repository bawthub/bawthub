/**
 * TASK-3041: the operator's side of an install name service (services/lan-names).
 *
 * The service's URL and admin token are stored together as one llm-bawt
 * named secret (`service/lan-names`), so the token never sits in BawtHub's
 * database, a log or a reply. Every call goes server to server; the browser
 * only ever sees the list, the policy and an error code.
 */
import { AuthUnavailable, secretStore } from "./auth/secrets";

export const NAME_SERVICE_SECRET = "lan-names";
export const DEFAULT_NAME_SERVICE_URL = "https://names.bawthub.net";
const TIMEOUT_MS = 8_000;

export type NameServiceError = "not_connected" | "rejected" | "unreachable" | "bad_response" | "invalid" | "not_found" | "deleted";

export class NameServiceFailure extends Error {
  constructor(readonly code: NameServiceError) {
    super(code);
    this.name = "NameServiceFailure";
  }
}

export type NameServiceConnection = { url: string; token: string };

export type IssuedName = {
  id: string;
  name: string;
  aliases: string[];
  status: "active" | "suspended" | "deleted";
  created: number | null;
  seen: number | null;
  country: string | null;
  ip: string | null;
  reason: string | null;
  changed: number | null;
  /** TASK-3220: a deleted name the operator freed for anyone to claim. */
  released?: boolean;
};

export type NamePolicy = { blocked: string[]; reserved: string[]; disclaimer: string };

export type NameList = { suffix: string; enrollment: "open" | "closed"; capacity: number; count: number; names: IssuedName[] };

/** An https origin (no path, query or credentials), or null. */
export function normaliseServiceUrl(input: unknown): string | null {
  if (typeof input !== "string" || input.length > 300) return null;
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return null;
  if (url.pathname !== "/" && url.pathname !== "") return null;
  return url.origin;
}

export function parseConnection(raw: string | null): NameServiceConnection | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as { url?: unknown; token?: unknown };
    const url = normaliseServiceUrl(value.url);
    return url && typeof value.token === "string" && value.token.length >= 32 ? { url, token: value.token } : null;
  } catch {
    return null;
  }
}

const ID = /^i-[a-f0-9]{32}$/;
const isNum = (v: unknown) => v === null || (typeof v === "number" && Number.isFinite(v));
const isStr = (v: unknown) => v === null || typeof v === "string";

export function parseNameList(body: unknown): NameList | null {
  const b = body as Partial<NameList> | null;
  if (!b || typeof b.suffix !== "string" || !Array.isArray(b.names) || typeof b.count !== "number" || typeof b.capacity !== "number") return null;
  const names: IssuedName[] = [];
  for (const row of b.names as Partial<IssuedName>[]) {
    if (!row || typeof row.id !== "string" || !ID.test(row.id) || typeof row.name !== "string") return null;
    const aliases = row.aliases ?? [];
    if (!Array.isArray(aliases) || !aliases.every((a) => typeof a === "string")) return null;
    if (row.status !== "active" && row.status !== "suspended" && row.status !== "deleted") return null;
    if (![row.created, row.seen, row.changed].every(isNum) || ![row.country, row.ip, row.reason].every(isStr)) return null;
    names.push({
      id: row.id, name: row.name, aliases, status: row.status, created: row.created ?? null, seen: row.seen ?? null,
      country: row.country ?? null, ip: row.ip ?? null, reason: row.reason ?? null, changed: row.changed ?? null,
      ...(row.released === true ? { released: true } : {}),
    });
  }
  return { suffix: b.suffix, enrollment: b.enrollment === "open" ? "open" : "closed", capacity: b.capacity, count: b.count, names };
}

export function parsePolicy(body: unknown): NamePolicy | null {
  const p = (body as { policy?: Partial<NamePolicy> } | null)?.policy;
  const words = (list: unknown) => Array.isArray(list) && list.every((w) => typeof w === "string");
  if (!p || !words(p.blocked) || !words(p.reserved) || typeof p.disclaimer !== "string") return null;
  return { blocked: p.blocked as string[], reserved: p.reserved as string[], disclaimer: p.disclaimer };
}

export type NameServiceDeps = {
  fetch: typeof fetch;
  read: () => Promise<string | null>;
  write: (value: string) => Promise<void>;
};

const defaults: NameServiceDeps = {
  fetch: (...args) => fetch(...args),
  read: () => secretStore.readService(NAME_SERVICE_SECRET),
  write: (value) => secretStore.writeService(NAME_SERVICE_SECRET, value),
};

export function createNameServiceClient(deps: NameServiceDeps = defaults) {
  async function connection(): Promise<NameServiceConnection | null> {
    try {
      return parseConnection(await deps.read());
    } catch (err) {
      if (err instanceof AuthUnavailable) throw new NameServiceFailure("unreachable");
      throw err;
    }
  }

  async function call(conn: NameServiceConnection, method: string, path: string, body?: unknown): Promise<unknown> {
    let res: Response;
    try {
      res = await deps.fetch(`${conn.url}/v1/admin${path}`, {
        method,
        headers: { Authorization: `Bearer ${conn.token}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new NameServiceFailure("unreachable");
    }
    const data = (await res.json().catch(() => null)) as { error?: unknown } | null;
    if (res.ok) return data;
    // The service answers a wrong token exactly like an unknown route.
    if (res.status === 404) throw new NameServiceFailure(path.startsWith("/names/") ? "not_found" : "rejected");
    if (res.status === 409) throw new NameServiceFailure("deleted");
    if (res.status === 400) throw new NameServiceFailure("invalid");
    throw new NameServiceFailure("unreachable");
  }

  async function connected(): Promise<NameServiceConnection> {
    const conn = await connection();
    if (!conn) throw new NameServiceFailure("not_connected");
    return conn;
  }

  async function list(conn?: NameServiceConnection): Promise<NameList> {
    const parsed = parseNameList(await call(conn ?? await connected(), "GET", "/names"));
    if (!parsed) throw new NameServiceFailure("bad_response");
    return parsed;
  }

  async function policy(conn?: NameServiceConnection): Promise<NamePolicy> {
    const parsed = parsePolicy(await call(conn ?? await connected(), "GET", "/policy"));
    if (!parsed) throw new NameServiceFailure("bad_response");
    return parsed;
  }

  return {
    connection,
    list,
    policy,
    /** Checks the URL and token against the service before storing them. */
    async connect(input: { url: unknown; token: unknown }): Promise<void> {
      const url = normaliseServiceUrl(input.url);
      const token = typeof input.token === "string" ? input.token.trim() : "";
      if (!url || token.length < 32 || token.length > 512 || /\s/.test(token)) throw new NameServiceFailure("invalid");
      await list({ url, token });
      try {
        await deps.write(JSON.stringify({ url, token }));
      } catch {
        throw new NameServiceFailure("unreachable");
      }
    },
    async setPolicy(next: NamePolicy): Promise<NamePolicy> {
      const parsed = parsePolicy(await call(await connected(), "PUT", "/policy", { policy: next }));
      if (!parsed) throw new NameServiceFailure("bad_response");
      return parsed;
    },
    async suspend(id: string, reason: string): Promise<void> {
      if (!ID.test(id)) throw new NameServiceFailure("not_found");
      await call(await connected(), "POST", `/names/${id}/suspend`, { reason });
    },
    async restore(id: string): Promise<void> {
      if (!ID.test(id)) throw new NameServiceFailure("not_found");
      await call(await connected(), "POST", `/names/${id}/unsuspend`);
    },
    async release(id: string): Promise<void> {
      if (!ID.test(id)) throw new NameServiceFailure("not_found");
      await call(await connected(), "POST", `/names/${id}/release`);
    },
    async remove(id: string, reason: string): Promise<void> {
      if (!ID.test(id)) throw new NameServiceFailure("not_found");
      await call(await connected(), "DELETE", `/names/${id}`, { reason });
    },
  };
}

export const nameService = createNameServiceClient();
