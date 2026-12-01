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
import { BROWSER_CHECK_ENTITY_ID, browserCheckExpired } from "./browserCheck";
import { proxyList, resolveClientIp, socketPeer, withClientIp } from "./clientIp";
import { oidcOptions } from "./oidc";

export interface SessionUser {
  /** The llm-bawt profile entity id. */
  entityId: string;
  email: string | null;
  role: string | null;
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
}

export interface AuthRuntimeDeps {
  deployment: AuthDeployment;
  secret: () => Promise<string>;
  oidcSecret?: (providerId: string) => Promise<string>;
  settings: () => Promise<AuthSettingsSnapshot>;
  database: () => Parameters<typeof createAuthInstance>[0]["database"];
  peer?: (c: Context) => string | null;
  now?: () => number;
}

export function createAuthRuntime(deps: AuthRuntimeDeps): AuthRuntime {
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
    const auth = createAuthInstance({ baseURL: deps.deployment.baseURL, secret, settings: snapshot, database: deps.database(), oidc, mcpResources: deps.deployment.mcpResources, passkey: deps.deployment.passkey });
    // Request-driven retry only; no timer or sign-in bypass on an IdP outage.
    current = { revision: snapshot.revision, secret, auth, retryAt: oidc.length === loaded.length ? Infinity : now() + 5_000 };
    return auth;
  }

  async function clientIp(c: Context): Promise<string | null> {
    const { trustedProxies } = await settings();
    return resolveClientIp(peer(c), c.req.header("x-forwarded-for"), proxyList(trustedProxies).list);
  }

  async function sessionUser(c: Context): Promise<SessionLookup> {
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
    const user = result?.user as { entityId?: unknown; email?: unknown; role?: unknown; emailPlaceholder?: unknown } | undefined;
    const entityId = typeof user?.entityId === "string" ? user.entityId.trim() : "";
    if (!entityId) return { status: "none" };
    // Hard cap for minted browser-check sessions, whatever expiresAt says.
    if (browserCheckExpired(entityId, (result?.session as { createdAt?: Date } | undefined)?.createdAt)) return { status: "none" };
    if (entityId === BROWSER_CHECK_ENTITY_ID && user?.role === "admin") return { status: "none" };
    return {
      status: "user",
      user: {
        entityId,
        email: typeof user?.email === "string" && user.emailPlaceholder !== true ? user.email : null,
        role: typeof user?.role === "string" ? user.role : null,
      },
    };
  }

  return { deployment: deps.deployment, getAuth, clientIp, sessionUser };
}

/**
 * The process runtime from the environment. Validates BAWTHUB_AUTH_* (throws
 * on a bad config), so server/index.ts builds it at startup.
 */
export function createProcessAuthRuntime(prisma: PrismaClient, env: NodeJS.ProcessEnv = process.env): AuthRuntime {
  const deployment = authDeployment(env);
  const reader = createSettingsReader(() => prisma);
  return createAuthRuntime({
    deployment,
    secret: secretStore.ensure,
    oidcSecret: secretStore.readOidc,
    settings: reader.get,
    database: () => prismaDatabase(prisma),
  });
}

export { AuthUnavailable, createSecretStore };
