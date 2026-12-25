/**
 * TASK-3655 / TASK-3662: a person's edited versions of her clips. Each one
 * plays in place of its clip in whatever slot the clip plays (idle, talking,
 * gesture): the motion rewrites the clip itself, so blending, speed and the
 * runtime corrections apply to the edit exactly as to the original.
 */
import type { PoseAnimation } from "@/lib/avatarPoseAnimation";
import type { ClipKey } from "@/lib/avatarClipKeyframes";
import type { CreatureMotion } from "../creature/CreatureMotion";
import { getActiveMotion, subscribeActiveMotion } from "../clipReview/activeMotion";

export type ClipOverride = PoseAnimation & { keys: ClipKey[] };

export class ClipOverrides {
  private overrides = new Map<string, ClipOverride>();
  /** The model the edits belong to. */
  private modelPath: string | null = null;
  private listeners = new Set<() => void>();
  /** Bumps on every change, for useSyncExternalStore. */
  version = 0;
  /** What the motion it was last synced to plays in place of its clips. */
  private synced: { motion: CreatureMotion; ids: Set<string> } | null = null;

  constructor(private readonly motion: () => CreatureMotion | null = () => getActiveMotion()?.motion ?? null) {}

  set(clipId: string, anim: ClipOverride | null): void {
    if (anim) this.overrides.set(clipId, anim);
    else this.overrides.delete(clipId);
    this.changed();
  }

  /** Drop another model's edits before this model's load, so a failed load can't leave them playing. */
  startModel(modelPath: string): void {
    if (this.modelPath !== modelPath) this.replaceAll(modelPath, []);
  }

  /** The model's whole saved set, handed to the motion once. */
  replaceAll(modelPath: string, rows: readonly { clipId: string; animation: ClipOverride }[]): void {
    this.modelPath = modelPath;
    this.overrides = new Map(rows.map((r) => [r.clipId, r.animation]));
    this.changed();
  }

  get(clipId: string): ClipOverride | undefined { return this.overrides.get(clipId); }

  subscribe = (l: () => void): (() => void) => { this.listeners.add(l); return () => { this.listeners.delete(l); }; };

  /** Hand the current set to the motion: edits in, reverted clips back to the original. */
  sync(): void {
    const motion = this.motion();
    if (!motion) { this.synced = null; return; }
    const before = this.synced?.motion === motion ? this.synced.ids : new Set<string>();
    for (const id of before) if (!this.overrides.has(id)) motion.setClipOverride(id, null);
    for (const [id, anim] of this.overrides) motion.setClipOverride(id, anim);
    this.synced = { motion, ids: new Set(this.overrides.keys()) };
  }

  private changed(): void {
    this.version++;
    this.sync();
    this.listeners.forEach((l) => l());
  }
}

/** One per page; a newly loaded body gets the edits too. */
export const clipOverrides = new ClipOverrides();
subscribeActiveMotion(() => clipOverrides.sync());
