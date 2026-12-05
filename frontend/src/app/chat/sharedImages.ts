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

/** Read and remove the files of one share; empty when it is gone. */
export async function takeSharedImages(id: string): Promise<File[]> {
  if (typeof caches === "undefined") return [];
  const cache = await caches.open(SHARE_CACHE);
  const prefix = new URL(`/__share/${encodeURIComponent(id)}/`, window.location.origin).href;
  const requests = (await cache.keys())
    .filter((request) => request.url.startsWith(prefix))
    .sort((a, b) => Number(a.url.slice(prefix.length)) - Number(b.url.slice(prefix.length)));

  const files: File[] = [];
  for (const request of requests) {
    const response = await cache.match(request);
    if (!response) continue;
    const blob = await response.blob();
    const name = decodeURIComponent(response.headers.get("X-Share-Name") || "shared-image");
    files.push(new File([blob], name, { type: blob.type || response.headers.get("Content-Type") || "" }));
  }
  await caches.delete(SHARE_CACHE);
  return files;
}

/** Attach a pending share to this composer and drop the URL parameter. */
export function useSharedImageIntake(addFiles: (files: File[]) => Promise<void> | void) {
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
    void takeSharedImages(sharedId)
      .then((files) => {
        if (files.length > 0) void addFilesRef.current(files);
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
