/**
 * TASK-4061: dreams a companion bot had while the user was away. A dream is
 * never a message: history pages and the app stream carry it on its own, tied
 * to the message it came after, and the chat shows one closed line for it.
 */
import { create } from "zustand";
import type { Message } from "../messageTypes";
import { messageTimestampToEpochSeconds } from "../chatTimestamps";

export interface Dream {
  id: string;
  /** Epoch seconds the dream happened. */
  at: number;
  /** The last message before the bot slept; the dream goes when it goes. */
  anchorId: string;
  content: string;
}

export const useDreams = create<{ byId: Record<string, Dream>; open: Record<string, boolean> }>(() => ({ byId: {}, open: {} }));

function parseDream(raw: unknown): Dream | null {
  const r = raw as { id?: unknown; at?: unknown; anchor_message_id?: unknown; content?: unknown } | null;
  return r && typeof r.id === "string" && typeof r.at === "number" && typeof r.anchor_message_id === "string"
    && typeof r.content === "string" ? { id: r.id, at: r.at, anchorId: r.anchor_message_id, content: r.content } : null;
}

/** Keep the dreams of a history page or of a live `dream` event. */
export function noteDreams(raw: unknown): void {
  if (!Array.isArray(raw)) return;
  const { byId } = useDreams.getState();
  const fresh = raw.map(parseDream).filter((d): d is Dream => !!d && byId[d.id]?.content !== d.content);
  if (fresh.length) useDreams.setState({ byId: { ...byId, ...Object.fromEntries(fresh.map((d) => [d.id, d])) } });
}

export const toggleDream = (id: string) => useDreams.setState((s) => ({ open: { ...s.open, [id]: !s.open[id] } }));

export interface DreamPlacement { before: Record<number, Dream[]>; after: Dream[] }

/** Where each dream's line goes among the shown rows: before the first one
 *  later than it. `loaded` is every loaded message, hidden ones included. */
export function placeDreams(
  byId: Record<string, Dream>, loaded: readonly Message[], shown: readonly Message[], hasNewer: boolean,
): DreamPlacement {
  const placed: DreamPlacement = { before: {}, after: [] };
  const all = Object.values(byId);
  if (!all.length) return placed;
  const ids = new Set(loaded.map((m) => m.id));
  for (const dream of all.filter((d) => ids.has(d.anchorId)).sort((a, b) => a.at - b.at)) {
    const index = shown.findIndex((m) => (messageTimestampToEpochSeconds(m.timestamp) ?? 0) > dream.at);
    if (index >= 0) (placed.before[index] ??= []).push(dream);
    else if (!hasNewer) placed.after.push(dream);
  }
  return placed;
}
