/**
 * TASK-4176: the media library's pages, patched from `media_library_changed`
 * frames. A frame carries the added or removed item as GET /v1/uploads lists
 * it. Its `at` and the list's `as_of` share llm-bawt's clock, so a list read
 * after a change is never changed by it a second time.
 */
import type { MediaAsset, MediaPage } from "./api";

export type MediaChange = { change: "added" | "removed"; item: MediaAsset; at: number };
export type MediaFilters = { kind?: string; source?: string; q?: string; since?: string; until?: string; offset: number };
/** A page as shown: `waiting` are matching new items held back so nothing moves. */
export type LiveMediaPage = MediaPage & { waiting?: MediaAsset[] };

export function parseMediaChange(detail: unknown): MediaChange | null {
  const raw = detail as { _type?: unknown; change?: unknown; at?: unknown; item?: Partial<MediaAsset> | null } | null;
  if (!raw || raw._type !== "media_library_changed" || typeof raw.at !== "number") return null;
  if (raw.change !== "added" && raw.change !== "removed") return null;
  const item = raw.item;
  if (!item || typeof item.asset_id !== "string" || !item.asset_id) return null;
  if (typeof item.size_bytes !== "number" || typeof item.created_at !== "string") return null;
  return { change: raw.change, item: item as MediaAsset, at: raw.at };
}

/** The server's filter (`MediaAssetsDB.browse`) for one item. */
export function matchesFilters(item: MediaAsset, { kind, source, q, since, until }: MediaFilters): boolean {
  if (kind && item.kind !== kind) return false;
  if (source && item.source !== source) return false;
  const created = Date.parse(item.created_at);
  if (since && created < Date.parse(since)) return false;
  if (until && created >= Date.parse(until)) return false;
  const query = q?.trim().toLowerCase();
  if (!query) return true;
  const fields = [item.asset_id, item.filename, item.mime_type, item.storage_key, item.owner_user_id];
  if (fields.some((field) => field?.toLowerCase().includes(query))) return true;
  const caption = item.caption?.toLowerCase() ?? "";
  return query.split(/\s+/).every((word) => caption.includes(word));
}

/** `page` after one change; the same object when the change isn't news to it. */
export function applyMediaChange(page: LiveMediaPage, { change, item, at }: MediaChange, filters: MediaFilters, mayInsert: boolean): LiveMediaPage {
  if (at < page.as_of) return page;
  const waiting = page.waiting ?? [];
  const isItem = (other: MediaAsset) => other.asset_id === item.asset_id;
  if (change === "added") {
    if (page.items.some(isItem) || waiting.some(isItem) || !matchesFilters(item, filters)) return page;
    // Behind items already waiting, or it would land above newer ones.
    if (!mayInsert || filters.offset || waiting.length) return { ...page, waiting: [item, ...waiting] };
    return { ...page, items: [item, ...page.items].slice(0, page.limit),
      total: page.total + 1, total_bytes: page.total_bytes + item.size_bytes };
  }
  // A waiting item was never counted.
  if (waiting.some(isItem)) return { ...page, waiting: waiting.filter((other) => !isItem(other)) };
  const shown = page.items.some(isItem);
  if (!shown && !matchesFilters(item, filters)) return page;
  return { ...page, items: shown ? page.items.filter((other) => !isItem(other)) : page.items,
    total: Math.max(0, page.total - 1), total_bytes: Math.max(0, page.total_bytes - item.size_bytes) };
}

/** Changes kept for lists still loading; far more than one read can overlap. */
const MAX_RECENT = 200;

/** Remember a change; false when it was already seen (the stream replays after a reconnect). */
export function noteMediaChange(recent: MediaChange[], change: MediaChange): boolean {
  if (recent.some((old) => old.change === change.change && old.item.asset_id === change.item.asset_id)) return false;
  recent.push(change);
  if (recent.length > MAX_RECENT) recent.shift();
  return true;
}
