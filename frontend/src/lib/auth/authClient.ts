/**
 * Browser client for BawtHub sign-in (TASK-1467 slice 2b): password and
 * passkey sign-in, adding/removing passkeys, sign-out. Same origin only;
 * only meaningful when sessions are on (signInState.sessionsEnabled()).
 */

import { failureShownByCaller } from "@/lib/backgroundRequest";
import type { ConnectedApp } from "@/lib/wire/settings";
import { showSignInScreen } from "./autoSignIn";
import { passkeySignInProblem } from "./passkeySignInProblem";
import { createAuthClient } from "better-auth/client";
import { passkeyClient } from "@better-auth/passkey/client";
import { oauthProviderClient } from "@better-auth/oauth-provider/client";
import { clearLastKnown } from "@/lib/lastKnown";
import { dropDeviceSubscription } from "@/lib/notifications/webPush";

export const authClient = createAuthClient({
  baseURL: typeof window === "undefined" ? undefined : window.location.origin,
  basePath: "/api/auth",
  // oauthProviderClient carries an OAuth request's signed query through
  // sign-in and consent, so they resume the MCP client's authorization.
  plugins: [passkeyClient(), oauthProviderClient()],
});

export interface PasskeySummary {
  id: string;
  name: string | null;
  createdAt: string | null;
  deviceType: string;
  backedUp: boolean;
}

type ClientResult<T> = { data: T | null; error: { message?: string; status?: number } | null };

/** The error's message, or null on success. */
function failure<T>(result: ClientResult<T>, fallback: string): string | null {
  if (!result.error) return null;
  return result.error.message || fallback;
}

export async function signInWithPassword(email: string, password: string): Promise<string | null> {
  return failure(await authClient.signIn.email({ email, password }), "Sign-in failed");
}

/** Whether this account has a password; an owner moved over from an older install may only have passkeys. */
export async function hasPassword(): Promise<boolean> {
  const result = (await authClient.listAccounts()) as ClientResult<{ providerId: string }[]>;
  if (result.error || !result.data) throw new Error(result.error?.message || "Couldn't check your password");
  return result.data.some((account) => account.providerId === "credential");
}

/** Shown by every form where a new password is typed twice. */
export const PASSWORDS_DIFFER = "The two passwords don't match. Type them again.";

/** Also signs out every other browser and phone; this one stays signed in. */
export async function changePassword(currentPassword: string, newPassword: string): Promise<void> {
  const { error } = await authClient.changePassword({ currentPassword, newPassword, revokeOtherSessions: true });
  if (!error) return;
  if (error.code === "INVALID_PASSWORD") throw new Error("Your current password isn't right. Nothing was changed.");
  throw new Error(error.message || "Couldn't change the password");
}

export async function signInWithPasskey(): Promise<string | null> {
  const { error } = await authClient.signIn.passkey();
  return error ? passkeySignInProblem(error) : null;
}

export interface OidcProviderSummary {
  providerId: string;
  displayName: string;
  autoRedirect?: boolean;
}

export async function listOidcProviders(): Promise<OidcProviderSummary[]> {
  const response = await fetch("/api/auth/oidc/providers", { credentials: "same-origin", cache: "no-store" });
  if (!response.ok) throw new Error("Couldn't load other sign-in methods");
  const body = await response.json() as { providers: OidcProviderSummary[] };
  return body.providers;
}

/** Where a provider sends someone back: the desktop app's pages must resume, everything else opens Home. */
export function returnAddress({ pathname, search }: { pathname: string; search: string }): string {
  const params = new URLSearchParams(search);
  const app = params.get("app");
  if (pathname === "/desktop-sign-in" && app) return `${pathname}?app=${encodeURIComponent(app)}`;
  if (pathname === "/avatar" && params.get("desktop") === "1") return "/avatar?desktop=1";
  return "/";
}

/** The first link requires the existing local session. No email-based sign-up. */
export async function startOidc(provider: string, link: boolean): Promise<string | null> {
  const callbackURL = link ? "/tools/settings/profile" : returnAddress(window.location);
  const input = { provider, callbackURL, errorCallbackURL: `${callbackURL}${callbackURL.includes("?") ? "&" : "?"}oidc_error=1` };
  return failure(await (link ? authClient.linkSocial(input) : authClient.signIn.social(input)), "Couldn't start provider sign-in");
}

/** The server names it from the password manager or device, plus the site (TASK-2544). */
export async function addPasskey(): Promise<string | null> {
  return failure(await authClient.passkey.addPasskey({}), "Couldn't add the passkey");
}

/** This site doesn't verify you through a login proxy (the enroll route is absent). */
export const PROXY_ENROLL_UNAVAILABLE = "proxy_enroll_unavailable";

/**
 * Enroll transition only: a short session for adding the owner's passkeys,
 * granted when the site's login proxy has already verified the owner.
 * Returns the refusal code and reason, or null when granted.
 */
export async function startOwnerEnroll(): Promise<{ code: string; message: string; signInUrl?: string } | null> {
  const response = await fetch("/api/auth/enroll/proxy", { method: "POST", credentials: "same-origin", cache: "no-store" });
  if (response.ok) return null;
  if (response.status === 404) {
    return { code: PROXY_ENROLL_UNAVAILABLE, message: "This site doesn't sign you in through a login page. Sign in with a passkey you already have, then add more here." };
  }
  const body = (await response.json().catch(() => null)) as { error?: string; code?: string; signInUrl?: unknown } | null;
  let signInUrl: string | undefined;
  if (response.status === 403 && body?.code === "not_verified" && typeof body.signInUrl === "string") {
    try {
      const login = new URL(body.signInUrl);
      if (login.protocol === "https:" && login.href === `${login.origin}/oauth2/start`) {
        // Keep the current settings route and tab, but don't send its fragment off-site.
        const { origin, pathname, search } = window.location;
        login.searchParams.set("rd", `${origin}${pathname}${search}`);
        signInUrl = login.href;
      }
    } catch {
      // A malformed target leaves only the original refusal message.
    }
  }
  return { code: body?.code || "refused", message: body?.error || "Couldn't start adding a passkey", signInUrl };
}

export interface SignInSecurity {
  sessionMode: "off" | "enroll" | "on";
  signInOrigin: string | null;
  proxyHeadersTrusted: boolean;
  passkey: { domain: string; origins: string[] } | null;
  passwordEnabled: boolean;
  oidcProviders: { providerId: string; name: string }[];
  passkeys: { id: string; name: string | null; domain: string | null; origin: string | null; createdAt: string | null }[] | null;
}

/** What sign-in protection this install enforces, as the server reports it. */
export async function getSignInSecurity(): Promise<SignInSecurity> {
  const response = await fetch("/api/auth/sign-in-security", failureShownByCaller({ credentials: "same-origin", cache: "no-store" }));
  if (!response.ok) throw new Error(`Couldn't load sign-in security (HTTP ${response.status})`);
  return (await response.json()) as SignInSecurity;
}

export async function listPasskeys(): Promise<PasskeySummary[]> {
  const result = (await authClient.$fetch("/passkey/list-user-passkeys", { method: "GET" })) as ClientResult<PasskeySummary[]>;
  if (result.error || !Array.isArray(result.data)) throw new Error(result.error?.message || "Couldn't load passkeys");
  return result.data;
}

export async function renamePasskey(id: string, name: string): Promise<void> {
  const result = (await authClient.$fetch("/passkey/update-passkey", { method: "POST", body: { id, name } })) as ClientResult<unknown>;
  if (result.error) throw new Error(result.error.message || "Couldn't rename the passkey");
}

export async function deletePasskey(id: string): Promise<void> {
  const result = (await authClient.$fetch("/passkey/delete-passkey", { method: "POST", body: { id } })) as ClientResult<unknown>;
  if (result.error) throw new Error(result.error.message || "Couldn't remove the passkey");
}

export interface PersonalToken {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
}

/** TASK-2897: personal connection tokens, plus this install's MCP URL. */
export async function listPersonalTokens(): Promise<{ tokens: PersonalToken[]; mcpUrl: string | null }> {
  const response = await fetch("/api/auth/personal-tokens", failureShownByCaller({ credentials: "same-origin", cache: "no-store" }));
  if (!response.ok) throw new Error("Couldn't load connection tokens");
  return await response.json();
}

/** The plaintext token comes back only here, once. */
export async function createPersonalToken(name: string): Promise<{ id: string; token: string }> {
  const response = await fetch("/api/auth/personal-tokens", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  const body = (await response.json().catch(() => null)) as { id?: string; token?: string; error?: string } | null;
  if (!response.ok || !body?.token || !body.id) throw new Error(body?.error || "Couldn't create the token");
  return { id: body.id, token: body.token };
}

export async function revokePersonalToken(id: string): Promise<void> {
  const response = await fetch(`/api/auth/personal-tokens/${encodeURIComponent(id)}`, { method: "DELETE", credentials: "same-origin" });
  if (!response.ok && response.status !== 404) throw new Error("Couldn't revoke the token");
}

export function claudeCodeTokenCommand(mcpUrl: string, token: string): string {
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  return `claude mcp add --scope user --transport http bawthub ${quote(mcpUrl)} --header ${quote(`Authorization: Bearer ${token}`)}`;
}

export async function listConnectedApps(): Promise<{ apps: ConnectedApp[]; claudeCodeResource: string | null }> {
  const response = await fetch("/api/auth/connected-apps", failureShownByCaller({ credentials: "same-origin", cache: "no-store" }));
  if (!response.ok) throw new Error("Couldn't load connected apps");
  return await response.json();
}

const CLAUDE_CALLBACK_PORT = 53682;

export async function createClaudeCodeClient(): Promise<string> {
  const response = await fetch("/api/auth/oauth2/create-client", {
    method: "POST",
    credentials: "same-origin",
    redirect: "error",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: "Claude Code",
      application_type: "native",
      redirect_uris: [`http://localhost:${CLAUDE_CALLBACK_PORT}/callback`],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      scope: "openid offline_access mcp",
    }),
  });
  if (response.status === 401) throw new Error("Sign in to BawtHub again before connecting Claude Code.");
  if (response.status !== 201) throw new Error("Couldn't set up Claude Code. Try again.");
  const client = await response.json();
  if (typeof client.client_id !== "string" || !/^[a-zA-Z0-9_-]+$/.test(client.client_id)
      || client.client_secret != null || client.token_endpoint_auth_method !== "none") {
    throw new Error("BawtHub didn't return a public OAuth client.");
  }
  return client.client_id;
}

export function claudeCodeConnectCommand(clientId: string, resource: string): string {
  // Always quote dynamic arguments, including a configured resource path that
  // may contain shell metacharacters. Don't interpolate browser input unquoted.
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  return `claude mcp add --scope local --transport http --client-id ${quote(clientId)} --callback-port ${CLAUDE_CALLBACK_PORT} bawthub-oauth ${quote(resource)}`;
}

/**
 * TASK-3282: Codex registers its own client and starts the browser sign-in
 * as soon as the server is added. It needs the public MCP URL: an internal
 * address doesn't match the resource BawtHub signs tokens for.
 */
export function codexConnectCommand(resource: string): string {
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  return `codex mcp add bawthub --url ${quote(resource)}`;
}

/** Removes the app's consent and its access and refresh tokens. */
export async function disconnectApp(clientId: string): Promise<void> {
  const response = await fetch(`/api/auth/connected-apps/${encodeURIComponent(clientId)}`, { method: "DELETE", credentials: "same-origin" });
  if (!response.ok && response.status !== 404) throw new Error("Couldn't disconnect the app");
}

export async function signOut(): Promise<void> {
  // Push permission belongs to the browser, not the account: drop it first so
  // the next person on this browser doesn't see this account's notifications.
  await dropDeviceSubscription();
  const result = (await authClient.signOut()) as ClientResult<unknown>;
  if (result.error) throw new Error(result.error.message || "Couldn't sign out");
  clearLastKnown();
  showSignInScreen();
}
