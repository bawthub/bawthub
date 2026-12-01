/**
 * TASK-2029: the window's own last *received* event id per server stream.
 *
 * The server's cursor advances when it writes an event to the socket. On iOS
 * an app switch freezes the page while that socket stays open, so the server
 * marks events delivered that the page never read, and a reconnect replays
 * nothing. Sending what the page actually processed lets the server rewind.
 */
export type ResumeCursors = Record<string, string>;

const STREAM_ID = /^\d+-\d+$/;

// Window-scoped so it survives dev Fast Refresh, like the SSE state itself.
const _global = (typeof window !== "undefined" ? window : {}) as unknown as Record<string, unknown>;
const windowCursors = (_global.__bawthubResumeCursors ??= {}) as ResumeCursors;

/** Remember an already-parsed event's `cursor: [stream, id]`, if present. */
export function recordResumeCursor(data: unknown, cursors: ResumeCursors = windowCursors): void {
  if (!data || typeof data !== "object") return;
  const cursor = (data as { cursor?: unknown }).cursor;
  if (!Array.isArray(cursor) || cursor.length !== 2) return;
  const [stream, id] = cursor;
  if (typeof stream === "string" && typeof id === "string" && STREAM_ID.test(id)) {
    cursors[stream] = id;
  }
}

/** `&resume=…` for the reconnect URL, or "" before any event arrived. */
export function resumeQuery(cursors: ResumeCursors = windowCursors): string {
  return Object.keys(cursors).length ? `&resume=${encodeURIComponent(JSON.stringify(cursors))}` : "";
}
