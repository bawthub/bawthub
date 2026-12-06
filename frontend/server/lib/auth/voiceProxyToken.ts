/**
 * The voice proxy's own credential (TASK-2235): a narrow secret the voice
 * backend may require so routes that bypass the BawtHub proxy cannot skip
 * sign-in. Always the derived v1 credential, never the raw seed; the seed is
 * re-read per call so rotation needs no restart.
 */
import { createHmac } from "node:crypto";
import { readServiceToken } from "./serviceToken";

/** Shared verbatim with bawthub.proxy_auth; changing this is a wire migration. */
export const VOICE_PROXY_TOKEN_LABEL = "bawthub/voice-proxy/v1";

export function deriveVoiceProxyToken(seed: string): string {
  return createHmac("sha256", seed.trim()).update(VOICE_PROXY_TOKEN_LABEL, "utf8").digest("hex");
}

/** The credential to inject, or null when BAWTHUB_VOICE_PROXY_TOKEN_FILE is unset. Throws when set but unusable. */
export function voiceProxyToken(env: NodeJS.ProcessEnv = process.env): string | null {
  const file = env.BAWTHUB_VOICE_PROXY_TOKEN_FILE?.trim();
  if (!file) return null;
  const seed = readServiceToken({ BAWTHUB_SERVICE_TOKEN_FILE: file });
  return seed ? deriveVoiceProxyToken(seed) : seed;
}
