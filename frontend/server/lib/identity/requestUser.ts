/**
 * The request's user (TASK-1337; one seam since TASK-1467 slice 1) — the one
 * way a route learns whose data it is acting on.
 *
 * `userGuard` sets the user once per request with `setRequestUser`: the
 * authenticated actor when there is one, otherwise the validated picker
 * selection. Routes never read a user from the client: a client-supplied
 * `userId`/`user_id`/`user` is only checked against this value, and upstream
 * calls always send this value. There is no default user.
 *
 * `via` records how the user was established. Only `verifiedUser` looks at
 * it, for the few decisions that need a proven identity rather than a pick.
 */

import type { Context } from "hono";

export const USER_REQUIRED_HEADER = "X-BawtHub-User-Required";

/** How the request's user was established. */
export type UserVia = "session" | "proxy" | "picker" | "bot";

export interface RequestUserInfo {
  id: string;
  email: string | null;
  via: UserVia;
  /** The signed-in account's role (sessions on); absent for proxy/picker users. */
  role?: string | null;
  /** Their session came from a link or the home network, not a password or passkey. */
  short?: true;
}

/** authMiddleware's output: what a trusted identity proxy asserted. */
export interface ProxyIdentity {
  /** The resolved profile entity id, or null when nothing resolved. */
  entityId: string | null;
  email: string | null;
  /** A trusted identity header was present on the request. */
  presented: boolean;
  /** Who it names couldn't be looked up just now: not the same as "nobody". */
  unavailable?: boolean;
}

/**
 * Context keys for the two identity values. Deliberately distinctive so the
 * seam guard (identitySeam.test.ts) can find any raw use, whatever the
 * receiver is called. Only this module touches them.
 */
export const REQUEST_USER_KEY = "bawthub.requestUser";
export const PROXY_IDENTITY_KEY = "bawthub.proxyIdentity";
export const SIGN_IN_STATUS_KEY = "bawthub.signInStatus";

/**
 * BawtHub sign-in for this request (TASK-1467 slice 2b): "off" when the
 * deployment has sessions off, else the session lookup's outcome. Reported by
 * the identity probe so the client knows which screen to show.
 */
export type SignInStatus = "off" | "user" | "none" | "unavailable" | "enroll";

/** The single 401 shape for "no valid user"; the client clears its selection on it. */
export function userRequired(c: Context): Response {
  c.header(USER_REQUIRED_HEADER, "1");
  return c.json({ error: "Select a user", code: "user_required" }, 401);
}

export function userMismatch(c: Context): Response {
  return c.json({ error: "User mismatch", code: "user_mismatch" }, 403);
}

/** The one writer of the request user (userGuard, and test fixtures standing in for it). */
export function setRequestUser(c: Context, user: RequestUserInfo): void {
  const id = user.id.trim();
  if (!id) throw new Error("setRequestUser: empty user id");
  c.set(REQUEST_USER_KEY, { ...user, id });
}

/** The one writer of the proxy identity (authMiddleware). */
export function setProxyIdentity(c: Context, identity: ProxyIdentity): void {
  c.set(PROXY_IDENTITY_KEY, identity);
}

/** The proxy's raw assertion; only userGuard turns it into the request user. */
export function readProxyIdentity(c: Context): ProxyIdentity | null {
  return (c.get(PROXY_IDENTITY_KEY) as ProxyIdentity | undefined) ?? null;
}

/** The one writer of the sign-in status (userGuard with sessions on; index.ts in enroll mode). */
export function setSignInStatus(c: Context, status: Exclude<SignInStatus, "off">): void {
  c.set(SIGN_IN_STATUS_KEY, status);
}

/** This request's sign-in status; unset means sessions are off. */
export function signInStatus(c: Context): SignInStatus {
  return (c.get(SIGN_IN_STATUS_KEY) as SignInStatus | undefined) ?? "off";
}

function userInfo(c: Context): RequestUserInfo | null {
  return (c.get(REQUEST_USER_KEY) as RequestUserInfo | undefined) ?? null;
}

/** The guard-resolved user, or null when this request has none. */
export function requestUser(c: Context): string | null {
  return userInfo(c)?.id ?? null;
}

/** How the request's user was established, or null when it has none. */
export function requestUserVia(c: Context): UserVia | null {
  return userInfo(c)?.via ?? null;
}

/** Whether they signed in with a password or passkey, not a link or the home network. */
export function requestUserSignedInThemselves(c: Context): boolean {
  const user = userInfo(c);
  return user?.via === "session" && !user.short;
}

/** The user on a route that is only reached with one (a guard has already refused the rest). */
export function guardedUser(c: Context): string {
  const user = requestUser(c);
  if (!user) throw new Error("this route was reached without a user");
  return user;
}

/**
 * Operator authority for this request (TASK-2264). It always needs a user. A
 * bot admitted to an admin route by llm-bawt (via "bot", TASK-3840) has it.
 * Sessions off keeps today's single-operator trust: every resolved user is
 * the operator. Sessions on requires a signed-in account with the admin role.
 * Routes don't ask this: middleware/routeGuard.ts does, from the route's rule.
 */
export function requestUserIsAdmin(c: Context): boolean {
  const user = userInfo(c);
  if (!user) return false;
  // enroll keeps sessions-off identity, so it keeps sessions-off authority too.
  const status = signInStatus(c);
  if (status === "off" || status === "enroll") return true;
  return user.via === "bot" || (user.via === "session" && user.role === "admin");
}

/** The request user only when an identity proved it (not a picker selection). */
export function verifiedUser(c: Context): RequestUserInfo | null {
  const user = userInfo(c);
  return user && user.via !== "picker" ? user : null;
}

/**
 * A trusted identity header was presented but resolved to no user. Callers
 * that must not fall back to a picked user on a failed proxy identity check this.
 */
export function proxyIdentityFailed(c: Context): boolean {
  // A signed-in session outranks any proxy assertion (TASK-1467).
  if (userInfo(c)?.via === "session") return false;
  const identity = readProxyIdentity(c);
  return !!identity?.presented && !identity.entityId;
}

/** Client-supplied user values that are present (non-empty strings). */
function suppliedValues(values: readonly unknown[]): string[] {
  const out: string[] = [];
  for (const value of values) {
    if (value === undefined || value === null) continue;
    if (typeof value !== "string") {
      out.push(String(value)); // non-strings can never equal a user id → mismatch
      continue;
    }
    const trimmed = value.trim();
    if (trimmed) out.push(trimmed);
  }
  return out;
}

/**
 * The request's user, after checking every client-supplied user value against
 * it. Returns the user, or the Response to send: 401 with no user, 403 when a
 * supplied value names someone else.
 */
export function boundUser(c: Context, ...supplied: unknown[]): string | Response {
  const user = requestUser(c);
  if (!user) return userRequired(c);
  if (suppliedValues(supplied).some((value) => value !== user)) return userMismatch(c);
  return user;
}
