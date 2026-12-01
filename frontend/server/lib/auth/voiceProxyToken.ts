/**
 * The voice proxy's own credential (TASK-2235): a narrow secret the voice
 * backend may require so routes that bypass the BawtHub proxy cannot skip
 * sign-in. Legacy wire format stays the default until a coordinated switch
 * selects derived-v1. Re-read the mode and seed per call; never accept both
 * wire formats or fall back when the deployment mode is invalid.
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
  const mode = env.BAWTHUB_VOICE_PROXY_AUTH_MODE ?? "legacy";
  if (mode !== "legacy" && mode !== "derived-v1") {
    throw new Error("Voice proxy authentication mode is invalid");
  }
  const seed = readServiceToken({ BAWTHUB_SERVICE_TOKEN_FILE: file });
  return seed && mode === "derived-v1" ? deriveVoiceProxyToken(seed) : seed;
}
