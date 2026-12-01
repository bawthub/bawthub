/**
 * Auth middleware — resolves entity_id from reverse-proxy headers.
 *
 * Ported from frontend/src/app/api/chat/auth/route.ts and
 * frontend/src/lib/auth.ts. Same logic:
 *
 *   1. Extract email from x-forwarded-email / x-auth-request-email / remote-email
 *   2. Look up entity_id via llm-bawt /v1/profiles/lookup (cached 5 min)
 *   3. Fall back to raw user header or "_anonymous"
 *
 * Headers are read only when BAWTHUB_IDENTITY_HEADERS resolves to trusted
 * (lib/identity/headerTrust.ts); otherwise every request is "_anonymous" and
 * userGuard resolves the user from the validated picker selection.
 *
 * Sets `proxyIdentity` (TASK-1467 slice 1). Only userGuard turns it into the
 * request user; route code never reads it.
 */

import type { Context, Next } from "hono";
import { resolveLlmUrl } from "../lib/llmUrl";
import { identityHeadersTrusted } from "../lib/identity/headerTrust";
import { setProxyIdentity, type ProxyIdentity } from "../lib/identity/requestUser";
import { ANONYMOUS_ENTITY } from "../lib/identity/subject";

// In-process cache — profile mappings don't change often.
const profileCache = new Map<
  string,
  { entityId: string; expiresAt: number }
>();
const CACHE_TTL_MS = 5 * 60 * 1000;

export async function lookupEntityByEmail(
  email: string,
): Promise<string | null> {
  const cached = profileCache.get(email);
  if (cached && cached.expiresAt > Date.now()) return cached.entityId;

  try {
    const llmUrl = await resolveLlmUrl();
    const res = await fetch(
      `${llmUrl}/v1/profiles/lookup?email=${encodeURIComponent(email)}`,
      { cache: "no-store" },
    );
    if (res.ok) {
      const data = (await res.json()) as { found?: boolean; entity_id?: string };
      if (data.found && data.entity_id) {
        profileCache.set(email, {
          entityId: data.entity_id,
          expiresAt: Date.now() + CACHE_TTL_MS,
        });
        return data.entity_id;
      }
    }
  } catch {
    // lookup failed
  }
  return null;
}

export async function authMiddleware(c: Context, next: Next) {
  setProxyIdentity(c, await resolveProxyIdentity(c));
  await next();
}

/**
 * What the trusted identity proxy asserted for this request. Forwarded
 * identity headers are only believed behind a trusted identity proxy
 * (TASK-1337); on the LAN dev host anyone can set them, so there the answer
 * is always "no identity". Also used by the owner passkey bootstrap
 * (TASK-2426), which is mounted before this middleware.
 */
export async function resolveProxyIdentity(c: Context): Promise<ProxyIdentity> {
  if (!identityHeadersTrusted()) return { entityId: null, email: null, presented: false };

  const email =
    c.req.header("x-forwarded-email") ||
    c.req.header("x-auth-request-email") ||
    c.req.header("remote-email") ||
    null;

  const rawUser =
    c.req.header("x-forwarded-user") ||
    c.req.header("x-auth-request-user") ||
    c.req.header("remote-user") ||
    email ||
    null;

  let entityId = "_anonymous";

  // Try profile lookup if we have an email
  if (email) {
    const resolved = await lookupEntityByEmail(email);
    if (resolved) {
      entityId = resolved;
    }
  }

  // Use raw user if it's not an email and we didn't resolve one
  if (entityId === "_anonymous" && rawUser && !rawUser.includes("@")) {
    entityId = rawUser;
  }

  return {
    entityId: entityId === ANONYMOUS_ENTITY ? null : entityId,
    email,
    presented: !!(email || rawUser),
  };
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
