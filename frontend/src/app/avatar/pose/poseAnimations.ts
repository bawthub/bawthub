/**
 * TASK-3511: the saved pose animations, loaded once when the viewer opens and
 * updated from this window's own saves and deletes.
 */
import { useEffect, useSyncExternalStore } from "react";
import type { PoseAnimation } from "@/lib/avatarPoseAnimation";
import { notify } from "../../notifications/notify";

export interface SavedPoseAnimation extends PoseAnimation { id: string }

const EMPTY: SavedPoseAnimation[] = [];
let list = EMPTY;
let loaded: Promise<void> | null = null;
const listeners = new Set<() => void>();
const set = (next: SavedPoseAnimation[]) => {
  list = [...next].sort((a, b) => a.name.localeCompare(b.name));
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const snapshot = () => list;

function load(): Promise<void> {
  loaded ??= (async () => {
    try {
      const res = await fetch("/api/avatar/pose-animations");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { animations: SavedPoseAnimation[] };
      set(body.animations);
    } catch {
      loaded = null; // optional feature; try again next time the viewer opens
    }
  })();
  return loaded;
}

export function usePoseAnimations(enabled: boolean): SavedPoseAnimation[] {
  const current = useSyncExternalStore(subscribe, snapshot, () => EMPTY);
  useEffect(() => { if (enabled) void load(); }, [enabled]);
  return enabled ? current : EMPTY;
}

export async function savePoseAnimation(anim: PoseAnimation): Promise<SavedPoseAnimation | null> {
  try {
    const res = await fetch("/api/avatar/pose-animations", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(anim),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
    const saved = body.animation as SavedPoseAnimation;
    set([...list.filter((a) => a.id !== saved.id && a.name !== saved.name), saved]);
    return saved;
  } catch (err) {
    notify.error(`Couldn't save the animation (${err instanceof Error ? err.message : "network error"})`, { source: "avatar" });
    return null;
  }
}

export async function deletePoseAnimation(id: string): Promise<boolean> {
  try {
    const res = await fetch(`/api/avatar/pose-animations/${encodeURIComponent(id)}`, { method: "DELETE" });
    if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
    set(list.filter((a) => a.id !== id));
    return true;
  } catch (err) {
    notify.error(`Couldn't delete the animation (${err instanceof Error ? err.message : "network error"})`, { source: "avatar" });
    return false;
  }
}
