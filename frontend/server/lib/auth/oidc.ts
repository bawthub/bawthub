/** Optional OIDC metadata. Credentials live only in the named-secret store. */
import type { GenericOAuthConfig } from "better-auth/plugins/generic-oauth";
import { GOOGLE_DISCOVERY_URL } from "./google";

export interface OidcProvider {
  providerId: string;
  displayName: string;
  discoveryUrl: string;
  clientId: string;
  /** The sign-in screen goes straight to this provider. At most one has it. */
  autoRedirect?: true;
}

export const OIDC_PROVIDER_ID = /^[a-z0-9][a-z0-9_-]{0,62}$/;

export function parseOidcProviders(value: unknown): OidcProvider[] {
  if (!Array.isArray(value) || value.length > 8) throw new Error("Expected at most 8 OIDC providers");
  const seen = new Set<string>();
  let redirecting = false;
  return value.map((item: unknown) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("Invalid OIDC provider");
    const row = item as Record<string, unknown>;
    if (Object.keys(row).some((key) => !["providerId", "displayName", "discoveryUrl", "clientId", "autoRedirect"].includes(key))) {
      throw new Error("Unknown OIDC provider field");
    }
    const { providerId, displayName, discoveryUrl, clientId } = row;
    if (typeof providerId !== "string" || !OIDC_PROVIDER_ID.test(providerId) || providerId === "credential" || seen.has(providerId)) throw new Error("Invalid or duplicate provider ID");
    if (typeof displayName !== "string" || !displayName.trim() || displayName.length > 80) throw new Error("Invalid provider display name");
    if (typeof clientId !== "string" || !clientId.trim() || clientId.length > 256) throw new Error("Invalid OIDC client ID");
    if (row.autoRedirect !== undefined && typeof row.autoRedirect !== "boolean") throw new Error("Invalid automatic redirect");
    if (row.autoRedirect && redirecting) throw new Error("Only one provider can redirect automatically");
    redirecting ||= row.autoRedirect === true;
    let url: URL;
    try { url = new URL(String(discoveryUrl)); } catch { throw new Error("Invalid discovery URL"); }
    if (url.protocol !== "https:" || url.username || url.password || url.hash || url.search) throw new Error("Discovery requires an HTTPS URL without credentials, query or fragment");
    if (providerId === "google" && (url.href !== GOOGLE_DISCOVERY_URL || displayName.trim() !== "Google")) throw new Error("Google requires the canonical Google discovery URL and label");
    seen.add(providerId);
    return { providerId, displayName: displayName.trim(), clientId: clientId.trim(), discoveryUrl: url.href, ...(row.autoRedirect ? { autoRedirect: true as const } : {}) };
  });
}

export function oidcOptions(provider: OidcProvider, clientSecret: string): GenericOAuthConfig {
  return {
    providerId: provider.providerId,
    name: provider.displayName,
    discoveryUrl: provider.discoveryUrl,
    clientId: provider.clientId,
    clientSecret,
    scopes: ["openid", "profile", "email"],
    pkce: true,
    authentication: "basic",
    requireIdTokenVerification: true,
    // An access-token-only userinfo response is not an OIDC identity.
    accountSubject: ({ tokens, profile }) => tokens.idToken && typeof profile.sub === "string" ? profile.sub : "",
    disableSignUp: true,
    disableImplicitSignUp: true,
    overrideUserInfo: false,
    disableProviderLogout: true,
  };
}
