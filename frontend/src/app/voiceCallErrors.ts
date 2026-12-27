import { isChunkLoadError } from "@/lib/staleChunkRecovery";
import { asSentence } from "@/lib/asSentence";

/** What to tell the caller; the close code is logged, never shown. */
export function voiceDisconnectMessage(event: Pick<CloseEvent, "code" | "reason">): string {
  const reason = asSentence(event.reason);
  if (reason) return `Voice call disconnected: ${reason}`;
  if (event.code === 1006) return "The call couldn't connect, or was interrupted. Try calling again.";
  return "The voice server ended the call without saying why. Try calling again.";
}

export function voiceStartupMessage(error: unknown): string {
  // The call's code is fetched on the first call, so this is what being offline looks like.
  if (isChunkLoadError(error)) return "Couldn't start the call. Check your connection and try again.";
  const detail = error instanceof Error ? error.message : String(error);
  return `Could not start voice call: ${asSentence(detail || "microphone or audio setup failed")}`;
}
