/**
 * Images shared into the installed app from the OS share sheet (TASK-2778).
 *
 * public/share-target-sw.js stores a share in Cache Storage and opens
 * /chat?shared=<id>; the chat landing page forwards that parameter to the
 * bot's chat, and this hook moves the images into the composer once.
 */

import { useEffect, useRef } from "react";
import { useSearchParams } from "react-router-dom";

export const SHARE_CACHE = "bawthub-share-target";
export const SHARED_PARAM = "shared";

/** Sort key for `/__share/<id>/<index>`: share order, then file order. */
function shareOrder(url: string): [string, number] {
  const [, id = "", index = "0"] = new URL(url).pathname.split("/").filter(Boolean);
  return [id, Number(index)];
}

/**
 * Every share still pending, oldest first. Each share reloads the app, so the
 * files stay cached until the composer sends or removes them (TASK-2923);
 * the cache key travels with the attachment as its `shareKey`.
 */
export async function readPendingShares(): Promise<{ files: File[]; keys: string[] }> {
  const files: File[] = [];
  const keys: string[] = [];
  if (typeof caches === "undefined") return { files, keys };
  const cache = await caches.open(SHARE_CACHE);
  const requests = (await cache.keys())
    .filter((request) => new URL(request.url).pathname.startsWith("/__share/"))
    .sort((a, b) => {
      const [aId, aIndex] = shareOrder(a.url);
      const [bId, bIndex] = shareOrder(b.url);
      return aId === bId ? aIndex - bIndex : aId.length - bId.length || aId.localeCompare(bId);
    });

  for (const request of requests) {
    const response = await cache.match(request);
    if (!response) continue;
    const blob = await response.blob();
    const name = decodeURIComponent(response.headers.get("X-Share-Name") || "shared-image");
    files.push(new File([blob], name, { type: blob.type || response.headers.get("Content-Type") || "" }));
    keys.push(request.url);
  }
  return { files, keys };
}

/** Drop shared files that were sent or removed from the composer. */
export async function forgetSharedFiles(keys: string[]): Promise<void> {
  if (typeof caches === "undefined" || keys.length === 0) return;
  try {
    const cache = await caches.open(SHARE_CACHE);
    await Promise.all(keys.map((key) => cache.delete(key)));
  } catch (error) {
    console.warn("[share-target] could not drop shared images", error);
  }
}

/** Attach pending shares to this composer and drop the URL parameter. */
export function useSharedImageIntake(
  addFiles: (files: File[], shareKeys?: string[]) => Promise<void> | void,
) {
  const [searchParams, setSearchParams] = useSearchParams();
  const sharedId = searchParams.get(SHARED_PARAM);
  // Dropping the parameter re-runs the effect before the read finishes, so the
  // attach goes through a ref instead of being cancelled by that cleanup.
  const addFilesRef = useRef(addFiles);
  useEffect(() => {
    addFilesRef.current = addFiles;
  }, [addFiles]);

  useEffect(() => {
    if (!sharedId || takenShares.has(sharedId)) return;
    takenShares.add(sharedId);
    void readPendingShares()
      .then(({ files, keys }) => {
        if (files.length > 0) void addFilesRef.current(files, keys);
      })
      .catch((error) => console.warn("[share-target] could not read shared images", error));
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete(SHARED_PARAM);
        return next;
      },
      { replace: true },
    );
  }, [sharedId, setSearchParams]);
}

const takenShares = new Set<string>();

/** Register the share-target worker; installs without one still work as before. */
export function registerShareTargetWorker() {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  void navigator.serviceWorker
    .register("/share-target-sw.js")
    .catch((error) => console.warn("[share-target] worker registration failed", error));
}
