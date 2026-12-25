/**
 * TASK-4075: which conversations are private. The server says so on every event
 * and turn row of one. The continuous chat shows a bot's every conversation
 * except these, which show only in their own pane.
 */
const privateSessions = new Set<string>();

/** Learn it from an event or a turn row, before anything acts on either. */
export function notePrivateSession(source: { private?: unknown; session_id?: unknown }): void {
  if (source.private === true && typeof source.session_id === "string") privateSessions.add(source.session_id);
}

export const isPrivateSession = (sessionId: string | null | undefined): boolean =>
  !!sessionId && privateSessions.has(sessionId);

/** Whether a pane on this thread (`null` = the continuous chat) shows that
 *  session. One nobody named can't be ruled out, so it shows. */
export function threadShowsSession(threadId: string | null, sessionId: string | null | undefined): boolean {
  return !sessionId || threadId === sessionId || (!threadId && !isPrivateSession(sessionId));
}
