export function voiceDisconnectMessage(event: Pick<CloseEvent, "code" | "reason">): string {
  const reason = event.reason.trim();
  if (reason) return `Voice call disconnected: ${reason} (code ${event.code}).`;
  if (event.code === 1006) {
    return "Voice connection failed or was interrupted (code 1006). The server did not provide a reason. Try calling again.";
  }
  return `Voice call disconnected (code ${event.code}). The server did not provide a reason.`;
}

export function voiceStartupMessage(error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error);
  return `Could not start voice call: ${detail || "microphone or audio setup failed"}.`;
}
