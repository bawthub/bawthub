import { getVoiceStatus, type VoiceMode } from "./setup/api";

export type HealthStatus = {
  /** Installed voice shape, read from the TTS registry only when calls can't start. */
  voice_mode?: VoiceMode;
  connected: "no" | "yes_request_ok" | "yes_request_fail";
  ok: boolean;
  /** STT + LLM admission; TTS is chosen later by the provider registry. */
  realtime_ready?: boolean;
  tts_up?: boolean;
  stt_up?: boolean;
  llm_up?: boolean;
};

/**
 * Installed voice shape for the blocked-call screen. Bounded so a slow
 * lookup can't hold the screen on "Connecting…": on timeout it reports
 * "off", which keeps the ordinary failure screen.
 */
export async function voiceModeForBlockedCall(fetchFn: typeof fetch = fetch, timeoutMs = 2000): Promise<VoiceMode> {
  const bounded: typeof fetch = (input, init) => fetchFn(input, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  const { mode } = await getVoiceStatus(bounded);
  // An unanswered lookup keeps the ordinary failure screen.
  return mode === "unknown" ? "off" : mode;
}

/** Keep older backends' all-services gate until they expose realtime readiness. */
export function canStartRealtimeVoice(health: HealthStatus): boolean {
  return health.realtime_ready ?? health.ok;
}
