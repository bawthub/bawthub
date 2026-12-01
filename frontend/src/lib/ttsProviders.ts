/**
 * TTS provider display names and ordering (TASK-1762).
 *
 * One map for every voice picker (TTS playground, bot editor, chat voice
 * panel, legacy selectors), so a new provider is labeled once. Providers are
 * open-ended registry data: an unknown id is capitalized, never a crash.
 */

// A Map, not an object literal: an id like "constructor" must not resolve to
// an Object.prototype member.
const PROVIDER_LABELS: ReadonlyMap<string, string> = new Map([
  ["moshi", "Moshi"],
  ["azure", "Azure"],
  ["grok", "Grok"],
  ["openai", "OpenAI"],
  ["pocket", "Pocket"],
]);

export function providerLabel(provider: string): string {
  if (!provider) return "Unknown";
  return PROVIDER_LABELS.get(provider) ?? provider.charAt(0).toUpperCase() + provider.slice(1);
}

/** The one provider order: playground chips, its optgroups and the bot editor agree. */
export function compareProviders(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
