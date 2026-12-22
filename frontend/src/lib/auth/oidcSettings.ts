import type { OidcProviderSummary } from "./authClient";

export const AUTH_SETTINGS_CHANGED_EVENT = "app:auth-settings-changed";
export const OIDC_SETTINGS_KEY = ["auth", "oidc-settings"] as const;

export interface OidcProviderConfig extends OidcProviderSummary {
  discoveryUrl: string;
  clientId: string;
}
export interface OidcSettings {
  revision: number;
  providers: OidcProviderConfig[];
  google: { redirectUri: string; error: string | null; provider: OidcProviderConfig };
}
export type OidcSettingsView =
  | { kind: "off" | "sign-in" | "forbidden" }
  | { kind: "admin"; settings: OidcSettings };

export async function readOidcSettings(): Promise<OidcSettingsView> {
  const response = await fetch("/api/auth/oidc/settings", { credentials: "same-origin", cache: "no-store" });
  if (response.status === 404) return { kind: "off" };
  if (response.status === 401) return { kind: "sign-in" };
  if (response.status === 403) return { kind: "forbidden" };
  if (!response.ok) throw new Error("Couldn't load sign-in settings. Local sign-in remains available.");
  return { kind: "admin", settings: await response.json() as OidcSettings };
}

/** Preserve custom providers; the server applies the revision under a row lock. */
export function googleConfiguration(settings: OidcSettings, enabled: boolean, clientId: string, secret: string) {
  return {
    providers: [
      ...settings.providers.filter((p) => p.providerId !== "google"),
      ...(enabled ? [{ ...settings.google.provider, clientId: clientId.trim() }] : []),
    ],
    expectedRevision: settings.revision,
    ...(enabled && secret ? { secrets: { google: secret } } : {}),
  };
}

export async function saveGoogleSettings(settings: OidcSettings, enabled: boolean, clientId: string, secret: string): Promise<void> {
  const response = await fetch("/api/auth/oidc/providers", {
    method: "PUT", credentials: "same-origin", headers: { "content-type": "application/json" },
    body: JSON.stringify(googleConfiguration(settings, enabled, clientId, secret)),
  });
  if (response.status === 409) throw new Error("Sign-in settings changed. Close and reopen this editor before saving.");
  if (!response.ok) throw new Error("Couldn't save Google settings. Check the client details and try again. Local sign-in is unchanged.");
}

/** A stable, URL-safe ID from the button name; empty until the name has a usable character. */
export function providerIdFor(name: string, taken: readonly string[]): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50)
    || (name.trim() ? "provider" : "");
  if (!base) return "";
  // "google" and "credential" have their own meaning to the server.
  const used = new Set([...taken, "google", "credential"]);
  let id = base;
  for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
  return id;
}

export function providerRedirectUri(settings: OidcSettings, providerId: string): string {
  return `${new URL(settings.google.redirectUri).origin}/api/auth/callback/${providerId}`;
}

/** Replaces or adds one provider and leaves the rest, except that only one may redirect automatically. */
export function providerConfiguration(settings: OidcSettings, provider: OidcProviderConfig, secret: string) {
  const keep = (row: OidcProviderConfig): OidcProviderConfig => {
    if (row.providerId === provider.providerId) return provider;
    if (!provider.autoRedirect || !row.autoRedirect) return row;
    const other = { ...row };
    delete other.autoRedirect;
    return other;
  };
  const exists = settings.providers.some((row) => row.providerId === provider.providerId);
  return {
    providers: [...settings.providers.map(keep), ...(exists ? [] : [provider])],
    expectedRevision: settings.revision,
    ...(secret ? { secrets: { [provider.providerId]: secret } } : {}),
  };
}

async function putProviders(body: unknown): Promise<void> {
  const response = await fetch("/api/auth/oidc/providers", {
    method: "PUT", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  if (response.status === 409) throw new Error("Sign-in settings changed. Close and reopen this editor before saving.");
  if (response.status === 400) throw new Error("Check the details. The discovery URL must start with https:// and usually ends in /.well-known/openid-configuration.");
  if (!response.ok) throw new Error("Couldn't save the provider. Try again. Your other sign-in methods are unchanged.");
}

export function saveProvider(settings: OidcSettings, provider: OidcProviderConfig, secret: string): Promise<void> {
  return putProviders(providerConfiguration(settings, provider, secret));
}

export function removeProvider(settings: OidcSettings, providerId: string): Promise<void> {
  return putProviders({ providers: settings.providers.filter((row) => row.providerId !== providerId), expectedRevision: settings.revision });
}
