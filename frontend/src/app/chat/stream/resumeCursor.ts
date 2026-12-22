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

// TASK-3497: streams held at a promotion watermark. While pinned, nothing
// advances that stream's cursor, so a reconnect mid-promotion always sends
// an explicit position at or before the first buffered frame.
const _pinned = (_global.__bawthubPinnedCursors ??= new Set<string>()) as Set<string>;

/** Remember an already-parsed event's `cursor: [stream, id]`, if present. */
export function recordResumeCursor(data: unknown, cursors: ResumeCursors = windowCursors, opts: { force?: boolean } = {}): void {
  if (!data || typeof data !== "object") return;
  const cursor = (data as { cursor?: unknown }).cursor;
  if (!Array.isArray(cursor) || cursor.length !== 2) return;
  const [stream, id] = cursor;
  if (typeof stream === "string" && typeof id === "string" && STREAM_ID.test(id)) {
    if (_pinned.has(stream) && !opts.force) return;
    cursors[stream] = id;
  }
}

/**
 * TASK-3691: hello's `positions` is where this connection starts reading each
 * stream. Adopt it for streams the page has no position for yet, so the next
 * reconnect names every stream; the server treats an unnamed one as unproven.
 */
export function seedResumeCursors(positions: unknown, cursors: ResumeCursors = windowCursors): void {
  if (!positions || typeof positions !== "object") return;
  for (const [stream, id] of Object.entries(positions as Record<string, unknown>)) {
    if (!(stream in cursors) && typeof id === "string" && STREAM_ID.test(id)) cursors[stream] = id;
  }
}

/** Hold `stream` at the server's watermark `id` until `unpinResumeCursor`. */
export function pinResumeCursor(stream: string, id: string, cursors: ResumeCursors = windowCursors): void {
  if (!STREAM_ID.test(id)) return;
  cursors[stream] = id;
  _pinned.add(stream);
}

export function unpinResumeCursor(stream: string): void {
  _pinned.delete(stream);
}

export function isResumeCursorPinned(stream: string): boolean {
  return _pinned.has(stream);
}

export function __resetPinnedCursorsForTests(): void {
  _pinned.clear();
}

/** `&resume=…` for the reconnect URL, or "" before any event arrived. */
export function resumeQuery(cursors: ResumeCursors = windowCursors): string {
  return Object.keys(cursors).length ? `&resume=${encodeURIComponent(JSON.stringify(cursors))}` : "";
}
