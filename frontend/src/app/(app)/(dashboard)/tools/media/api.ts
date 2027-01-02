import { requestJson } from "@/lib/apiClient";
import { failureShownByCaller } from "@/lib/backgroundRequest";

export type MediaAsset = {
  asset_id: string;
  kind: "image" | "file";
  filename: string | null;
  mime_type: string;
  size_bytes: number;
  width: number | null;
  height: number | null;
  source: string;
  owner_user_id: string | null;
  can_delete?: boolean;
  created_at: string;
  storage_key: string | null;
  public_url: string | null;
  /** One-sentence image description; absent until the backend has written it. */
  caption?: string | null;
};
/** `as_of` is when the server read the list, in its own clock's milliseconds. */
export type MediaPage = { items: MediaAsset[]; total: number; total_bytes: number; limit: number; offset: number; as_of: number };

export function assetUrl(asset: MediaAsset, variant?: "thumb" | "preview" | "full"): string {
  return `/api/chat/uploads/${encodeURIComponent(asset.asset_id)}${variant && asset.kind === "image" ? `/${variant}` : ""}`;
}
export function shareUrl(asset: MediaAsset, origin: string): string {
  // public_url is relative when the install sets no public origin (TASK-2140).
  return new URL(asset.public_url || assetUrl(asset), origin).href;
}
/** Added with this page's Upload button, rather than sent in a chat. */
export function inLibrary(asset: MediaAsset): boolean {
  return asset.storage_key?.startsWith("library/") ?? false;
}
export function sourceLabel(asset: MediaAsset): string {
  return inLibrary(asset) ? "uploaded here" : asset.source.replaceAll("_", " ");
}
export function canDelete(asset: MediaAsset, user: string): boolean {
  return !!user && user !== "_anonymous" && (asset.can_delete === true || asset.owner_user_id === null || asset.owner_user_id === user);
}
export async function browseMedia(params: URLSearchParams, signal: AbortSignal): Promise<MediaPage> {
  return requestJson<MediaPage>(`/api/chat/uploads?${params}`, failureShownByCaller({ signal }), "Media request failed");
}
export async function deleteMedia(asset: MediaAsset, user: string): Promise<void> {
  await requestJson<unknown>(`/api/chat/uploads?id=${encodeURIComponent(asset.asset_id)}`, failureShownByCaller({
    method: "DELETE", headers: { "X-Entity-Hint": user },
  }), "Media request failed");
}
