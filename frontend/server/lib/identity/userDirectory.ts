/**
 * User directory (TASK-1337) — the server's view of which user profiles exist,
 * so an unauthenticated request's selected user can be validated instead of
 * trusted. Mirrors the client rules in src/lib/selectedUser.ts.
 *
 * - Source: llm-bawt `GET /v1/profiles?entity_type=user`.
 * - Cached 60s; concurrent loads share one fetch (single-flight).
 * - An id that misses the cache forces one refresh, at most once per 10s, so
 *   a just-created user is accepted without letting garbage ids hammer
 *   llm-bawt.
 * - Fails closed: if llm-bawt can't be read and nothing is cached, callers
 *   get `UserDirectoryUnavailable` (→ 503), never a guessed user.
 */

import { resolveLlmUrl } from "../llmUrl";

/** Same shape as the client's USER_ID_RE (src/lib/selectedUser.ts). */
export const USER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
/** llm-bawt built-ins (placeholder profile, background-job owner) — never people. */
export const RESERVED_USER_IDS: ReadonlySet<string> = new Set(["default", "system"]);

const TTL_MS = 60_000;
const FORCED_REFRESH_INTERVAL_MS = 10_000;

export class UserDirectoryUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UserDirectoryUnavailable";
  }
}

export function isWellFormedUserId(value: unknown): value is string {
  return typeof value === "string" && USER_ID_RE.test(value) && !RESERVED_USER_IDS.has(value);
}

/** Pickable ids by default; setup uses all ids to avoid reusing a service identity. */
export function parseUserIds(payload: unknown, includeServices = false): Set<string> | null {
  const rows = (payload as { profiles?: unknown } | null)?.profiles;
  if (!Array.isArray(rows)) return null;
  const ids = new Set<string>();
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const p = row as Record<string, unknown>;
    if (p.entity_type !== undefined && p.entity_type !== "user") continue;
    // Mirror the picker: a service author must not validate a saved subject.
    if (!includeServices && p.is_service !== undefined && p.is_service !== false) continue;
    if (isWellFormedUserId(p.entity_id)) ids.add(p.entity_id);
  }
  return ids;
}

type Snapshot = { ids: Set<string>; loadedAt: number };

export interface UserDirectory {
  /** True when `id` is a live, pickable user profile. */
  has(id: string): Promise<boolean>;
  /** Number of pickable users (0 ⇒ first-run bootstrap). */
  size(): Promise<number>;
  /** Every pickable user id, sorted. */
  list(): Promise<string[]>;
  /** Drop the cache (after a profile write). */
  invalidate(): void;
}

export function createUserDirectory(
  load: () => Promise<Set<string>>,
  now: () => number = Date.now,
): UserDirectory {
  let snapshot: Snapshot | null = null;
  let lastForcedAt = -Infinity;
  // invalidate() bumps the generation. A load that began before it may have
  // read the pre-write directory, so its result is neither cached nor returned.
  let generation = 0;
  let inflight: { gen: number; promise: Promise<Snapshot> } | null = null;

  const refresh = async (): Promise<Snapshot> => {
    for (;;) {
      if (!inflight || inflight.gen !== generation) {
        const gen = generation;
        const entry = {
          gen,
          promise: load().then((ids) => {
            const next = { ids, loadedAt: now() };
            if (gen === generation) snapshot = next;
            return next;
          }),
        };
        inflight = entry;
        entry.promise
          .finally(() => {
            if (inflight === entry) inflight = null;
          })
          .catch(() => {});
      }
      const entry = inflight;
      const next = await entry.promise;
      if (entry.gen === generation) return next;
    }
  };

  const current = async (): Promise<Snapshot> => {
    if (snapshot && now() - snapshot.loadedAt < TTL_MS) return snapshot;
    try {
      return await refresh();
    } catch (err) {
      throw new UserDirectoryUnavailable(err instanceof Error ? err.message : String(err));
    }
  };

  return {
    async has(id) {
      if (!isWellFormedUserId(id)) return false;
      const snap = await current();
      if (snap.ids.has(id)) return true;
      if (now() - lastForcedAt < FORCED_REFRESH_INTERVAL_MS) return false;
      lastForcedAt = now();
      try {
        return (await refresh()).ids.has(id);
      } catch {
        return false; // the stale snapshot already said no
      }
    },
    async size() {
      return (await current()).ids.size;
    },
    async list() {
      return [...(await current()).ids].sort();
    },
    invalidate() {
      generation += 1;
      snapshot = null;
    },
  };
}

async function loadFromLlmBawt(includeServices = false): Promise<Set<string>> {
  const llmUrl = await resolveLlmUrl();
  const res = await fetch(`${llmUrl}/v1/profiles?entity_type=user`, {
    cache: "no-store",
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`profiles list returned HTTP ${res.status}`);
  const ids = parseUserIds(await res.json(), includeServices);
  if (!ids) throw new Error("profiles list payload is malformed");
  return ids;
}

export const userDirectory: UserDirectory = createUserDirectory(loadFromLlmBawt);

/** Existence is not pickability: a service profile still owns its id. */
export async function userProfileExists(id: string): Promise<boolean> {
  return (await loadFromLlmBawt(true)).has(id);
}
