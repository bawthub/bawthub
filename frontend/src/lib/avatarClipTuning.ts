/**
 * TASK-3590: what the avatar motion selector knows about each clip that a
 * person can change, and what it reports about its choices. Shared by the
 * viewer, the selector and the server. Every avatar and model, nothing
 * per-character.
 */

/** Where a clip can play. Base slots follow the conversation; "gesture" is a one-shot over talking. */
export const CLIP_SLOTS = ["idle", "listening", "thinking", "talking", "gesture"] as const;
export type ClipSlot = (typeof CLIP_SLOTS)[number];

export function isClipSlot(v: unknown): v is ClipSlot {
  return typeof v === "string" && (CLIP_SLOTS as readonly string[]).includes(v);
}

/** Per model and clip, the part of a clip's metadata a person sets (by voting). */
export interface ClipTuning {
  /** Slots the clip may no longer be chosen for. */
  vetoedSlots: ClipSlot[];
  /** Playback speed multiplier (1 = as authored). */
  speed: number;
}

export const DEFAULT_TUNING: ClipTuning = { vetoedSlots: [], speed: 1 };

/** One stored tuning row, as GET /api/avatar/clip-tuning returns it. */
export interface ClipTuningRow extends ClipTuning {
  modelPath: string;
  clipId: string;
}

/** Bounds a stored speed is kept within. */
export const TUNING_SPEED_MIN = 0.4;
export const TUNING_SPEED_MAX = 2;

/** Validates a tuning body; returns the clean tuning or an error string. */
export function parseTuning(body: unknown): ClipTuning | string {
  const b = (body ?? {}) as Record<string, unknown>;
  if (!Array.isArray(b.vetoedSlots) || !b.vetoedSlots.every(isClipSlot)) return "vetoedSlots must be a list of slots";
  const speed = b.speed;
  if (typeof speed !== "number" || !Number.isFinite(speed) || speed < TUNING_SPEED_MIN || speed > TUNING_SPEED_MAX) {
    return `speed must be between ${TUNING_SPEED_MIN} and ${TUNING_SPEED_MAX}`;
  }
  return { vetoedSlots: [...new Set(b.vetoedSlots)], speed };
}

/** What the viewer is showing right now, as the motion player reports it. */
export interface NowPlaying {
  /** Stable id within the model: a library clip's name, or `pidle-<name>` for a model's own idle pack. */
  clipId: string;
  /** Short human name for the label. */
  label: string;
  slot: ClipSlot;
  /** Playback speed multiplier actually applied (1 = as authored). */
  speed: number;
  /** The selector's reason for choosing it. */
  why?: string;
  /** Head and gaze layers playing over it (look-away, glance, head tilt...). */
  mixins?: string[];
  /** The decision that chose it; a vote stores this so it joins the decision log. */
  decisionId?: string;
}

/** One choice the selector made, for the decision log (stage 2 trains on these). */
export interface MotionDecision {
  /** Unique id; votes reference it. */
  id: string;
  /** Wall time, ms. */
  at: number;
  /** "clip" for a base or gesture clip, "mixin" for a head/gaze layer. */
  kind: "clip" | "mixin";
  slot: ClipSlot;
  /** Chosen clip or mix-in id; "none" when the selector chose to add nothing. */
  choice: string;
  speed: number;
  /** Short reason, e.g. "calm 0.8 · cue agree · not recent". */
  why: string;
  /** Probability the choice had when it was sampled (1 for a forced pick). */
  p: number;
  /** Every eligible candidate and its score, highest first. */
  top: { id: string; score: number }[];
  /** Context features: phrase cue, classifier pick, speech energy, source, mix-ins playing. */
  signals?: Record<string, string | number>;
}
