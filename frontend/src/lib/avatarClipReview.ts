/**
 * TASK-3589: thumbs up/down on the avatar's animation clips. Shared by the
 * viewer (label, vote prompt) and the server (vote storage and its effect on
 * the clip's metadata). Every avatar and model, nothing per-character.
 */

import { isClipSlot, TUNING_SPEED_MAX, TUNING_SPEED_MIN, type ClipSlot, type ClipTuning } from "./avatarClipTuning";
import { BOT_SLUG_RE } from "./botSlug";

export { CLIP_SLOTS, isClipSlot, type ClipSlot, type ClipTuning, type NowPlaying } from "./avatarClipTuning";

export const SLOT_LABEL: Record<ClipSlot, string> = {
  idle: "Idle", listening: "Listening", thinking: "Thinking", talking: "Talking", gesture: "Gesture",
};

/** Quick reasons offered with a thumbs down. */
export const DOWN_REASONS = ["too_much_movement", "too_fast", "too_slow", "wrong_moment", "looks_broken"] as const;
export type DownReason = (typeof DOWN_REASONS)[number];

export const REASON_LABEL: Record<DownReason, string> = {
  too_much_movement: "Too much movement",
  too_fast: "Too fast",
  too_slow: "Too slow",
  wrong_moment: "Wrong moment",
  looks_broken: "Looks broken",
};

export interface ClipVoteInput {
  modelPath: string;
  clipId: string;
  clipLabel: string;
  slot: ClipSlot;
  speed: number;
  verdict: "up" | "down";
  reasons: DownReason[];
  note?: string;
  spokenText?: string;
  botSlug?: string;
  /** NowPlaying.decisionId: joins the vote to the selector's decision log. */
  decisionId?: string;
  /** TASK-3639: an attached screenshot's media asset id (ma_…). */
  imageAssetId?: string;
}

/** How a speed vote steps the clip's stored multiplier, and its limits. */
export const SPEED_STEP = 0.15;
export const SPEED_MIN = TUNING_SPEED_MIN;
export const SPEED_MAX = TUNING_SPEED_MAX;

/**
 * What a vote does to the clip. Up: nothing. Down with "too fast"/"too slow":
 * step the speed. Any other down only flags the clip for fixing: it keeps
 * playing (a down means "needs fixing", not "turn it off"). Turning a clip
 * off is an explicit action in the review list.
 */
export function applyVote(current: ClipTuning, vote: Pick<ClipVoteInput, "verdict" | "reasons" | "slot">): ClipTuning {
  if (vote.verdict !== "down") return current;
  const fast = vote.reasons.includes("too_fast");
  const slow = vote.reasons.includes("too_slow");
  if (fast === slow) return current;
  const factor = fast ? 1 - SPEED_STEP : 1 + SPEED_STEP;
  const speed = Math.round(Math.min(SPEED_MAX, Math.max(SPEED_MIN, current.speed * factor)) * 100) / 100;
  return { ...current, speed };
}

/**
 * TASK-3639: a person's second vote on a clip edits their first. The vote row
 * records whether it has stepped the clip's speed; each vote steps it at most
 * once, so removing and re-adding "too fast" can't step twice, while the first
 * speed reason still corrects. Vetoes are idempotent. An edit never undoes an
 * earlier effect (the review list does).
 */
export function applyVoteEdit(
  current: ClipTuning,
  prev: { speedStepped: boolean } | null,
  next: Pick<ClipVoteInput, "verdict" | "reasons" | "slot">,
): { tuning: ClipTuning; speedStepped: boolean } {
  const full = applyVote(current, next);
  const wantsStep = full.speed !== current.speed;
  const already = prev?.speedStepped ?? false;
  return {
    tuning: { vetoedSlots: full.vetoedSlots, speed: wantsStep && !already ? full.speed : current.speed },
    speedStepped: already || wantsStep,
  };
}

/**
 * `avatar_clip_tuning_changed` frames carry a clip's new tuning; windowRelays
 * relays them as this window event and open viewers of that model apply it.
 */
export const AVATAR_CLIP_TUNING_CHANGED_WINDOW_EVENT = "app:avatar-clip-tuning-changed";

export interface ClipTuningChange extends ClipTuning {
  modelPath: string;
  clipId: string;
}

export function parseClipTuningChanged(detail: unknown): ClipTuningChange | null {
  const raw = detail as Record<string, unknown> | null;
  if (!raw || raw._type !== "avatar_clip_tuning_changed" || typeof raw.modelPath !== "string" || typeof raw.clipId !== "string") return null;
  if (!Array.isArray(raw.vetoedSlots) || typeof raw.speed !== "number" || !(raw.speed > 0)) return null;
  return { modelPath: raw.modelPath, clipId: raw.clipId, vetoedSlots: raw.vetoedSlots.filter(isClipSlot), speed: raw.speed };
}

export function isDownReason(v: unknown): v is DownReason {
  return typeof v === "string" && (DOWN_REASONS as readonly string[]).includes(v);
}

/** Validates a vote body; returns the clean vote or an error string. */
export function parseVote(body: unknown): ClipVoteInput | string {
  const b = (body ?? {}) as Record<string, unknown>;
  const str = (v: unknown, max: number) => (typeof v === "string" && v.trim() && v.length <= max ? v.trim() : null);
  const modelPath = str(b.modelPath, 300);
  const clipId = str(b.clipId, 120);
  const clipLabel = str(b.clipLabel, 120) ?? clipId;
  if (!modelPath || !clipId || !clipLabel) return "modelPath and clipId are required";
  if (!isClipSlot(b.slot)) return "slot is invalid";
  if (b.verdict !== "up" && b.verdict !== "down") return "verdict must be up or down";
  const speed = typeof b.speed === "number" && Number.isFinite(b.speed) && b.speed > 0 && b.speed < 10 ? b.speed : 1;
  const reasons = Array.isArray(b.reasons) ? [...new Set(b.reasons.filter(isDownReason))] : [];
  const note = typeof b.note === "string" ? b.note.trim().slice(0, 2000) : "";
  const spoken = typeof b.spokenText === "string" ? b.spokenText.trim().slice(0, 2000) : "";
  const decisionId = typeof b.decisionId === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(b.decisionId) ? b.decisionId : undefined;
  const bot = typeof b.botSlug === "string" && BOT_SLUG_RE.test(b.botSlug) ? b.botSlug : undefined;
  const image = typeof b.imageAssetId === "string" && /^ma_[0-9A-Za-z]{10,40}$/.test(b.imageAssetId) ? b.imageAssetId : undefined;
  if (b.verdict === "down" && !reasons.length && !note && !image) return "a thumbs down needs a reason";
  return {
    modelPath, clipId, clipLabel, slot: b.slot, speed, verdict: b.verdict,
    reasons: b.verdict === "down" ? reasons : [],
    ...(note ? { note } : {}), ...(spoken ? { spokenText: spoken } : {}), ...(bot ? { botSlug: bot } : {}),
    ...(decisionId ? { decisionId } : {}), ...(image ? { imageAssetId: image } : {}),
  };
}
