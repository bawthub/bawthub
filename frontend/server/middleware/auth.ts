/**
 * Auth middleware — resolves entity_id from reverse-proxy headers.
 *
 *   1. Read the identity the sign-in proxy proved (lib/identity/headerTrust.ts)
 *   2. An email: look up its entity_id via llm-bawt /v1/profiles/lookup (cached 5 min; when
 *      llm-bawt can't answer, the last known answer, else "unavailable")
 *      Anything else is the entity_id itself.
 *
 * Without a proven header there is no identity, and userGuard resolves the
 * user from the validated picker selection where that is allowed.
 *
 * Sets `proxyIdentity` (TASK-1467 slice 1). Only userGuard turns it into the
 * request user; route code never reads it.
 */

import type { Context, Next } from "hono";
import { llmFetch } from "../lib/llmFetch";
import { provenProxyIdentity } from "../lib/identity/headerTrust";
import { setProxyIdentity, type ProxyIdentity } from "../lib/identity/requestUser";
import { ANONYMOUS_ENTITY } from "../lib/identity/subject";

// In-process cache — profile mappings don't change often.
const profileCache = new Map<
  string,
  { entityId: string; expiresAt: number }
>();
const CACHE_TTL_MS = 5 * 60 * 1000;
const LOOKUP_TIMEOUT_MS = 5_000;

/** Drop the remembered emails, once one may name a deleted person. */
export function forgetProfileEmails(): void {
  profileCache.clear();
}

/** llm-bawt couldn't say whose email this is. Never treat it as "nobody". */
export class IdentityLookupUnavailable extends Error {
  constructor(cause: unknown) {
    super("profile lookup by email failed", { cause });
    this.name = "IdentityLookupUnavailable";
  }
}

/**
 * The profile with this email, or null when there is none. When llm-bawt can't
 * answer, the last known profile is used however old it is; with none known,
 * throws IdentityLookupUnavailable.
 */
export async function lookupEntityByEmail(
  email: string,
): Promise<string | null> {
  const cached = profileCache.get(email);
  if (cached && cached.expiresAt > Date.now()) return cached.entityId;

  try {
    const res = await llmFetch(null,
      `/v1/profiles/lookup?email=${encodeURIComponent(email)}`,
      { timeoutMs: LOOKUP_TIMEOUT_MS },
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as { found?: boolean; entity_id?: string };
    if (!data.found || !data.entity_id) {
      profileCache.delete(email);
      return null;
    }
    profileCache.set(email, { entityId: data.entity_id, expiresAt: Date.now() + CACHE_TTL_MS });
    return data.entity_id;
  } catch (err) {
    if (cached) return cached.entityId;
    console.error(`[auth] profile lookup by email failed: ${(err as Error).message}`);
    throw new IdentityLookupUnavailable(err);
  }
}

export async function authMiddleware(c: Context, next: Next) {
  setProxyIdentity(c, await resolveProxyIdentity(c));
  await next();
}

/**
 * Who the sign-in proxy proved this request is from. Also used by the owner passkey bootstrap
 * (TASK-2426), which is mounted before this middleware.
 */
export async function resolveProxyIdentity(c: Context): Promise<ProxyIdentity> {
  const identity = provenProxyIdentity(c);
  if (!identity) return { entityId: null, email: null, presented: false };
  if (!identity.includes("@")) {
    return { entityId: identity === ANONYMOUS_ENTITY ? null : identity, email: null, presented: true };
  }
  try {
    return { entityId: await lookupEntityByEmail(identity), email: identity, presented: true };
  } catch (err) {
    if (!(err instanceof IdentityLookupUnavailable)) throw err;
    return { entityId: null, email: identity, presented: true, unavailable: true };
  }
}

/**
 * The identity middleware for this deployment. With sign-in sessions on
 * (TASK-1467) the forwarded headers are never read: the session is the only
 * identity, so an unresolved proxy email can't veto a signed-in user.
 */
export function createAuthMiddleware({ sessions }: { sessions: boolean }) {
  if (!sessions) return authMiddleware;
  return async function noProxyIdentity(c: Context, next: Next) {
    setProxyIdentity(c, { entityId: null, email: null, presented: false });
    await next();
  };
}
