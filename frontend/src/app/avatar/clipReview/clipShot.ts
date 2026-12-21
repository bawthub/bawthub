import { isDownReason } from "@/lib/avatarClipReview";
import type { MyClipVote } from "./ClipReviewBar";

/**
 * TASK-3639: screenshots on clip votes. The viewer's canvas keeps its drawing
 * buffer, so its current frame can be read at any time.
 */

/** Longest side of a captured frame; enough to see a pose, small to upload. */
const MAX_SIDE = 1280;

/** The avatar's current frame over a dark background, as a JPEG data URL. */
export function captureAvatarFrame(): string | null {
  const src = document.querySelector<HTMLCanvasElement>("[data-avatar-canvas] canvas");
  if (!src || !src.width || !src.height) return null;
  const scale = Math.min(1, MAX_SIDE / Math.max(src.width, src.height));
  const out = document.createElement("canvas");
  out.width = Math.round(src.width * scale);
  out.height = Math.round(src.height * scale);
  const ctx = out.getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = "#0b1736"; // the canvas is transparent over the page background
  ctx.fillRect(0, 0, out.width, out.height);
  try {
    ctx.drawImage(src, 0, 0, out.width, out.height);
    return out.toDataURL("image/jpeg", 0.88);
  } catch {
    return null;
  }
}

export interface VoteRowLike {
  clipId: string;
  verdict: string;
  reasons: string[];
  note?: string | null;
  imageAssetId?: string | null;
}

export function clipVoteImageUrl(assetId: string | null | undefined): string | null {
  return assetId ? `/api/chat/uploads/${encodeURIComponent(assetId)}` : null;
}

export function myVoteFromRow(v: VoteRowLike): MyClipVote {
  return {
    verdict: v.verdict === "down" ? "down" : "up",
    reasons: v.reasons.filter(isDownReason),
    note: v.note ?? null,
    imageAssetId: v.imageAssetId ?? null,
    imageUrl: clipVoteImageUrl(v.imageAssetId),
  };
}
