/**
 * The process's sign-in runtime (TASK-1467 slice 2): the deployment config,
 * the session secret and the settings, tied together into getAuth() and
 * sessionUser().
 *
 * Fails closed. With sessions on, a missing secret or unreadable settings
 * make getAuth() throw AuthUnavailable (→ 503) and sessionUser() report the
 * outage, so no request is treated as signed in by accident.
 */

import type { Context } from "hono";
import type { PrismaClient } from "@prisma/client";
import { authDeployment, type AuthDeployment } from "./deployment";
import { AuthUnavailable, createSecretStore, secretStore } from "./secrets";
import { createSettingsReader, type AuthSettingsSnapshot } from "./settings";
import { createAuthInstance, prismaDatabase, type AuthInstance } from "./instance";
import { BROWSER_CHECK_ENTITY_ID, browserCheckExpired, isShortSessionAgent } from "./browserCheck";
import { proxyList, resolveClientIp, socketPeer, withClientIp } from "./clientIp";
import { oidcOptions } from "./oidc";
import { presentedPersonalToken, resolvePersonalToken } from "./personalTokens";
import { androidPasskeyOrigins, createShellAppSource } from "../shellAppBuild";

export interface SessionUser {
  /** The llm-bawt profile entity id. */
  entityId: string;
  email: string | null;
  role: string | null;
  /** A session a link, the home network or another admin opened, not their password or passkey (browserCheck.ts). */
  short?: true;
}

export type SessionLookup =
  | { status: "none" }
  | { status: "user"; user: SessionUser }
  | { status: "unavailable" };

export interface AuthRuntime {
  deployment: AuthDeployment;
  /** The instance for the current settings revision. Throws AuthUnavailable. */
  getAuth(): Promise<AuthInstance>;
  /** The computed client IP for this request (socket peer + trusted proxies). */
  clientIp(c: Context): Promise<string | null>;
  /** The signed-in user for this request, if any. */
  sessionUser(c: Context): Promise<SessionLookup>;
  /** Call before handling a passkey made in the Android app, so its origin is accepted. */
  allowAppPasskeys(): Promise<void>;
}

export interface AuthRuntimeDeps {
  deployment: AuthDeployment;
  secret: () => Promise<string>;
  oidcSecret?: (providerId: string) => Promise<string>;
  settings: () => Promise<AuthSettingsSnapshot>;
  database: () => Parameters<typeof createAuthInstance>[0]["database"];
  peer?: (c: Context) => string | null;
  now?: () => number;
  /**
   * TASK-3367: a personal connection token (`Authorization: Bearer bhpat_…`)
   * signs its owner in, so the bh CLI on another machine can use the API.
   * Null for an unknown, revoked or banned token.
   */
  personalToken?: (token: string) => Promise<SessionUser | null>;
  /** Passkey origins of the Android app this server offers (shellAppBuild.ts androidPasskeyOrigins). */
  appPasskeyOrigins?: () => Promise<string[]>;
}

export function createAuthRuntime(deps: AuthRuntimeDeps): AuthRuntime {
  // Shared with every instance, which reads it at each ceremony.
  const passkeyOrigins = deps.deployment.sessions ? [new URL(deps.deployment.baseURL).origin] : [];
  let current: { revision: number; secret: string; auth: AuthInstance; retryAt: number } | null = null;
  const peer = deps.peer ?? socketPeer;
  const now = deps.now ?? Date.now;

  async function settings(): Promise<AuthSettingsSnapshot> {
    try {
      return await deps.settings();
    } catch (err) {
      throw new AuthUnavailable(`sign-in settings unavailable: ${(err as Error).message}`);
    }
  }

  async function getAuth(): Promise<AuthInstance> {
    if (!deps.deployment.sessions) throw new AuthUnavailable("sign-in sessions are off");
    const [secret, snapshot] = await Promise.all([deps.secret(), settings()]);
    if (current && current.revision === snapshot.revision && current.secret === secret && now() < current.retryAt) return current.auth;
    const loaded = await Promise.all((snapshot.oidcProviders ?? []).map(async (provider) => {
      try {
        if (!deps.oidcSecret) throw new AuthUnavailable("OIDC secret reader unavailable");
        return oidcOptions(provider, await deps.oidcSecret(provider.providerId));
      } catch {
        // Optional federation must never disable local recovery. Do not log the
        // exception: a transport or secret-store error may contain credentials.
        console.warn("[auth] OIDC provider unavailable; local sign-in remains enabled");
        return null;
      }
    }));
    const oidc = loaded.filter((provider) => provider !== null);
    const auth = createAuthInstance({ baseURL: deps.deployment.baseURL, secret, settings: snapshot, database: deps.database(), oidc, mcpResources: deps.deployment.mcpResources, passkey: deps.deployment.passkey, passkeyOrigins });
    // Request-driven retry only; no timer or sign-in bypass on an IdP outage.
    current = { revision: snapshot.revision, secret, auth, retryAt: oidc.length === loaded.length ? Infinity : now() + 5_000 };
    return auth;
  }

  async function clientIp(c: Context): Promise<string | null> {
    const { trustedProxies } = await settings();
    return resolveClientIp(peer(c), c.req.header("x-forwarded-for"), proxyList(trustedProxies).list);
  }

  async function sessionUser(c: Context): Promise<SessionLookup> {
    const presented = presentedPersonalToken(c.req.header("authorization"));
    if (presented) {
      // The token is the whole credential: a bad one never falls back to a cookie.
      // A token is good for the bh CLI's routes only, never as an admin, so a
      // token issued for MCP gains nothing else (TASK-3367 review).
      if (!deps.personalToken || !personalTokenRoute(c.req.method, c.req.path)) return { status: "none" };
      try {
        const user = await deps.personalToken(presented);
        return user ? { status: "user", user: { ...user, role: null } } : { status: "none" };
      } catch (err) {
        console.error(`[auth] personal token lookup failed: ${(err as Error).message}`);
        return { status: "unavailable" };
      }
    }
    if (!deps.deployment.sessions) return { status: "none" };
    let auth: AuthInstance;
    let ip: string | null;
    try {
      [auth, ip] = await Promise.all([getAuth(), clientIp(c)]);
    } catch (err) {
      if (err instanceof AuthUnavailable) return { status: "unavailable" };
      throw err;
    }
    let result: Awaited<ReturnType<AuthInstance["api"]["getSession"]>>;
    try {
      result = await auth.api.getSession({ headers: withClientIp(c.req.raw.headers, ip) });
    } catch (err) {
      // Better Auth itself failing (e.g. its database) is an outage, not a
      // missing session: report it so callers fail closed with 503.
      console.error(`[auth] session lookup failed: ${(err as Error).message}`);
      return { status: "unavailable" };
    }
    const session = result?.session as { createdAt?: Date; userAgent?: unknown; impersonatedBy?: unknown } | undefined;
    const user = result?.user as { entityId?: unknown; email?: unknown; role?: unknown; emailPlaceholder?: unknown } | undefined;
    const entityId = typeof user?.entityId === "string" ? user.entityId.trim() : "";
    if (!entityId) return { status: "none" };
    // Hard cap for minted browser-check sessions, whatever expiresAt says.
    if (browserCheckExpired(entityId, session?.createdAt)) return { status: "none" };
    if (entityId === BROWSER_CHECK_ENTITY_ID && user?.role === "admin") return { status: "none" };
    return {
      status: "user",
      user: {
        entityId,
        email: typeof user?.email === "string" && user.emailPlaceholder !== true ? user.email : null,
        role: typeof user?.role === "string" ? user.role : null,
        ...(isShortSessionAgent(session?.userAgent) || session?.impersonatedBy ? { short: true as const } : {}),
      },
    };
  }

  async function allowAppPasskeys(): Promise<void> {
    const app = (await deps.appPasskeyOrigins?.()) ?? [];
    // Replaces the previous app origins; the site's own stays first.
    passkeyOrigins.splice(1, passkeyOrigins.length, ...app);
  }

  return { deployment: deps.deployment, getAuth, clientIp, sessionUser, allowAppPasskeys };
}

/**
 * The process runtime from the environment. Validates BAWTHUB_AUTH_* (throws
 * on a bad config), so server/index.ts builds it at startup.
 */
export function createProcessAuthRuntime(prisma: PrismaClient, env: NodeJS.ProcessEnv = process.env): AuthRuntime {
  const deployment = authDeployment(env);
  const reader = createSettingsReader(() => prisma);
  const phoneApp = createShellAppSource(env);
  return createAuthRuntime({
    deployment,
    secret: secretStore.ensure,
    oidcSecret: secretStore.readOidc,
    settings: reader.get,
    database: () => prismaDatabase(prisma),
    personalToken: (token) => personalTokenUser(prisma, token),
    appPasskeyOrigins: async () => androidPasskeyOrigins(await phoneApp.build()),
  });
}

/**
 * What a personal connection token may call on the web API: the bh CLI's
 * chat, history and read-only status calls (deploy/bh-chat.cjs). Everything
 * else needs a browser session.
 */
const PERSONAL_TOKEN_ROUTES: [string, RegExp][] = [
  ["GET", /^\/api\/chat\/auth$/],
  ["POST", /^\/api\/llm\/chat\/completions$/],
  ["GET", /^\/api\/llm\/history$/],
  ["DELETE", /^\/api\/llm\/history$/],
  ["GET", /^\/api\/llm\/models$/],
  ["GET", /^\/api\/llm\/tool-calls$/],
  ["GET", /^\/api\/llm\/inter-bot-deliveries\/[A-Za-z0-9_-]+\/reply$/],
  ["GET", /^\/api\/llm\/jobs(\/runs)?$/],
  ["GET", /^\/api\/llm\/status$/],
];

export function personalTokenRoute(method: string, path: string): boolean {
  return PERSONAL_TOKEN_ROUTES.some(([m, re]) => m === method && re.test(path));
}

type TokenDb = Pick<PrismaClient, "authUser" | "authPersonalToken">;

/** The signed-in user a personal connection token stands for, or null. */
export async function personalTokenUser(db: TokenDb, token: string): Promise<SessionUser | null> {
  const found = await resolvePersonalToken(db, token);
  if (!found) return null;
  const user = await db.authUser.findUnique({
    where: { id: found.userId },
    select: { entityId: true, email: true, emailPlaceholder: true, role: true, banned: true },
  });
  const entityId = user?.entityId?.trim();
  if (!user || user.banned || !entityId || entityId === BROWSER_CHECK_ENTITY_ID) return null;
  return { entityId, email: user.emailPlaceholder ? null : user.email ?? null, role: user.role ?? null };
}

export { AuthUnavailable, createSecretStore };
