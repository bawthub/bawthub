type GoogleClientImport =
  | { ok: true; clientId: string; secret: string; redirectMatches: boolean }
  | { ok: false; message: string };

export const GOOGLE_CLIENT_JSON_MAX_BYTES = 16 * 1024;

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

export function parseGoogleClientJson(text: string, redirectUri: string): GoogleClientImport {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, message: "This file isn't valid JSON. Download the client JSON from Google Cloud." };
  }
  const root = record(data);
  if (root && Object.hasOwn(root, "installed")) {
    return { ok: false, message: "This is a Desktop app client. Create a Web application client instead." };
  }
  const web = record(root?.web);
  const id = web?.client_id;
  const secret = web?.client_secret;
  if (typeof id !== "string" || !id.trim() || typeof secret !== "string" || !secret.trim()) {
    return { ok: false, message: "This file is missing a Web application client ID or secret." };
  }
  const redirects = web?.redirect_uris;
  return {
    ok: true, clientId: id.trim(), secret,
    redirectMatches: Boolean(redirectUri && Array.isArray(redirects) && redirects.includes(redirectUri)),
  };
}
