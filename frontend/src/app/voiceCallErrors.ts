/** What to tell the caller; the close code is logged, never shown. */
export function voiceDisconnectMessage(event: Pick<CloseEvent, "code" | "reason">): string {
  const reason = event.reason.trim().replace(/\.$/, "");
  if (reason) return `Voice call disconnected: ${reason}.`;
  if (event.code === 1006) return "The call couldn't connect, or was interrupted. Try calling again.";
  return "The voice server ended the call without saying why. Try calling again.";
}

export function voiceStartupMessage(error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error);
  return `Could not start voice call: ${detail || "microphone or audio setup failed"}.`;
}
