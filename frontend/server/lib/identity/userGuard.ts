/**
 * User guard (TASK-1337) — runs on every /api/* request after authMiddleware
 * and decides whose request it is. No default user, ever.
 *
 * 1. Authenticated actor (trusted identity proxy) → that user. Always wins.
 * 2. Unauthenticated, policy `anonymous` (prod default; see subject.ts) →
 *    unchanged legacy behavior: no user is set and internal service callers
 *    keep working. Browser traffic on prod always carries an identity.
 * 3. Unauthenticated, policy `selected-subject` (dev/LAN) → the subject named
 *    by `X-BawtHub-Subject` (else the `bawthub-subject` cookie) must be a
 *    live user profile. Otherwise only the bootstrap allowlist passes;
 *    everything else gets the one `user_required` 401. Only for private
 *    sources (TASK-1653, subjectSource.ts): from any other source the picker,
 *    the user list and bootstrap are refused and only the probes pass. A
 *    caller that proved the service token passes first, with no user.
 *
 * With sign-in sessions on (TASK-1467 slice 2) the rules above are replaced:
 * a signed-in session is the only way to be a user. The proxy identity and
 * the picker are ignored, a service caller that proved the service token
 * passes with no user, and only health/logging/the identity probe stay
 * public. If sessions can't be checked (no secret yet), the request gets 503,
 * never a guess.
 *
 * The result is written once with `setRequestUser` (TASK-1467 slice 1);
 * downstream code reads it only through `requestUser` / `boundUser` /
 * `verifiedUser`.
 */

import type { Context, Next } from "hono";
import { getCookie } from "hono/cookie";
import { ANONYMOUS_ENTITY, SUBJECT_HEADER, unauthenticatedSubjectPolicy } from "./subject";
import { readProxyIdentity, setRequestUser, setSignInStatus, userRequired } from "./requestUser";
import { verifiedServiceCaller } from "./serviceCaller";
import { sourceChainAllowed, sourceChainOf, subjectSourceAllowList } from "./subjectSource";
import { isWellFormedUserId, userDirectory, UserDirectoryUnavailable, type UserDirectory } from "./userDirectory";
import type { SessionLookup } from "../auth/runtime";
import { presentedPersonalToken } from "../auth/personalTokens";

export const SUBJECT_COOKIE = "bawthub-subject";

type Route = { method: string; path: string; query: URLSearchParams };

const PROFILE_USER_PATCH_RE = /^\/api\/chat\/proxy\/v1\/profiles\/user\/([^/]+)$/;

/** Needed before anyone is picked: identity probe, the picker's user list, health, logging. */
export function isAlwaysPublic({ method, path, query }: Route): boolean {
  if (method === "GET" && path === "/api/chat/auth") return true;
  if (
    method === "GET" &&
    path === "/api/chat/proxy/v1/profiles" &&
    [...query.keys()].length === 1 &&
    query.getAll("entity_type").length === 1 &&
    query.get("entity_type") === "user"
  ) {
    return true;
  }
  if (method === "GET" && (path === "/api/health" || path.startsWith("/api/health/"))) return true;
  if (method === "POST" && path === "/api/clog") return true;
  if (method === "GET" && path === "/api/v1/tts/providers") return true;
  return false;
}

/** Public with sessions on: no user list (the picker is gone), only probes and logging. */
export function isPublicWithSessions(route: Route): boolean {
  return isAlwaysPublic(route) && route.path !== "/api/chat/proxy/v1/profiles";
}

/** First-run setup calls, allowed only while no user profile exists yet. */
export function isBootstrapRoute({ method, path }: Route): boolean {
  if (method === "GET" && path === "/api/chat/bots") return true;
  if ((method === "GET" || method === "POST") && path === "/api/chat/proxy/v1/setup/first-bot") return true;
  if (method === "GET" && path === "/api/chat/proxy/v1/setup/agent-runtime") return true;
  if (method === "POST" && path === "/api/chat/proxy/v1/setup/seed") return true;
  if (method === "PATCH") {
    const match = PROFILE_USER_PATCH_RE.exec(path);
    if (!match) return false;
    let id: string;
    try {
      id = decodeURIComponent(match[1]);
    } catch {
      return false;
    }
    return isWellFormedUserId(id);
  }
  return false;
}

/** A write that can create, rename or delete a user profile. */
function isProfileWrite(method: string, path: string): boolean {
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return false;
  return (
    path.startsWith("/api/chat/proxy/v1/profiles") ||
    path.startsWith("/api/llm/profiles") ||
    path.startsWith("/api/chat/profiles")
  );
}

function directoryUnavailable(c: Context): Response {
  return c.json({ error: "User directory unavailable", code: "user_directory_unavailable" }, 503);
}

function authUnavailable(c: Context): Response {
  return c.json({ error: "Sign-in is unavailable", code: "auth_unavailable" }, 503);
}

/** Where userGuard learns the signed-in user; absent ⇒ sessions are off. */
export interface SessionSource {
  sessionUser(c: Context): Promise<SessionLookup>;
}

/** The request's network path (peer, forwarded hops); injectable for tests. */
export type SourceChainOf = (c: Context) => (string | null)[];

export function createUserGuard(
  directory: UserDirectory,
  env: NodeJS.ProcessEnv = process.env,
  sessions: SessionSource | null = null,
  sourceOf: SourceChainOf = sourceChainOf,
  tokens: SessionSource | null = null,
) {
  const subjectSources = subjectSourceAllowList(env);
  return async function userGuard(c: Context, next: Next) {
    const method = c.req.method;
    const path = c.req.path;
    const run = async () => {
      await next();
      if (isProfileWrite(method, path) && c.res.status >= 200 && c.res.status < 300) directory.invalidate();
    };

    // A bot llm-bawt admitted to an admin route acts for its turn's user (TASK-3840).
    const caller = verifiedServiceCaller(c);
    if (caller?.kind === "bot" && caller.actingUser) {
      if (sessions) setSignInStatus(c, "none");
      setRequestUser(c, { id: caller.actingUser, email: null, via: "bot" });
      return run();
    }

    if (sessions) {
      // A caller that proved the service token is a bot or job, never a
      // person, so it is admitted before Better Auth is touched: a sign-in
      // outage must not take bot and cron traffic down with it.
      if (verifiedServiceCaller(c)) {
        setSignInStatus(c, "none");
        return run();
      }
      const route = { method, path, query: new URL(c.req.url).searchParams };
      const lookup = await sessions.sessionUser(c);
      setSignInStatus(c, lookup.status);
      if (lookup.status === "user") {
        setRequestUser(c, { id: lookup.user.entityId, email: lookup.user.email, via: "session", role: lookup.user.role });
        return run();
      }
      if (isPublicWithSessions(route)) return run();
      if (lookup.status === "unavailable") return authUnavailable(c);
      return userRequired(c);
    }

    // Sessions off or enroll: a personal connection token (the remote bh CLI)
    // still names its owner on the CLI's routes. A bad or out-of-scope token
    // is refused outright, never treated as an anonymous or picked caller.
    if (tokens && presentedPersonalToken(c.req.header("authorization"))) {
      const lookup = await tokens.sessionUser(c);
      if (lookup.status === "user") {
        setSignInStatus(c, "user");
        setRequestUser(c, { id: lookup.user.entityId, email: lookup.user.email, via: "session", role: null });
        return run();
      }
      if (lookup.status === "unavailable") return authUnavailable(c);
      return userRequired(c);
    }

    const identity = readProxyIdentity(c);
    const actor = identity?.entityId?.trim();
    if (actor && actor !== ANONYMOUS_ENTITY) {
      setRequestUser(c, { id: actor, email: identity?.email ?? null, via: "proxy" });
      return run();
    }
    if (unauthenticatedSubjectPolicy(env) !== "selected-subject") return run();

    // A bot or job that proved the service token is not a person and picks
    // no one; it passes with no user, as it does with sessions on (e.g. the
    // installer's in-container readiness probe).
    if (verifiedServiceCaller(c)) return run();

    // A non-private source never gets to pick a subject (TASK-1653).
    const chain = sourceOf(c);
    if (!sourceChainAllowed(chain, subjectSources)) {
      if (isPublicWithSessions({ method, path, query: new URL(c.req.url).searchParams })) return run();
      console.warn(`[userGuard] selected-subject refused for non-private source ${JSON.stringify(chain)} ${method} ${path}`);
      return userRequired(c);
    }

    // The trusted proxy named someone we couldn't resolve: a picked subject
    // must not stand in for them (TASK-1564). Only the public probes pass.
    if (identity?.presented) {
      return isAlwaysPublic({ method, path, query: new URL(c.req.url).searchParams }) ? run() : userRequired(c);
    }

    const subject = (c.req.header(SUBJECT_HEADER) ?? getCookie(c, SUBJECT_COOKIE) ?? "").trim();
    if (subject) {
      try {
        if (await directory.has(subject)) {
          setRequestUser(c, { id: subject, email: null, via: "picker" });
          return run();
        }
      } catch (err) {
        if (!(err instanceof UserDirectoryUnavailable)) throw err;
        if (!isAlwaysPublic({ method, path, query: new URL(c.req.url).searchParams })) return directoryUnavailable(c);
      }
    }

    const route = { method, path, query: new URL(c.req.url).searchParams };
    if (isAlwaysPublic(route)) return run();
    if (isBootstrapRoute(route)) {
      try {
        if ((await directory.size()) === 0) return run();
      } catch (err) {
        if (err instanceof UserDirectoryUnavailable) return directoryUnavailable(c);
        throw err;
      }
    }
    return userRequired(c);
  };
}

/** The guard with sessions off. */
export const userGuard = createUserGuard(userDirectory);

/** The process guard; pass the session source when sign-in sessions are on. */
export function processUserGuard(sessions: SessionSource | null, enroll = false, tokens: SessionSource | null = null) {
  const guard = createUserGuard(userDirectory, process.env, sessions, sourceChainOf, sessions ? null : tokens);
  return enroll ? withEnrollStatus(guard) : guard;
}

/**
 * Enroll transition (TASK-2426): a sessions-off guard whose requests report
 * sign_in "enroll", so the client lets Settings add passkeys. Identity and
 * operator authority stay exactly as with sessions off.
 */
export function withEnrollStatus(guard: (c: Context, next: Next) => Promise<Response | void>) {
  return async (c: Context, next: Next) => {
    setSignInStatus(c, "enroll");
    return guard(c, next);
  };
}
