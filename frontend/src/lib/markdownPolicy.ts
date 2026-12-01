import { proxifyUploadUrl } from "./uploadUrls";

export const TASK_REFERENCE_PROTOCOL = "task-reference:";

/**
 * Shared URL policy for both variants. Rich images additionally allow common raster data URLs.
 * Image sources pointing at our own upload store are made origin-relative so they load on
 * every BawtHub host (bots paste the public app.bawthub.com link; dev/LAN pages can't auth it).
 */
export function markdownUrlTransform(url: string, key?: string): string {
  const trimmed = url.trim();
  const normalized = key === "src" ? proxifyUploadUrl(trimmed) : trimmed;
  if (
    /^(?:https?:|mailto:)/i.test(normalized) ||
    normalized.startsWith("/") ||
    normalized.startsWith("./") ||
    normalized.startsWith("../") ||
    normalized.startsWith("#") ||
    normalized.startsWith(TASK_REFERENCE_PROTOCOL) ||
    (key === "src" && /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,/i.test(normalized))
  ) {
    return normalized;
  }
  return "";
}
