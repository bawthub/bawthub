/**
 * Sign-in routes (TASK-1467 slice 2). Mounted before authMiddleware and
 * userGuard: they establish identity rather than consume it.
 *
 *   ALL  /api/auth/*         Better Auth (sign-in, sign-out, session, admin)
 *   GET  /api/setup/owner    first-run state: absent | pending | claimed | done
 *   POST /api/setup/owner    {code, name, email, password} → the owner account
 *
 * With sessions off both prefixes answer 404, exactly as before this slice.
 */

import { Hono, type Context } from "hono";
import { listConnectedApps, revokeConnectedApp } from "../lib/auth/connectedApps";
import { cleanTokenName, listPersonalTokens, mintPersonalToken, revokePersonalToken } from "../lib/auth/personalTokens";
import type { PrismaClient } from "@prisma/client";
import { llmFetch } from "../lib/llmFetch";
import { userDirectory, userProfileExists } from "../lib/identity/userDirectory";
import { AuthUnavailable, type AuthRuntime } from "../lib/auth/runtime";
import { requestWithClientIp, withClientIp } from "../lib/auth/clientIp";
import { AUTH_BASE_PATH } from "../lib/auth/instance";
import { oauthProviderAuthServerMetadata } from "@better-auth/oauth-provider";
import { serialize as serializeCookie } from "hono/utils/cookie";
import {
  ENROLL_LANDING_PATH,
  ENROLL_LINK_PATH,
  ENROLL_PROXY_PATH,
  EnrollError,
  mintProxyOwnerSession,
  redeemEnrollLink,
} from "../lib/auth/ownerEnroll";
import {
  BROWSER_CHECK_ENTITY_ID,
  BROWSER_CHECK_LINK_PATH,
  BrowserCheckError,
  redeemBrowserCheckLink,
  type MintedCookie,
} from "../lib/auth/browserCheck";
import { identityHeadersTrusted, identityHeaderTrust } from "../lib/identity/headerTrust";
import { IdentityLookupUnavailable, lookupEntityByEmail, resolveProxyIdentity } from "../middleware/auth";
import { parseProxyEnrollVerifier, verifiedEnrollEmail } from "../lib/auth/proxyEnrollVerifier";
import { filterSharedRpExclusions, passkeyScopeOf, recordPasskeySite, signInSecurityReport } from "../lib/auth/signInSecurity";
import { createSettingsReader } from "../lib/auth/settings";

function withCookies(res: Response, cookies: MintedCookie[]): Response {
  for (const k of cookies) {
    res.headers.append("Set-Cookie", serializeCookie(k.name, k.value, {
      path: k.path,
      httpOnly: k.httpOnly,
      secure: k.secure,
      sameSite: k.sameSite,
      expires: new Date(k.expires * 1000),
    }));
  }
  return res;
}
import {
  checkOwnerOrigin,
  claimOwner,
  ownerSetupState,
  parseOwnerClaim,
  SetupError,
  type BootstrapDeps,
  type OwnerProfiles,
} from "../lib/auth/bootstrap";

/** llm-bawt's global setting naming the install's owner (llm_bawt/default_user.py). */
const INSTALL_OWNER_SETTING = "install_owner_user_id";

export const SIGN_IN_SECURITY_PATH = "/api/auth/sign-in-security";

function unavailable() {
  return Response.json({ error: "Sign-in is unavailable", code: "auth_unavailable" }, { status: 503 });
}

/** llm-bawt's profile upsert (PATCH get-or-creates the profile). */
export const llmBawtProfiles: OwnerProfiles = {
  async upsert(entityId, name, email) {
    const res = await llmFetch(null, `/v1/profiles/user/${encodeURIComponent(entityId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ display_name: name, email }),
      timeoutMs: 10_000,
    });
    if (!res.ok) throw new Error(`profile upsert failed: HTTP ${res.status}`);
  },
  async recordOwner(entityId) {
    const res = await llmFetch(null, `/v1/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scope_type: "global", key: INSTALL_OWNER_SETTING, value: entityId }),
      timeoutMs: 10_000,
    });
    if (!res.ok) throw new Error(`recording the owner failed: HTTP ${res.status}`);
  },
};

export function bootstrapDeps(runtime: AuthRuntime, prisma: PrismaClient): BootstrapDeps {
  return {
    db: prisma,
    profiles: llmBawtProfiles,
    directory: { ...userDirectory, exists: userProfileExists },
    ownerEntityId: process.env.BAWTHUB_OWNER_ENTITY_ID?.trim() || undefined,
    presetCode: process.env.BAWTHUB_OWNER_SETUP_CODE,
    async createOwner({ entityId, name, email, password }) {
      const auth = await runtime.getAuth();
      await auth.api.createUser({ body: { email, password, name, role: "admin", data: { entityId } } });
    },
  };
}

/**
 * Whether a passkey response says it was made in an Android app. Only decides
 * if the app's origins are looked up; the plugin still verifies the origin.
 */
async function fromAndroidApp(req: Request): Promise<boolean> {
  try {
    const body = (await req.clone().json()) as { response?: { response?: { clientDataJSON?: unknown } } };
    const data = body.response?.response?.clientDataJSON;
    if (typeof data !== "string") return false;
    const { origin } = JSON.parse(Buffer.from(data, "base64url").toString("utf8")) as { origin?: unknown };
    return typeof origin === "string" && origin.startsWith("android:apk-key-hash:");
  } catch {
    return false;
  }
}

export function createAuthRoutes(runtime: AuthRuntime, deps: () => BootstrapDeps) {
  const routes = new Hono();
  const sessions = runtime.deployment.sessions;
  const verifier = parseProxyEnrollVerifier();
  if (verifier && identityHeaderTrust() === "trusted") {
    throw new Error("Proxy session verification requires legacy identity-header trust to be off");
  }

  // Connected OAuth apps (TASK-2426). Registered before the Better Auth
  // catch-all so they win the match.
  const authUserId = async (c: Context): Promise<string | null> => {
    const [auth, ip] = await Promise.all([runtime.getAuth(), runtime.clientIp(c)]);
    // Headers only: re-wrapping the request would consume the body the route still reads.
    const result = await auth.api.getSession({ headers: withClientIp(c.req.raw.headers, ip) });
    return result?.user?.id ?? null;
  };
  // What sign-in protection is enforced here (TASK-2544): read-only, from the
  // running server. Answers with sessions off too ("off"); the caller's own
  // passkeys only with a session.
  routes.get(SIGN_IN_SECURITY_PATH, async (c) => {
    const headers = { "Cache-Control": "no-store" };
    try {
      const db = deps().db;
      const settings = await createSettingsReader(() => db).get();
      const userId = sessions ? await authUserId(c) : null;
      const report = await signInSecurityReport({ deployment: runtime.deployment, proxyHeadersTrusted: identityHeadersTrusted(), settings, db, userId });
      return c.json(report, 200, headers);
    } catch (err) {
      if (err instanceof AuthUnavailable) return unavailable();
      throw err;
    }
  });

  routes.get("/api/auth/connected-apps", async (c) => {
    if (!sessions) return c.notFound();
    try {
      const userId = await authUserId(c);
      if (!userId) return c.json({ error: "Not signed in" }, 401);
      const resources = runtime.deployment.sessions ? runtime.deployment.mcpResources : undefined;
      // A single audience gives the CLI a deterministic target. Never suggest
      // sending an OAuth bearer over plaintext HTTP outside the local host.
      const resource = resources?.length === 1 ? resources[0] : null;
      const claudeCodeResource = resource && (resource.startsWith("https://") || new URL(resource).hostname === "localhost")
        ? resource : null;
      return c.json({ apps: await listConnectedApps(deps().db, userId), claudeCodeResource }, 200, { "Cache-Control": "no-store" });
    } catch (err) {
      if (err instanceof AuthUnavailable) return unavailable();
      throw err;
    }
  });
  routes.delete("/api/auth/connected-apps/:clientId", async (c) => {
    if (!sessions) return c.notFound();
    try {
      const userId = await authUserId(c);
      if (!userId) return c.json({ error: "Not signed in" }, 401);
      const revoked = await revokeConnectedApp(deps().db, userId, c.req.param("clientId"));
      return revoked ? c.body(null, 204) : c.json({ error: "Not connected" }, 404);
    } catch (err) {
      if (err instanceof AuthUnavailable) return unavailable();
      throw err;
    }
  });

  // TASK-2897: personal connection tokens (an MCP bearer without browser
  // sign-in). The plaintext is returned once, from POST, and never again.
  routes.get("/api/auth/personal-tokens", async (c) => {
    if (!sessions) return c.notFound();
    try {
      const userId = await authUserId(c);
      if (!userId) return c.json({ error: "Not signed in" }, 401);
      const resources = runtime.deployment.mcpResources ?? [];
      return c.json({ tokens: await listPersonalTokens(deps().db, userId), mcpUrl: resources[0] ?? null }, 200, { "Cache-Control": "no-store" });
    } catch (err) {
      if (err instanceof AuthUnavailable) return unavailable();
      throw err;
    }
  });
  routes.post("/api/auth/personal-tokens", async (c) => {
    if (!sessions) return c.notFound();
    try {
      const userId = await authUserId(c);
      if (!userId) return c.json({ error: "Not signed in" }, 401);
      const body = (await c.req.json().catch(() => null)) as { name?: unknown } | null;
      const name = cleanTokenName(body?.name);
      if (!name) return c.json({ error: "Give the token a name of up to 80 characters" }, 400);
      return c.json(await mintPersonalToken(deps().db, userId, name), 201, { "Cache-Control": "no-store" });
    } catch (err) {
      if (err instanceof AuthUnavailable) return unavailable();
      throw err;
    }
  });
  routes.delete("/api/auth/personal-tokens/:id", async (c) => {
    if (!sessions) return c.notFound();
    try {
      const userId = await authUserId(c);
      if (!userId) return c.json({ error: "Not signed in" }, 401);
      return (await revokePersonalToken(deps().db, userId, c.req.param("id"))) ? c.body(null, 204) : c.json({ error: "Not found" }, 404);
    } catch (err) {
      if (err instanceof AuthUnavailable) return unavailable();
      throw err;
    }
  });

  // One-use owner enroll link (ownerEnroll.ts), enroll mode only. Its token
  // is the only credential: nothing in the request's identity is read.
  routes.get(ENROLL_LINK_PATH, async (c) => {
    const d = runtime.deployment;
    if (!d.sessions || !d.enroll) return c.notFound();
    const headers = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
    try {
      const auth = await runtime.getAuth();
      const minted = await redeemEnrollLink(auth, deps().db, c.req.query("t") ?? "");
      console.log(`[auth] owner enroll link redeemed for ${minted.entityId}: session ${minted.sessionId}`);
      return withCookies(new Response(null, { status: 303, headers: { ...headers, Location: ENROLL_LANDING_PATH } }), minted.cookies);
    } catch (err) {
      if (err instanceof EnrollError) return c.text(err.message, 400, headers);
      if (err instanceof AuthUnavailable) return unavailable();
      throw err;
    }
  });

  // One-use sign-in for a bot's test browser (browserCheck.ts). Plain text, so
  // a script can sign in without loading the app. It never replaces a person's
  // session: opened in a signed-in browser, it is refused and stays unspent.
  routes.get(BROWSER_CHECK_LINK_PATH, async (c) => {
    if (!runtime.deployment.sessions) return c.notFound();
    const headers = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
    const current = await runtime.sessionUser(c);
    if (current.status === "unavailable") return unavailable();
    if (current.status === "user" && current.user.entityId !== BROWSER_CHECK_ENTITY_ID) {
      return c.text("This link is for a bot's test browser. You are already signed in here, so nothing was changed.", 409, headers);
    }
    try {
      const minted = await redeemBrowserCheckLink(await runtime.getAuth(), deps().db, c.req.query("t") ?? "");
      return withCookies(c.text(`Signed in as ${minted.entityId} until ${minted.expiresAt}. Now open the page you want to check.`, 200, headers), minted.cookies);
    } catch (err) {
      if (err instanceof BrowserCheckError) return c.text(err.message, err.status, headers);
      if (err instanceof AuthUnavailable) return unavailable();
      throw err;
    }
  });

  // Same-origin owner enrollment only. A configured verifier makes its own
  // authenticated session check; it never falls back to request headers.
  routes.post(ENROLL_PROXY_PATH, async (c) => {
    const d = runtime.deployment;
    if (!d.sessions || !d.enroll || (!verifier && !identityHeadersTrusted())) return c.notFound();
    const headers = { "Cache-Control": "no-store" };
    if (c.req.header("origin") !== new URL(d.baseURL).origin) {
      return c.json({ error: "Cross-origin request refused", code: "bad_origin" }, 403, headers);
    }
    try {
      let entityId: string | null;
      if (verifier) {
        const email = await verifiedEnrollEmail(verifier, c.req.header("cookie"));
        entityId = email ? await lookupEntityByEmail(email) : null;
      } else {
        const identity = await resolveProxyIdentity(c);
        if (identity.unavailable) return unavailable();
        entityId = identity.entityId;
      }
      if (!entityId) throw new EnrollError("not_verified", "Sign in through the site's login first");
      const minted = await mintProxyOwnerSession(await runtime.getAuth(), deps().db, entityId);
      console.log(`[auth] owner enroll session for ${minted.entityId} via verified proxy identity: session ${minted.sessionId}`);
      return withCookies(Response.json({ ok: true }, { headers }), minted.cookies);
    } catch (err) {
      if (err instanceof EnrollError) {
        const signInUrl = err.code === "not_verified" && verifier
          ? new URL("/oauth2/start", verifier.url).href
          : undefined;
        return c.json({ error: err.message, code: err.code, signInUrl }, 403, headers);
      }
      if (err instanceof AuthUnavailable || err instanceof IdentityLookupUnavailable) return unavailable();
      throw err;
    }
  });

  routes.all("/api/auth/*", async (c) => {
    if (!sessions) return c.notFound();
    try {
      const path = new URL(c.req.url).pathname;
      if (c.req.method === "POST" && path.startsWith(`${AUTH_BASE_PATH}/passkey/verify-`) && await fromAndroidApp(c.req.raw)) {
        await runtime.allowAppPasskeys();
      }
      const [auth, ip] = await Promise.all([runtime.getAuth(), runtime.clientIp(c)]);
      const res = await auth.handler(requestWithClientIp(c.req.raw, ip));
      if (!res.ok) return res;
      const d = runtime.deployment;
      if (c.req.method === "GET" && path === `${AUTH_BASE_PATH}/passkey/generate-register-options` &&
          d.sessions && d.passkey && d.passkey.rpID !== new URL(d.baseURL).hostname) {
        return filterSharedRpExclusions(res, d.passkey.rpID, () => deps().db);
      }
      if (c.req.method === "POST" && path === `${AUTH_BASE_PATH}/passkey/verify-registration`) {
        await notePasskeySite(c, res, ip);
      }
      return res;
    } catch (err) {
      if (err instanceof AuthUnavailable) return unavailable();
      throw err;
    }
  });

  // Where a new passkey was made, for Sign-in security. Best effort: a failure
  // here never undoes the registration.
  async function notePasskeySite(c: Context, res: Response, ip: string | null) {
    const scope = passkeyScopeOf(runtime.deployment);
    if (!scope) return;
    try {
      const auth = await runtime.getAuth();
      // Headers only: the handler has already consumed this request's body.
      const session = await auth.api.getSession({ headers: withClientIp(c.req.raw.headers, ip) });
      if (!session?.user?.id) return;
      // The plugin verified the ceremony: this site, or the phone app showing it.
      const origin = scope.origins[0];
      await recordPasskeySite(deps().db, session.user.id, await res.clone().json().catch(() => null), { domain: scope.domain, origin }, c.req.header("user-agent"));
    } catch (err) {
      console.warn(`[auth] could not record where a passkey was added: ${(err as Error).message}`);
    }
  }

  // RFC 8414 discovery at the origin root. The issuer has a path
  // (/api/auth), so clients probe both the bare and path-suffixed forms.
  const metadata = async (c: { req: { raw: Request }; notFound: () => Response | Promise<Response> }) => {
    const d = runtime.deployment;
    if (!d.sessions || !d.mcpResources?.length) return c.notFound();
    try {
      const auth = await runtime.getAuth();
      return await oauthProviderAuthServerMetadata(auth as never)(c.req.raw);
    } catch (err) {
      if (err instanceof AuthUnavailable) return unavailable();
      throw err;
    }
  };
  routes.get("/.well-known/oauth-authorization-server", metadata);
  routes.get(`/.well-known/oauth-authorization-server${AUTH_BASE_PATH}`, metadata);

  routes.get("/api/setup/owner", async (c) => {
    if (!sessions) return c.notFound();
    return c.json({ state: await ownerSetupState(deps().db) });
  });

  routes.post("/api/setup/owner", async (c) => {
    if (!sessions) return c.notFound();
    try {
      const d = runtime.deployment;
      if (d.sessions) checkOwnerOrigin(c.req.header("origin"), d.baseURL);
      const claim = parseOwnerClaim(await c.req.json().catch(() => null));
      const { entityId } = await claimOwner(deps(), claim);
      return c.json({ state: "done", entityId }, 201);
    } catch (err) {
      if (err instanceof SetupError) return c.json({ error: err.message, code: err.code }, err.status);
      if (err instanceof AuthUnavailable) return unavailable();
      throw err;
    }
  });

  return routes;
}
