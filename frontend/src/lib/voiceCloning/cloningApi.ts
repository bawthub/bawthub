/**
 * TASK-2664: Pocket voice cloning, turned on with the owner's Hugging Face
 * token. The token goes straight to the server and is never kept in the
 * browser (no storage, no state after the request).
 */

/** Settings → Voice, scrolled to the cloning section. */
export const VOICE_CLONING_ANCHOR = "voice-cloning";
export const VOICE_CLONING_SETTINGS_PATH = `/voice/voices#${VOICE_CLONING_ANCHOR}`;

export const HF_JOIN_URL = "https://huggingface.co/join";
export const HF_LOGIN_URL = "https://huggingface.co/login";
export const POCKET_TERMS_URL = "https://huggingface.co/kyutai/pocket-tts";
export const HF_NEW_TOKEN_URL = "https://huggingface.co/settings/tokens/new?tokenType=read";

export type DownloadState = "idle" | "downloading" | "ready" | "error" | "restarting";

export interface CloningStatus {
  pocket_installed: boolean;
  mode: "cloning" | "preset";
  cloning_available: boolean;
  token_present: boolean;
  download: { state: DownloadState; bytes: number; total: number | null; error: string | null };
  alba_ready: boolean;
  /** Pocket is restarting after a token change; pocket_installed may read false meanwhile. */
  restarting: boolean;
}

export type TokenResult = "ok" | "invalid_token" | "terms_not_accepted" | "network" | "pocket_unavailable" | "error";

const STATUS_URL = "/api/v1/tts/admin/pocket/cloning";
const TOKEN_URL = "/api/v1/tts/admin/pocket/cloning/token";
const PREVIEW_URL = "/api/v1/tts/admin/pocket/cloning/preview";

export async function getCloningStatus(fetcher: typeof fetch = fetch): Promise<CloningStatus> {
  const response = await fetcher(STATUS_URL, { cache: "no-store" });
  if (!response.ok) throw new Error(`Voice cloning status failed (${response.status})`);
  return (await response.json()) as CloningStatus;
}

/** Check and save a token. Nothing is saved unless the result is "ok". */
export async function saveCloningToken(token: string, fetcher: typeof fetch = fetch): Promise<TokenResult> {
  let response: Response;
  try {
    response = await fetcher(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    });
  } catch {
    return "network";
  }
  const body = (await response.json().catch(() => ({}))) as { result?: unknown };
  const result = body.result;
  if (response.ok && result === "ok") return "ok";
  if (result === "invalid_token" || result === "terms_not_accepted" || result === "network" || result === "pocket_unavailable") return result;
  return "error";
}

export async function removeCloningToken(fetcher: typeof fetch = fetch): Promise<void> {
  const response = await fetcher(TOKEN_URL, { method: "DELETE" });
  if (!response.ok) throw new Error(`Removing the token failed (${response.status})`);
}

export async function fetchAlbaPreview(signal?: AbortSignal, fetcher: typeof fetch = fetch): Promise<Blob> {
  const response = await fetcher(PREVIEW_URL, { method: "POST", signal });
  if (!response.ok) throw new Error(`Preview failed (${response.status})`);
  return response.blob();
}

export const TOKEN_MESSAGES: Record<Exclude<TokenResult, "ok">, string> = {
  invalid_token: "That token isn't valid. Copy it again from Hugging Face; it starts with hf_.",
  terms_not_accepted: "You haven't accepted Kyutai's terms yet.",
  network: "Can't reach Hugging Face. Check this computer's internet connection, then try again.",
  pocket_unavailable: "The voice service isn't running right now, so the token wasn't saved. Try again in a minute.",
  error: "Something went wrong saving the token. Nothing was changed; try again.",
};

/** A pasted token, trimmed; null when it can't be a Hugging Face token. */
export function normalizeToken(raw: string): string | null {
  const token = raw.trim();
  return /^hf_[A-Za-z0-9]{20,}$/.test(token) ? token : null;
}

export function downloadPercent(download: CloningStatus["download"]): number | null {
  if (!download.total || download.total <= 0) return null;
  return Math.min(100, Math.round((download.bytes / download.total) * 100));
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`;
  return `${Math.round(bytes / 1e3)} KB`;
}
