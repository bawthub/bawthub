// Server-side helpers for localizing + optimizing container icons.
//
// Everything that ends up on a container card must be a LOCAL, display-sized
// blob — we never hotlink a third-party CDN at full resolution. Each helper
// fetches an icon (from an explicit URL, or by deriving dashboard-icons CDN
// candidates from the image name), downscales it to a small alpha-preserving
// WebP, and persists it through the standard upload pipeline.
//
// Used by the Unraid / echo Docker sync routes to populate
// UnraidContainer.customIconUrl.

import {
  CDN_FORMATS,
  imageToIconSlugCandidates,
  slugToCdnUrl,
} from "@/lib/unraidIconResolver";
import { persistImageBuffer } from "@/lib/uploads-server";
import sharp from "sharp";

// Container icons render in a ~40px box. 128px gives 2× retina headroom;
// WebP keeps alpha so transparent logos stay clean.
const ICON_MAX_PX = 128;

const FETCH_TIMEOUT_MS = 4000;
const MAX_DOWNLOAD_BYTES = 5 * 1024 * 1024; // 5 MB ceiling on the source download
const MIN_DOWNLOAD_BYTES = 64; // implausibly small — bail

type FetchedImage = { buffer: Buffer; mime: string };

/** Downscale to a display-optimized WebP and persist it. Returns the local
 *  serve URL, or null on any failure (must never break a sync run). */
async function optimizeAndPersist(buffer: Buffer, name: string): Promise<string | null> {
  try {
    const optimized = await sharp(buffer)
      .resize(ICON_MAX_PX, ICON_MAX_PX, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer();
    const result = await persistImageBuffer(optimized, "image/webp", `docker-icon-${name}.webp`);
    return result.url;
  } catch (err) {
    console.warn(
      `[iconFetcher] optimize/persist failed (${name}):`,
      err instanceof Error ? err.message : err,
    );
    return null;
  }
}

/** Fetch `url` as an image whose content-type starts with `mimePrefix`, within
 * the size bounds; null on any failure. */
async function fetchImage(url: string, mimePrefix: string): Promise<FetchedImage | null> {
  let response: Response;
  try {
    response = await fetch(url, { method: "GET", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  } catch {
    return null;
  }
  if (!response.ok) return null;
  const contentType = (response.headers.get("content-type") || "").toLowerCase();
  if (!contentType.startsWith(mimePrefix)) return null;
  const contentLength = Number(response.headers.get("content-length") || 0);
  if (contentLength && contentLength > MAX_DOWNLOAD_BYTES) return null;
  try {
    const arrayBuffer = await response.arrayBuffer();
    if (arrayBuffer.byteLength > MAX_DOWNLOAD_BYTES) return null;
    if (arrayBuffer.byteLength < MIN_DOWNLOAD_BYTES) return null;
    return { buffer: Buffer.from(arrayBuffer), mime: contentType.split(";")[0] };
  } catch {
    return null;
  }
}

/** Fetch an arbitrary image URL, accepting any image/* content-type. */
async function fetchAnyImage(url: string): Promise<FetchedImage | null> {
  if (!url || !/^https?:\/\//i.test(url)) return null;
  return fetchImage(url, "image/");
}

/** Try each (slug × format) combination until something resolves. */
async function tryFetchSlug(slug: string): Promise<FetchedImage | null> {
  for (const { ext, mime } of CDN_FORMATS) {
    const image = await fetchImage(slugToCdnUrl(slug, ext), mime);
    if (image) return { buffer: image.buffer, mime };
  }
  return null;
}

/**
 * Localize + optimize an icon from an explicit URL (e.g. a container's
 * upstream `net.unraid.docker.icon` label). Returns the local URL or null.
 */
export async function fetchAndStoreIconFromUrl(
  url: string | null | undefined,
): Promise<string | null> {
  if (!url) return null;
  const fetched = await fetchAnyImage(url);
  if (!fetched) return null;
  const name = (url.split("/").pop() || "url").replace(/\.[a-z0-9]+$/i, "").slice(0, 40) || "url";
  return optimizeAndPersist(fetched.buffer, name);
}

/**
 * Localize + optimize an icon by deriving dashboard-icons CDN candidates from
 * the Docker image name. Returns the local URL or null.
 */
export async function fetchAndStoreContainerIcon(
  image: string | null | undefined,
): Promise<string | null> {
  const candidates = imageToIconSlugCandidates(image);
  if (candidates.length === 0) return null;

  for (const slug of candidates) {
    const fetched = await tryFetchSlug(slug);
    if (!fetched) continue;
    const url = await optimizeAndPersist(fetched.buffer, slug);
    if (url) return url;
  }
  return null;
}
