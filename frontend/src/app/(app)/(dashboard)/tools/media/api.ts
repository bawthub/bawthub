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
  created_at: string;
  storage_key: string | null;
  public_url: string | null;
  /** One-sentence image description; absent until the backend has written it. */
  caption?: string | null;
};
export type MediaPage = { items: MediaAsset[]; total: number; total_bytes: number; limit: number; offset: number };

export function assetUrl(asset: MediaAsset, variant?: "thumb" | "preview"): string {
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
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}
export function canDelete(asset: MediaAsset, user: string): boolean {
  return !!user && user !== "_anonymous" && (asset.owner_user_id === null || asset.owner_user_id === user);
}
async function requireOk(response: Response): Promise<void> {
  if (response.ok) return;
  const body = await response.json().catch(() => null);
  throw new Error(typeof body?.detail === "string" ? body.detail : typeof body?.error === "string" ? body.error : `Media request failed (${response.status})`);
}
export async function browseMedia(params: URLSearchParams, signal: AbortSignal): Promise<MediaPage> {
  const response = await fetch(`/api/chat/uploads?${params}`, { signal, cache: "no-store" });
  await requireOk(response);
  return response.json();
}
export async function deleteMedia(asset: MediaAsset, user: string): Promise<void> {
  const response = await fetch(`/api/chat/uploads?id=${encodeURIComponent(asset.asset_id)}`, {
    method: "DELETE", headers: { "X-Entity-Hint": user },
  });
  await requireOk(response);
}
