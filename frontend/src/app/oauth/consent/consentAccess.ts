/**
 * What the consent screen shows and saves. An app that signs in at the voice
 * tools' address (server `voiceResource`: /voice/…) without naming its scopes is
 * given all of them by the provider; full tool access is no use to it there, so
 * it is neither shown nor saved.
 */
export function consentAccess(params: URLSearchParams): { scopes: string[]; voiceOnly: boolean } {
  const asked = (params.get("scope") ?? "").split(" ").filter(Boolean);
  const resources = params.getAll("resource");
  const scopes = resources.length > 0 && resources.every(isVoiceAddress) && asked.includes("voice")
    ? asked.filter((scope) => scope !== "mcp")
    : asked;
  return { scopes, voiceOnly: scopes.includes("voice") && !scopes.includes("mcp") };
}

function isVoiceAddress(resource: string): boolean {
  try {
    return new URL(resource).pathname.startsWith("/voice/");
  } catch {
    return false;
  }
}
