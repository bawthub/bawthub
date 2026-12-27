/**
 * The Better Auth instance (TASK-1467 slice 2).
 *
 * - Tables: AuthUser/AuthSession/AuthAccount/AuthVerification (schema.prisma).
 *   AuthUser.entityId maps a login to its llm-bawt profile; downstream code
 *   only ever sees entityId.
 * - Public sign-up is disabled: the owner is created by first-run setup
 *   (bootstrap.ts) and further users by the owner (admin plugin).
 * - Passkeys (AuthPasskey) can be added once signed in and then used to sign in.
 * - The client IP is ours (clientIp.ts), never Better Auth's header guess.
 * - A placeholder email can never become verified (§2): emailVerified=true
 *   is refused unless the same write clears emailPlaceholder, which only
 *   BawtHub's own confirm path does. That keeps implicit OIDC linking
 *   (requireLocalEmailVerified) away from migrated users.
 *
 * getAuth() caches one instance per settings revision.
 */

import { betterAuth, type BetterAuthOptions } from "better-auth";
import { admin } from "better-auth/plugins/admin";
import { genericOAuth, type GenericOAuthConfig } from "better-auth/plugins/generic-oauth";
import { passkey } from "@better-auth/passkey";
import { oauthProvider } from "@better-auth/oauth-provider";
import { prismaAdapter } from "better-auth/adapters/prisma";
import type { PrismaClient } from "@prisma/client";
import { CLIENT_IP_HEADER } from "./clientIp";
import { capShortSessionUpdate } from "./browserCheck";
import type { AuthSettingsSnapshot } from "./settings";
import type { PasskeyScope } from "./deployment";
import { withPlaceholderRefusal } from "./placeholderRefusal";
import { withBrowserCheckCredentialRefusal } from "./browserCheckCredentials";

export const AUTH_BASE_PATH = "/api/auth";
// Sliding sessions: 30 days idle, refreshed at most daily while in use.
const SESSION_TTL_S = 30 * 24 * 60 * 60;
const SESSION_UPDATE_AGE_S = 24 * 60 * 60;
export const OAUTH_CONSENT_PATH = "/oauth/consent";
export const OAUTH_LOGIN_PATH = "/login";
const BASE_SCOPES = ["openid", "profile", "offline_access"] as const;
export const MCP_SCOPES = [...BASE_SCOPES, "mcp"] as const;
/** TASK-4247: the voice tools' own scope, so a voice client can't be widened to `mcp`. */
export const VOICE_SCOPES = [...BASE_SCOPES, "voice"] as const;
const CLIENT_SCOPES = [...MCP_SCOPES, "voice"] as const;

/**
 * The small tool set for outside voice assistants, served by llm-bawt beside
 * each full MCP URL (mcp_oauth.py `voice_resource`): /mcp → /voice/mcp.
 */
export function voiceResource(resource: string): string {
  const url = new URL(resource);
  return `${url.origin}/voice${url.pathname.replace(/\/$/, "")}`;
}

export interface AuthInstanceConfig {
  baseURL: string;
  secret: string;
  settings: AuthSettingsSnapshot;
  database: BetterAuthOptions["database"];
  oidc?: GenericOAuthConfig[];
  /** Public MCP resource URLs this instance authorizes; empty disables the OAuth server. */
  mcpResources?: string[];
  /** Passkey relying party id and allowed origins (deployment.ts passkeyScope); default: the baseURL host only. */
  passkey?: PasskeyScope;
  /** Origins a passkey ceremony may come from; read at each ceremony, so the runtime can update it. Default: the baseURL origin. */
  passkeyOrigins?: string[];
}

/**
 * A write that itself marks an email both placeholder and verified (a create,
 * or a patch naming both). A partial patch can't be judged here: update hooks
 * see the patch, not the stored row. The database CHECK
 * AuthUser_placeholder_unverified covers every write.
 */
export function verifiesPlaceholder(data: Record<string, unknown>): boolean {
  return data.emailVerified === true && data.emailPlaceholder === true;
}

/**
 * Passkeys are bound to a relying party id: by default the sign-in origin's
 * host. A deployment may configure a shared parent domain (deployment.ts
 * passkeyScope) so one passkey works on each of its sibling sites; each
 * instance still accepts ceremonies only from its own origin and the phone app
 * it offers (runtime.ts allowAppPasskeys). Registration needs a
 * signed-in session (the plugin default, pinned here): a passkey is added
 * to an account, never a way to create one.
 */
export function passkeyOptions(origin: string, scope?: PasskeyScope, accepted?: string[]) {
  return {
    rpID: scope?.rpID ?? new URL(origin).hostname,
    rpName: "BawtHub",
    origin: accepted ?? origin,
    schema: { passkey: { modelName: "authPasskey" } },
    registration: { requireSession: true },
  };
}

/**
 * OAuth 2.1 authorization server for MCP clients (Claude Code etc.):
 * discovery metadata, unauthenticated dynamic client registration (public
 * PKCE clients), a BawtHub consent page, and opaque access tokens that the
 * MCP server validates at /oauth2/introspect. Tables map to AuthOAuth*.
 */
export function oauthProviderOptions(mcpResources: string[]) {
  const voice = mcpResources.map(voiceResource);
  const resources = [...mcpResources, ...voice];
  return {
    loginPage: OAUTH_LOGIN_PATH,
    consentPage: OAUTH_CONSENT_PATH,
    disableJwtPlugin: true,
    scopes: [...CLIENT_SCOPES],
    // Explicit allowedScopes: the plugin seeds null ("inherit") otherwise,
    // and Prisma rejects null for a list column.
    resources: [
      ...mcpResources.map((identifier) => ({ identifier, allowedScopes: [...MCP_SCOPES] })),
      ...voice.map((identifier) => ({ identifier, allowedScopes: [...VOICE_SCOPES] })),
    ],
    allowDynamicClientRegistration: true,
    allowUnauthenticatedClientRegistration: true,
    clientRegistrationDefaultScopes: [...CLIENT_SCOPES],
    clientRegistrationAllowedScopes: [...CLIENT_SCOPES],
    clientRegistrationDefaultResources: resources,
    clientRegistrationAllowedResources: resources,
    clientRegistrationRequirePKCE: true,
    // Desktop MCP clients (Claude Code) redirect to http://localhost:<port>/callback.
    allowInsecureRedirectUri: (url: URL) => url.hostname === "localhost",
    accessTokenExpiresIn: 60 * 60,
    refreshTokenExpiresIn: 30 * 24 * 60 * 60,
    schema: {
      oauthClient: { modelName: "authOAuthClient" },
      oauthResource: { modelName: "authOAuthResource" },
      oauthClientResource: { modelName: "authOAuthClientResource" },
      oauthRefreshToken: { modelName: "authOAuthRefreshToken" },
      oauthAccessToken: { modelName: "authOAuthAccessToken" },
      oauthConsent: { modelName: "authOAuthConsent" },
      oauthClientAssertion: { modelName: "authOAuthClientAssertion" },
    },
  };
}

/**
 * This install's own plain-HTTP address on this computer
 * (BAWTHUB_AUTH_LOOPBACK_PORT, the published frontend port). Only that port:
 * cookies don't isolate localhost by port, so other local apps stay untrusted.
 */
export function loopbackOrigins(port = process.env.BAWTHUB_AUTH_LOOPBACK_PORT): string[] {
  if (!port || !/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65535) return [];
  const suffix = port === "80" ? "" : `:${port}`;
  return ["localhost", "127.0.0.1", "[::1]"].map((host) => `http://${host}${suffix}`);
}

export function authOptions(config: AuthInstanceConfig) {
  const origin = new URL(config.baseURL).origin;
  return {
    appName: "BawtHub",
    baseURL: origin,
    basePath: AUTH_BASE_PATH,
    secret: config.secret,
    database: config.database,
    // The computer BawtHub runs on can still sign in at localhost when the
    // canonical origin is an HTTPS name it can't always reach itself (a Windows
    // PC opening its own LAN address). Loopback only: plain-http LAN addresses
    // can't hold the Secure session cookie anyway.
    trustedOrigins: [origin, ...loopbackOrigins().filter((o) => o !== origin)],
    telemetry: { enabled: false },
    rateLimit: { enabled: true },
    // Password stays available as the recovery path, whatever the settings say.
    emailAndPassword: { enabled: true, disableSignUp: true },
    session: { modelName: "authSession", expiresIn: SESSION_TTL_S, updateAge: SESSION_UPDATE_AGE_S },
    account: {
      modelName: "authAccount",
      // Both accounts must be proved explicitly. Adopted owners have a
      // placeholder local email; linking must not require it to match the IdP.
      // This neither verifies/replaces that email nor allows implicit linking.
      accountLinking: { requireLocalEmailVerified: true, disableImplicitLinking: true, trustedProviders: [], allowDifferentEmails: true },
    },
    verification: { modelName: "authVerification" },
    user: {
      modelName: "authUser",
      additionalFields: {
        entityId: { type: "string", required: true, input: false },
        emailPlaceholder: { type: "boolean", required: false, defaultValue: false, input: false },
      },
    },
    advanced: {
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
      useSecureCookies: origin.startsWith("https:"),
    },
    databaseHooks: {
      user: {
        create: {
          before: async (data: Record<string, unknown>) => (verifiesPlaceholder(data) ? false : undefined),
        },
        update: {
          before: async (data: Record<string, unknown>) => (verifiesPlaceholder(data) ? false : undefined),
        },
      },
      session: {
        update: {
          // Server-side cap for server-minted short sessions (browserCheck.ts).
          before: async (data: Record<string, unknown>, ctx: { context?: { session?: { session?: Record<string, unknown> } | null } } | null) =>
            capShortSessionUpdate(data, ctx?.context?.session?.session),
        },
      },
    },
    plugins: [
      admin(),
      passkey(passkeyOptions(origin, config.passkey, config.passkeyOrigins)),
      genericOAuth({ config: config.oidc ?? [] }),
      ...(config.mcpResources?.length ? [oauthProvider(oauthProviderOptions(config.mcpResources))] : []),
    ],
  } satisfies BetterAuthOptions;
}

export function createAuthInstance(config: AuthInstanceConfig) {
  return betterAuth(authOptions(config));
}

export type AuthInstance = ReturnType<typeof createAuthInstance>;

export function prismaDatabase(prisma: PrismaClient): BetterAuthOptions["database"] {
  const factory = prismaAdapter(prisma, { provider: "postgresql" });
  return (options: BetterAuthOptions) => withBrowserCheckCredentialRefusal(withPlaceholderRefusal(factory(options)));
}
