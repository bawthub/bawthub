/** Google is a preset of generic OIDC, never a second authentication stack. */
import { parse } from "tldts";

export const GOOGLE_DISCOVERY_URL = "https://accounts.google.com/.well-known/openid-configuration";

export function googleProvider(clientId: string) {
  return { providerId: "google", displayName: "Google", discoveryUrl: GOOGLE_DISCOVERY_URL, clientId };
}

/** Use the configured origin, never an untrusted Host or forwarded header. */
export function googleSetup(baseURL: string): { redirectUri: string; error: string | null } {
  const url = new URL(baseURL);
  const redirectUri = `${url.origin}/api/auth/callback/google`;
  const localhost = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (!localhost && url.protocol !== "https:") {
    return { redirectUri, error: "Google sign-in requires HTTPS, except on localhost." };
  }
  const domain = parse(url.hostname);
  if (!localhost && (!domain.isIcann || !domain.domain || domain.isIp)) {
    return { redirectUri, error: "Google sign-in requires a hostname on a public domain, not a raw IP, .local, or .internal. A LAN-only hostname on your own domain works." };
  }
  return { redirectUri, error: null };
}
