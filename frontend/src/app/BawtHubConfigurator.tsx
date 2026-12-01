// ---- Multi-provider voice catalog (TASK-173 backend, TASK-174 wiring) ----
//
// `MultiProviderVoice` is the shape the new `/v1/tts/voices` endpoint
// returns. It keeps shared fields on the top level and lets each provider
// stash its own metadata in `extras` (locale/gender/style for Azure;
// source_type/path_on_server for Moshi). The frontend should never crash on
// an unrecognised provider — at worst the voice is shown without grouping.

export type VoiceExtras = Record<string, string | number | boolean | null | undefined>;

export type MultiProviderVoice = {
  id: string;
  name: string | null;
  provider: string;
  description: string | null;
  extras: VoiceExtras;
};

/**
 * Pick the engine-native voice argument for the given catalog voice.
 *
 * - Moshi voices: prefer `extras.path_on_server` (what moshi-server accepts
 *   as a query param). Fall back to id if extras are missing.
 * - Cloud providers (azure/grok/openai): the catalog id IS the engine name
 *   (e.g. "en-US-JennyNeural"), so pass it through.
 *
 * Centralising this here keeps the VoiceSelector free of per-provider
 * branches and makes it easy to add new providers later.
 */
export const engineVoiceArg = (voice: MultiProviderVoice): string => {
  if (voice.provider === "moshi") {
    const path = voice.extras?.path_on_server;
    if (typeof path === "string" && path.length > 0) return path;
  }
  return voice.id;
};

/** A voice's display name: its name, else (Moshi) its source path prefix,
 * else its id. Cloud voice ids ("en-US-JennyNeural") read fine on their own. */
export const getVoiceDisplayName = (voice: MultiProviderVoice): string => {
  if (voice.name) return voice.name;
  if (voice.provider !== "moshi") return voice.id;
  const path = voice.extras?.path_on_server;
  if (typeof path === "string") return path.slice(0, 12);
  return voice.id;
};

/** Null is the provider default, not an unavailable saved voice. */
export function realtimeVoiceArgs(voiceId: string | null, catalog: readonly MultiProviderVoice[]) {
  const entry = catalog.find((voice) => voice.id === voiceId);
  return {
    voice: entry ? engineVoiceArg(entry) : voiceId,
    voiceName: entry ? getVoiceDisplayName(entry) : undefined,
  };
}
