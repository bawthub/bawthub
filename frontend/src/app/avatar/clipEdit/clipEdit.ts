/**
 * TASK-3655: open an idle clip in the pose editor as keys, and save or revert
 * the person's edited version (the clip's override).
 */
import { apiError } from "@/lib/apiClient";
import { clipToKeys, quatAngle, type ClipKey } from "@/lib/avatarClipKeyframes";
import { KEY_SNAP, samplePose, type PoseKey, type Quat } from "@/lib/avatarPoseAnimation";
import { notify } from "@/lib/notifications/notify";
import { serverErrorAlreadyShown } from "@/lib/requestError";
import { getActiveMotion } from "../clipReview/activeMotion";
import { clipOverrides, type ClipOverride } from "./clipOverrides";

/** What a draft in the pose editor was opened from. */
export interface ClipSource {
  modelPath: string;
  clipId: string;
  label: string;
  /** The keys as opened, to tell what the person changed. */
  original: ClipKey[];
}

export interface PoseEdit { t: number; bone: string; before: Quat; after: Quat }

/** Joints turned by less than this (radians) don't count as edited. */
const MOVED = 0.01;

/** Every joint the person moved, at each key time, with its rotation before and after. */
export function poseEdits(original: ClipKey[], edited: PoseKey[], duration: number): PoseEdit[] {
  const before = { duration, loop: false, interp: "linear" as const, keys: original };
  const out: PoseEdit[] = [];
  for (const key of edited) {
    // The nearest original key, not the first within snap: recorded keys can sit closer than that.
    let match: ClipKey | undefined;
    for (const k of original) {
      if (Math.abs(k.t - key.t) < KEY_SNAP && (!match || Math.abs(k.t - key.t) < Math.abs(match.t - key.t))) match = k;
    }
    const was = match?.bones ?? samplePose(before, key.t);
    for (const [bone, q] of Object.entries(key.bones)) {
      const b = was[bone];
      if (b && quatAngle(b, q) > MOVED) out.push({ t: key.t, bone, before: b, after: q });
    }
  }
  return out;
}

/** The model's saved overrides, so they play in this window (page load and resync). */
export async function loadClipOverrides(modelPath: string, signal?: AbortSignal): Promise<void> {
  clipOverrides.startModel(modelPath);
  try {
    const res = await fetch(`/api/avatar/clip-overrides?model=${encodeURIComponent(modelPath)}`, { credentials: "same-origin", signal });
    if (!res.ok) return;
    const body = (await res.json()) as { overrides?: { clipId: string; animation: ClipOverride }[] };
    // The GET is the whole set for the model: replace, so a revert in another window drops here too.
    if (signal?.aborted) return;
    clipOverrides.replaceAll(modelPath, body.overrides ?? []);
  } catch { /* optional: clips play as recorded */ }
}

/**
 * Any clip she plays, as keys for the pose editor, read at once from the clip
 * itself (TASK-3662). An edited clip opens its saved keys instead.
 */
export function clipAsKeys(clipId: string, label: string, slot?: string): { source: ClipSource; anim: ClipOverride } | null {
  const active = getActiveMotion();
  if (!active) return null;
  const saved = clipOverrides.get(clipId);
  if (saved) return { source: { modelPath: active.modelPath, clipId, label, original: saved.keys }, anim: saved };
  const clip = active.motion.readClip(clipId, slot);
  if (!clip) {
    notify.error(`${label} can't be opened: this body has no such clip`, { source: "avatar" });
    return null;
  }
  const keys = clipToKeys(clip);
  return {
    source: { modelPath: active.modelPath, clipId, label, original: keys },
    anim: { name: label, duration: clip.duration, loop: true, interp: "linear", keys },
  };
}

export async function saveClipOverride(source: ClipSource, anim: ClipOverride): Promise<boolean> {
  try {
    const res = await fetch("/api/avatar/clip-overrides", {
      method: "PUT",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        modelPath: source.modelPath, clipId: source.clipId, clipLabel: source.label,
        animation: anim, edits: poseEdits(source.original, anim.keys, anim.duration),
      }),
    });
    if (!res.ok) throw await apiError(res);
    const body = (await res.json()) as { animation: ClipOverride };
    clipOverrides.set(source.clipId, body.animation);
    notify.success(`${source.label} saved: your version plays instead of the original`, { source: "avatar" });
    return true;
  } catch (e) {
    if (!serverErrorAlreadyShown(e)) notify.error(`Couldn't save ${source.label} (${e instanceof Error ? e.message : "network error"})`, { source: "avatar" });
    return false;
  }
}

export async function revertClipOverride(modelPath: string, clipId: string, label: string): Promise<boolean> {
  try {
    const res = await fetch(`/api/avatar/clip-overrides?model=${encodeURIComponent(modelPath)}&clip=${encodeURIComponent(clipId)}`, { method: "DELETE", credentials: "same-origin" });
    if (!res.ok) throw await apiError(res);
    clipOverrides.set(clipId, null);
    notify.success(`${label} reverted: the original clip plays again`, { source: "avatar" });
    return true;
  } catch (e) {
    if (!serverErrorAlreadyShown(e)) notify.error(`Couldn't revert ${label} (${e instanceof Error ? e.message : "network error"})`, { source: "avatar" });
    return false;
  }
}
