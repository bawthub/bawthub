/**
 * TASK-3693: a sent image never flashes. The optimistic bubble paints the
 * composer's local data URL; after upload the message switches to server
 * attachments whose thumb URL is not loaded yet. The local URL is kept per
 * asset so the bubble keeps showing it until the server copy is decoded, then
 * swaps to an already-decoded image (no blank frame) and the local copy is freed.
 *
 * Also remembers which messages already played their slide-in, so a remount
 * (optimistic → persisted, list re-render) never replays it.
 */
import { useEffect, useState } from "react";

const localByAsset = new Map<string, string>();

export function rememberLocalPreview(assetId: string, url: string): void {
  if (assetId && url) localByAsset.set(assetId, url);
}

export function localPreviewFor(assetId: string): string | undefined {
  return localByAsset.get(assetId);
}

export function forgetLocalPreview(assetId: string): void {
  localByAsset.delete(assetId);
}

const sizeBySrc = new Map<string, { width: number; height: number }>();

/**
 * Measure a composer image when it's attached, long before send, so the sent
 * bubble reserves its box from the first frame instead of growing once the
 * image decodes. Returns `url` for inline use.
 */
export function measureLocalImage(url: string): string {
  if (!url || sizeBySrc.has(url) || typeof Image === "undefined") return url;
  const img = new Image();
  img.onload = () => {
    if (img.naturalWidth && img.naturalHeight) sizeBySrc.set(url, { width: img.naturalWidth, height: img.naturalHeight });
  };
  img.src = url;
  return url;
}

export function localImageSize(url: string | undefined): { width: number; height: number } | undefined {
  return url ? sizeBySrc.get(url) : undefined;
}

/** Decode `remote` off-screen; resolves true once it can paint without a blank frame. */
function preload(remote: string): Promise<boolean> {
  if (typeof Image === "undefined") return Promise.resolve(false);
  const img = new Image();
  img.src = remote;
  return (typeof img.decode === "function" ? img.decode() : new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = reject;
  })).then(() => true, () => false);
}

/**
 * The src to paint. Whatever is already on screen stays until the next src is
 * decoded: the local preview for a known asset, or the previous src when the
 * same element switches source (e.g. the optimistic `local:N` id becoming the
 * uploaded asset). A failed decode still swaps, so a broken image isn't hidden.
 */
export function useStableImageSrc(assetId: string, remote: string): string {
  const [shown, setShown] = useState(() => localPreviewFor(assetId) ?? remote);
  const painted = shown === remote ? remote : (localPreviewFor(assetId) ?? shown);
  useEffect(() => {
    if (shown === remote) return;
    let live = true;
    void preload(remote).then(() => {
      if (!live) return;
      forgetLocalPreview(assetId);
      setShown(remote);
    });
    return () => { live = false; };
  }, [assetId, remote, shown]);
  return painted;
}

const animated = new Set<string>();

/** True only the first time a message id asks; later mounts don't replay the slide-in. */
export function claimEntryAnimation(id: string | undefined): boolean {
  if (!id) return true;
  if (animated.has(id)) return false;
  animated.add(id);
  return true;
}
