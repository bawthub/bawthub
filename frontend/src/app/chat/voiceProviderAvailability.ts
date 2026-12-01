export type CatalogVoice = { id: string; provider: string; extras?: { unavailable_reason?: string } | null };
type ProviderHealth = { name: string; healthy: boolean };

/** Why the selected voice can't be spoken even with a healthy provider
 *  (TASK-1791: a Moshi voice with no speaker embedding), else null. */
export function selectedVoiceUnavailableReason(
  voiceId: string | null,
  voices: readonly CatalogVoice[],
): string | null {
  if (!voiceId) return null;
  return voices.find((voice) => voice.id === voiceId)?.extras?.unavailable_reason || null;
}

/** Never infer another provider's health from Moshi's legacy tts_up flag. */
export function selectedVoiceProviderUp(
  voiceId: string | null,
  voices: readonly CatalogVoice[],
  providers: readonly ProviderHealth[] | null,
): boolean | null {
  if (!voiceId || providers === null) return null;
  // Clone IDs remain reserved, but a removed/disabled clone is not playable
  // even when its Pocket worker is healthy (same rule as registry selection).
  if (voiceId.startsWith("pocket:") &&
      !voices.some((voice) => voice.id === voiceId && voice.provider === "pocket")) {
    return false;
  }
  if (selectedVoiceUnavailableReason(voiceId, voices)) return false;
  const owner = voices.find((voice) => voice.id === voiceId)?.provider;
  if (!owner) return null;
  return providers.find((provider) => provider.name === owner)?.healthy === true;
}
