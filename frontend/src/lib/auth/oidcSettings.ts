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
