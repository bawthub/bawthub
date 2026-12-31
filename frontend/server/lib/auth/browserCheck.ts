/**
 * Bot browser checks with sign-in sessions on (TASK-1659).
 *
 * Bots verify UI in a real browser, but must never hold an operator's
 * credential. Instead one dedicated, non-admin account ("browser-check") has
 * no password, passkey or linked account, so nobody can sign in as it. A
 * service caller (the bearer, on the internal port only) asks for a one-use
 * link named after the requesting bot, and the browser that opens it gets a
 * short-lived session as cookies. The bot is handed only the link: whatever a
 * tool returns goes to the bot's model provider, and a session cookie must
 * not (TASK-5023).
 *
 * Limits:
 * - The session lasts at most BROWSER_CHECK_TTL_S from creation. Better Auth
 *   would refresh it on use, so the mint also sets the signed "don't remember"
 *   cookie (no refresh), and sessionUser() enforces the cap from createdAt
 *   regardless of expiresAt.
 * - The account is never admin and never an owner: the owner claim refuses
 *   this id, and minting refuses an account that somehow has the admin role.
 * - Banning the account turns it off, for links already handed out too.
 * - Every mint is audited: the session's userAgent records the bot, and the
 *   server log names the bot, the session id and the expiry.
 */
import { makeSignature } from "better-auth/crypto";
import type { PrismaClient } from "@prisma/client";
import type { AuthInstance } from "./instance";
import { HOME_SESSION_AGENT } from "./homeNetwork";
import { issueOneUseToken, spendOneUseToken } from "./oneUseToken";

/** The product's own reserved account id, not deployment data. */
export const BROWSER_CHECK_ENTITY_ID = "browser-check";
const BROWSER_CHECK_EMAIL = "browser-check@bawthub.invalid";
export const BROWSER_CHECK_TTL_S = 60 * 60;
export const BROWSER_CHECK_AGENT_PREFIX = "browser-check:";
export const BROWSER_CHECK_LINK_PATH = "/api/auth/browser-check";
/** Long enough to write a check script and have it wait its turn. */
export const BROWSER_CHECK_LINK_TTL_S = 5 * 60;
const LINK_PURPOSE = "browser-check-link";
/** userAgent of sessions minted by owner enroll links (ownerEnroll.ts). */
export const ENROLL_SESSION_AGENT = "owner-enroll-link";

/** True for a server-minted short session (mintShortSession); its expiry never extends. */
export function isShortSessionAgent(userAgent: unknown): boolean {
  return typeof userAgent === "string"
    && (userAgent === ENROLL_SESSION_AGENT || userAgent === HOME_SESSION_AGENT || userAgent.startsWith(BROWSER_CHECK_AGENT_PREFIX));
}

/**
 * Better Auth session update.before hook: a short session's expiresAt can
 * only move earlier. The "don't remember" cookie is client-held, so a caller
 * that drops it would otherwise get the 30-day refresh; this is the
 * server-side cap. `current` is the session being updated (get-session sets
 * it on the endpoint context before refreshing).
 */
export function capShortSessionUpdate(
  data: Record<string, unknown>,
  current: { userAgent?: unknown; expiresAt?: unknown } | null | undefined,
): { data: Record<string, unknown> } | undefined {
  if (!current || !isShortSessionAgent(current.userAgent) || data.expiresAt == null) return undefined;
  const cap = new Date(current.expiresAt as string | Date);
  const wanted = new Date(data.expiresAt as string | Date);
  if (Number.isNaN(cap.valueOf()) || !(wanted > cap)) return undefined;
  return { data: { ...data, expiresAt: cap } };
}

export class BrowserCheckError extends Error {
  constructor(readonly status: 400 | 403 | 409, readonly code: string, message: string) {
    super(message);
  }
}

/** True when this session of this account is past the browser-check cap. */
export function browserCheckExpired(entityId: string, createdAt: Date | string | undefined, now = Date.now()): boolean {
  if (entityId !== BROWSER_CHECK_ENTITY_ID) return false;
  const created = createdAt ? new Date(createdAt).valueOf() : NaN;
  return !Number.isFinite(created) || now - created > BROWSER_CHECK_TTL_S * 1000;
}

export interface MintedCookie {
  name: string;
  value: string;
  path: string;
  httpOnly: boolean;
  secure: boolean;
  sameSite: "Lax" | "Strict" | "None";
  /** Unix seconds. */
  expires: number;
}

export interface BrowserCheckSession {
  entityId: string;
  sessionId: string;
  expiresAt: string;
  cookies: MintedCookie[];
}

function sameSite(value: unknown): MintedCookie["sameSite"] {
  const v = typeof value === "string" ? value.toLowerCase() : "";
  return v === "strict" ? "Strict" : v === "none" ? "None" : "Lax";
}

/** The account's row id, creating it on first use; refused when it is an admin or turned off. */
async function browserCheckAccount(auth: AuthInstance, db: Pick<PrismaClient, "authUser">): Promise<string> {
  const ctx = await auth.$context;
  let user = await db.authUser.findUnique({ where: { entityId: BROWSER_CHECK_ENTITY_ID }, select: { id: true, role: true, banned: true } });
  if (!user) {
    try {
      // No password and no account: this identity can only be minted here.
      const created = await ctx.internalAdapter.createUser({
        name: "Browser check",
        email: BROWSER_CHECK_EMAIL,
        emailVerified: false,
        emailPlaceholder: true,
        entityId: BROWSER_CHECK_ENTITY_ID,
        role: "user",
      }, { method: "admin" });
      user = { id: created.id, role: "user", banned: false };
    } catch (err) {
      user = await db.authUser.findUnique({ where: { entityId: BROWSER_CHECK_ENTITY_ID }, select: { id: true, role: true, banned: true } });
      if (!user) throw err;
    }
  }
  if (user.role === "admin") throw new BrowserCheckError(409, "browser_check_admin", "The browser-check account has the admin role; refusing to mint");
  if (user.banned) throw new BrowserCheckError(403, "browser_check_disabled", "The browser-check account is disabled");
  return user.id;
}

/** A one-use link (path and query) that signs the browser opening it in as the browser-check account. */
export async function issueBrowserCheckLink(
  auth: AuthInstance,
  db: Pick<PrismaClient, "authUser" | "authVerification">,
  botId: string,
  now: () => Date = () => new Date(),
): Promise<{ entityId: string; path: string; linkExpiresAt: string }> {
  await browserCheckAccount(auth, db);
  // Links nobody opened are otherwise never removed.
  await db.authVerification.deleteMany({ where: { identifier: { startsWith: `${LINK_PURPOSE}:` }, expiresAt: { lte: now() } } });
  const expiresAt = new Date(now().valueOf() + BROWSER_CHECK_LINK_TTL_S * 1000);
  const token = await issueOneUseToken(db, LINK_PURPOSE, expiresAt, botId);
  return { entityId: BROWSER_CHECK_ENTITY_ID, path: `${BROWSER_CHECK_LINK_PATH}?t=${token}`, linkExpiresAt: expiresAt.toISOString() };
}

/** Spend a link for a session of the bot it was made for. */
export async function redeemBrowserCheckLink(
  auth: AuthInstance,
  db: Pick<PrismaClient, "authUser" | "authVerification">,
  token: string,
  log?: (m: string) => void,
): Promise<BrowserCheckSession> {
  const link = await spendOneUseToken(db, LINK_PURPOSE, token, new Date());
  if (!link) throw new BrowserCheckError(400, "invalid_link", "This sign-in link is not valid, expired, or was already used. Call browser_check_session for a new one.");
  return mintBrowserCheckSession(auth, db, link.subject, log);
}

export async function mintBrowserCheckSession(
  auth: AuthInstance,
  db: Pick<PrismaClient, "authUser">,
  botId: string,
  log: (m: string) => void = console.log,
  now: () => Date = () => new Date(),
): Promise<BrowserCheckSession> {
  const userId = await browserCheckAccount(auth, db);
  const expiresAt = new Date(now().valueOf() + BROWSER_CHECK_TTL_S * 1000);
  const minted = await mintShortSession(auth, userId, expiresAt, `${BROWSER_CHECK_AGENT_PREFIX}${botId}`);
  log(`[auth] browser-check session ${minted.sessionId} minted for bot ${botId}, expires ${expiresAt.toISOString()}`);
  return { entityId: BROWSER_CHECK_ENTITY_ID, sessionId: minted.sessionId, expiresAt: expiresAt.toISOString(), cookies: minted.cookies };
}

/**
 * A server-minted session for an existing user that ends at expiresAt: the
 * signed "don't remember" cookie stops Better Auth refreshing it on use.
 * Shared by browser-check and owner enroll links (ownerEnroll.ts).
 */
export async function mintShortSession(
  auth: AuthInstance,
  userId: string,
  expiresAt: Date,
  userAgent: string,
): Promise<{ sessionId: string; cookies: MintedCookie[] }> {
  const ctx = await auth.$context;
  const session = await ctx.internalAdapter.createSession(userId, true, { expiresAt, userAgent, ipAddress: "" }, true);
  return {
    sessionId: session.id,
    cookies: [
      await signedCookie(ctx, ctx.authCookies.sessionToken.name, session.token, expiresAt),
      await signedCookie(ctx, ctx.authCookies.dontRememberToken.name, "true", expiresAt),
    ],
  };
}

async function signedCookie(ctx: Awaited<AuthInstance["$context"]>, name: string, value: string, expiresAt: Date): Promise<MintedCookie> {
  const attrs = ctx.authCookies.sessionToken.attributes;
  return {
    name,
    value: `${value}.${await makeSignature(value, ctx.secret)}`,
    path: attrs.path || "/",
    httpOnly: attrs.httpOnly ?? true,
    secure: attrs.secure ?? false,
    sameSite: sameSite(attrs.sameSite),
    expires: Math.floor(expiresAt.valueOf() / 1000),
  };
}

/** userAgent of the desktop and phone apps' own sessions (shellHandoff.ts). */
export const DESKTOP_SESSION_AGENT = "BawtHub desktop app";
export const PHONE_SESSION_AGENT = "BawtHub phone app";

/**
 * A session of its own for the desktop or phone app, for the person already
 * signed in by `from` (TASK-3949). A short session hands on only its own end
 * and cap, so this can't be used to stretch one.
 */
export async function mintDesktopSession(
  auth: AuthInstance,
  userId: string,
  from: { expiresAt: Date | string; userAgent?: string | null },
  agent = DESKTOP_SESSION_AGENT,
): Promise<MintedCookie[]> {
  if (isShortSessionAgent(from.userAgent)) {
    return (await mintShortSession(auth, userId, new Date(from.expiresAt), from.userAgent as string)).cookies;
  }
  const ctx = await auth.$context;
  const session = await ctx.internalAdapter.createSession(userId, false, { userAgent: agent, ipAddress: "" });
  return [await signedCookie(ctx, ctx.authCookies.sessionToken.name, session.token, new Date(session.expiresAt))];
}
