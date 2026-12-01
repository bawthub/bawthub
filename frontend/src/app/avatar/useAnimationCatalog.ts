"use client";

import { useEffect, useSyncExternalStore } from "react";
import { useLive2DEmoteCatalog } from "./pip/live2dEmotes";

export interface AnimationChoice {
  name: string;
  description: string | null;
}

const EMPTY: AnimationChoice[] = [];
let catalog = EMPTY;
let pending: Promise<void> | null = null;
const listeners = new Set<() => void>();
const snapshot = () => catalog;
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

/** Shared in-flight fetch and cache for text streaming and the legacy voice WS. */
export function refreshAnimationCatalog(): Promise<void> {
  if (pending) return pending;
  pending = (async () => {
    try {
      const response = await fetch("/api/avatar/animation-triggers");
      if (!response.ok) throw new Error("Animation catalog unavailable");
      const rows: (AnimationChoice & { enabled: boolean })[] = await response.json();
      catalog = rows.filter((row) => row.enabled)
        .map(({ name, description }) => ({ name, description }));
    } catch {
      // Animation selection is optional; catalog outages must not block chat.
      catalog = EMPTY;
    }
    listeners.forEach((listener) => listener());
  })().finally(() => { pending = null; });
  return pending;
}

/**
 * TASK-533: what the classifier should pick from right now. The 3D avatar page
 * uses the global trigger catalog; otherwise a mounted Live2D avatar (PIP or
 * voice stage) offers its own model's emotes, possibly none. `visible` is the
 * request's avatar_visible flag.
 */
export function useAvatarAnimations(threeDVisible: boolean): { visible: boolean; animations: AnimationChoice[] } {
  const global = useAnimationCatalog(threeDVisible);
  const live2d = useLive2DEmoteCatalog();
  return threeDVisible
    ? { visible: true, animations: global }
    : { visible: live2d.present, animations: live2d.catalog };
}

/** Lazy until an avatar/voice consumer needs it; refresh on activation/mount. */
export function useAnimationCatalog(enabled: boolean): AnimationChoice[] {
  const current = useSyncExternalStore(subscribe, snapshot, () => EMPTY);
  useEffect(() => {
    if (enabled) void refreshAnimationCatalog();
  }, [enabled]);
  return enabled ? current : EMPTY;
}
