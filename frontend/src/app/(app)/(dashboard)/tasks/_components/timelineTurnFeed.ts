// TASK-3198: turn rows streamed from turn_complete, kept outside React so
// nothing is lost while the Tasks page is unmounted or a snapshot read is in
// flight. The timeline overlays these on its REST snapshot at render time, so
// a stale snapshot can never erase a newer streamed row.

import { onAppResync } from "@/app/chat/stream/appResync";
import { useChatStore } from "@/app/chat/useChatStore";
import { mergeTurnRow, turnRowFromEvent, type BotTurnRow } from "./timelineTurnRows";

let started = false;
/** Streamed rows per user; the per-bot cap applies within one user. */
const rowsByUser = new Map<string, BotTurnRow[]>();
let version = 0;
/** Bots whose completion carried no row (or "*" after a resync): the
 *  snapshot needs one re-read. */
const missing = new Set<string>();
const listeners = new Set<() => void>();

export function startTimelineTurnFeed(perBot: number): void {
  if (started) return;
  started = true;
  const seen = new Set(Object.keys(useChatStore.getState().turnCompletions));
  // A resync while Tasks is closed may have missed completions the feed never
  // saw; the next page open re-reads.
  onAppResync(() => {
    missing.add("*");
    version += 1;
    listeners.forEach((l) => l());
  });
  useChatStore.subscribe((state) => {
    let changed = false;
    for (const [key, rec] of Object.entries(state.turnCompletions)) {
      if (seen.has(key)) continue;
      seen.add(key);
      const row = turnRowFromEvent(rec.botId, rec.turnLog);
      if (row) rowsByUser.set(rec.userId, mergeTurnRow(rowsByUser.get(rec.userId) ?? [], row, perBot));
      else missing.add(rec.botId);
      changed = true;
    }
    if (changed) {
      version += 1;
      listeners.forEach((l) => l());
    }
  });
}

export function subscribeTimelineTurnFeed(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const timelineTurnFeedVersion = (): number => version;
/** Streamed rows for one user (the timeline's selected identity). */
export const timelineTurnFeedRows = (userId: string): readonly BotTurnRow[] => rowsByUser.get(userId) ?? [];

/** Take (and clear) the bots that need a re-read. */
export function takeMissingTurnBots(): string[] {
  const out = [...missing];
  missing.clear();
  return out;
}

/** Streamed rows over a snapshot: upsert by id, newest `perBot` per bot. */
export function overlayTurnRows(snapshot: readonly BotTurnRow[], live: readonly BotTurnRow[], perBot: number): BotTurnRow[] {
  let out = [...snapshot];
  for (const row of live) out = mergeTurnRow(out, row, perBot);
  return out;
}

/** Tests only. */
export function resetTimelineTurnFeedForTests(): void {
  started = false; rowsByUser.clear(); version = 0; missing.clear(); listeners.clear();
}
