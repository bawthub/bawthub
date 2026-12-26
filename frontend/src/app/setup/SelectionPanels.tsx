import type { SignInPosture, VoiceStatus } from "./api";

export function voiceSummary(voice: VoiceStatus | null): string {
  if (!voice) return "checking";
  if (voice.mode === "off") return "off";
  if (voice.mode === "unknown") return "couldn't check";
  const pocketLabel = voice.moshi ? "on (Pocket and Moshi GPU voices)" : "on (Pocket voices)";
  const label = voice.mode === "pocket" ? pocketLabel : "on (your own voice server)";
  return voice.degraded ? `${label}, not healthy yet` : label;
}

export function signInSummary(posture: SignInPosture | null | undefined): string {
  if (posture === undefined) return "checking";
  if (posture === null) return "not reported by this version";
  if (posture.sessionMode === "off") return "off (trusted network)";
  if (posture.sessionMode === "enroll") return "being turned on";
  return "everyone signs in";
}
