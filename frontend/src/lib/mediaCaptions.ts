import { useSyncExternalStore } from "react";

/**
 * TASK-3611: the backend captions each uploaded image in the background and
 * sends the uploader's windows a `media_caption_changed` frame carrying the
 * caption. windowRelays relays it as this window event; the store below keeps
 * captions that arrived after a message was loaded, so the attachment shows
 * one without refetching history.
 */
export const MEDIA_CAPTION_CHANGED_WINDOW_EVENT = "app:media-caption-changed";

const captions = new Map<string, string>();
const listeners = new Set<() => void>();
let listening = false;

export function parseMediaCaptionChanged(detail: unknown): { assetId: string; caption: string } | null {
  const raw = detail as { _type?: unknown; asset_id?: unknown; caption?: unknown } | null;
  if (!raw || raw._type !== "media_caption_changed") return null;
  if (typeof raw.asset_id !== "string" || !raw.asset_id) return null;
  if (typeof raw.caption !== "string" || !raw.caption.trim()) return null;
  return { assetId: raw.asset_id, caption: raw.caption.trim() };
}

export function noteMediaCaption(assetId: string, caption: string): void {
  if (captions.get(assetId) === caption) return;
  captions.set(assetId, caption);
  listeners.forEach((l) => l());
}

function ensureListening(): void {
  if (listening || typeof window === "undefined") return;
  listening = true;
  window.addEventListener(MEDIA_CAPTION_CHANGED_WINDOW_EVENT, (e) => {
    const parsed = parseMediaCaptionChanged((e as CustomEvent).detail);
    if (parsed) noteMediaCaption(parsed.assetId, parsed.caption);
  });
}

function subscribe(listener: () => void): () => void {
  ensureListening();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The attachment's caption: from history when loaded, else from a live frame. */
export function useMediaCaption(assetId: string, fromHistory?: string): string | undefined {
  const live = useSyncExternalStore(subscribe, () => captions.get(assetId), () => undefined);
  return fromHistory || live;
}
