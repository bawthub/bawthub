"use client";

import { useEffect, useSyncExternalStore } from "react";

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

/** The 3D avatar's trigger catalog while it is visible; `visible` is the request's avatar_visible flag. */
export function useAvatarAnimations(visible: boolean): { visible: boolean; animations: AnimationChoice[] } {
  return { visible, animations: useAnimationCatalog(visible) };
}

/** Lazy until an avatar/voice consumer needs it; refresh on activation/mount. */
export function useAnimationCatalog(enabled: boolean): AnimationChoice[] {
  const current = useSyncExternalStore(subscribe, snapshot, () => EMPTY);
  useEffect(() => {
    if (enabled) void refreshAnimationCatalog();
  }, [enabled]);
  return enabled ? current : EMPTY;
}
