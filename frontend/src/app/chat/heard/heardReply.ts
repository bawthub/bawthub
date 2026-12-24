/**
 * TASK-3893: a spoken reply the user talked over. The stored message (what the
 * bot remembers) is only the part they heard; the chat still shows all of it,
 * and "Keep full reply" undoes the cut.
 *
 * State per reply comes from history rows (`heard_segments`) and `reply_heard`
 * events on the app stream.
 */
import { create } from "zustand";
import type { Message } from "../messageTypes";

/** Consecutive pieces of the whole reply; joined, they are its exact text. */
export interface HeardSegment { heard: boolean; text: string }

interface HeardReply { content: string; segments: HeardSegment[] | null }

export const useHeardReplies = create<{ byId: Record<string, HeardReply> }>(() => ({ byId: {} }));

const put = (id: string, reply: HeardReply) =>
  useHeardReplies.setState((s) => ({ byId: { ...s.byId, [id]: reply } }));

export function parseHeardSegments(raw: unknown): HeardSegment[] | null {
  if (!Array.isArray(raw) || !raw.length) return null;
  const ok = raw.every((s) => !!s && typeof s.heard === "boolean" && typeof s.text === "string");
  return ok && raw.some((s) => !s.heard) ? raw.map(({ heard, text }) => ({ heard, text })) : null;
}

/** Apply a `reply_heard` app-stream event. */
export function applyReplyHeardEvent(data: Record<string, unknown>): void {
  if (typeof data.message_id !== "string" || typeof data.content !== "string") return;
  put(data.message_id, { content: data.content, segments: parseHeardSegments(data.heard_segments) });
}

/** Fold a history page in: it is the stored state, so it also settles a reply
 *  whose event this window missed. */
export function noteHeardHistory(rows: readonly { id?: unknown; role?: unknown; content?: unknown; heard_segments?: unknown }[]): void {
  const { byId } = useHeardReplies.getState();
  for (const row of rows) {
    if (row.role !== "assistant" || typeof row.id !== "string" || typeof row.content !== "string") continue;
    const segments = parseHeardSegments(row.heard_segments);
    const known = byId[row.id];
    if (!segments && !known) continue;
    if (known?.content !== row.content || !known.segments !== !segments) put(row.id, { content: row.content, segments });
  }
}

/** The reply as the chat shows it: all of its text, heard or not. */
export function wholeReply(message: Message, reply: HeardReply | undefined): Message {
  if (!reply) return message;
  return { ...message, content: reply.segments?.map((s) => s.text).join("") ?? reply.content };
}

/** The pieces covering `length` characters of the whole reply from `start`.
 *  `cutHere` marks the one where the unheard text begins. */
export function sliceHeard(segments: HeardSegment[], start: number, length: number): (HeardSegment & { cutHere: boolean })[] {
  const out: (HeardSegment & { cutHere: boolean })[] = [];
  let at = 0;
  let cutAt = -1;
  for (const { heard, text } of segments) {
    if (!heard && cutAt < 0) cutAt = at;
    const from = Math.max(start, at);
    const to = Math.min(start + length, at + text.length);
    if (from < to) out.push({ heard, text: text.slice(from - at, to - at), cutHere: from === cutAt });
    at += text.length;
  }
  return out;
}

/** Undo the cut: the bot remembers the whole reply again. */
export async function keepFullReply(botId: string, messageId: string): Promise<void> {
  const res = await fetch(
    `/api/chat/history/${encodeURIComponent(messageId)}/keep-full?${new URLSearchParams({ botId })}`,
    { method: "POST" },
  );
  if (!res.ok) throw new Error(`Keep full reply failed: HTTP ${res.status}`);
  const body = (await res.json()) as { content?: unknown };
  if (typeof body.content !== "string") throw new Error("Keep full reply returned no text");
  put(messageId, { content: body.content, segments: null });
}
