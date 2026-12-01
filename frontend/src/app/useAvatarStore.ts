"use client";

import { create } from "zustand";
import type { AnimationClipConfig } from "./avatar/types";
import { useAppStore } from "./useAppStore";

// ─── Defaults ────────────────────────────────────────────────────────────────

export const DEFAULT_AVATAR_MODEL = "/models/SaylieWardrobe.vrm";
export const DEFAULT_IDLE_ANIMATION = "Idle";

const FALLBACK_MODELS = [{ name: "SaylieWardrobe", path: DEFAULT_AVATAR_MODEL, hasPhoto: false }];

// Kept as fallback if the API is unreachable. Breathing Idle is first so it
// auto-plays as the procedural idle.
const FALLBACK_ANIMATIONS: AnimationClipConfig[] = [
  { name: "Breathing Idle",       path: "/models/animations/Breathing Idle.fbx" },
  { name: "Acknowledging",        path: "/models/animations/acknowledging.fbx" },
  { name: "Angry Gesture",        path: "/models/animations/angry gesture.fbx" },
  { name: "Annoyed Head Shake",   path: "/models/animations/annoyed head shake.fbx" },
  { name: "Being Cocky",          path: "/models/animations/being cocky.fbx" },
  { name: "Dismissing Gesture",   path: "/models/animations/dismissing gesture.fbx" },
  { name: "Happy Hand Gesture",   path: "/models/animations/happy hand gesture.fbx" },
  { name: "Hard Head Nod",        path: "/models/animations/hard head nod.fbx" },
  { name: "Head Nod Yes",         path: "/models/animations/head nod yes.fbx" },
  { name: "Lengthy Head Nod",     path: "/models/animations/lengthy head nod.fbx" },
  { name: "Look Away Gesture",    path: "/models/animations/look away gesture.fbx" },
  { name: "Relieved Sigh",        path: "/models/animations/relieved sigh.fbx" },
  { name: "Sarcastic Head Nod",   path: "/models/animations/sarcastic head nod.fbx" },
  { name: "Shaking Head No",      path: "/models/animations/shaking head no.fbx" },
  { name: "Thoughtful Head Shake",path: "/models/animations/thoughtful head shake.fbx" },
  { name: "Weight Shift",         path: "/models/animations/weight shift.fbx" },
];

// ─── Store ───────────────────────────────────────────────────────────────────

interface AvatarStore {
  availableModels: { name: string; path: string; hasPhoto: boolean }[];
  animationClips: AnimationClipConfig[];
  modelsLoaded: boolean;
  animationsLoaded: boolean;
  /** Map of modelPath → timestamp, incremented when a photo is saved. Used to bust image cache in cards. */
  photoVersions: Record<string, number>;
  /** Animation name queued by LLM response — consumed by AvatarViewer, cleared after playing. */
  pendingAnimation: string | null;

  fetchModels: () => Promise<void>;
  fetchAnimations: () => Promise<void>;
  renameModel: (oldPath: string, newName: string) => Promise<{ name: string; path: string } | null>;
  deleteModel: (modelPath: string) => Promise<boolean>;
  /** Call after a photo is saved for a model to force cards to re-fetch the image. */
  bumpPhotoVersion: (modelPath: string) => void;
  /** Queue an animation to play on the avatar (called from event stream handlers). */
  triggerAnimation: (name: string) => void;
  /** Clear the pending animation after it has been consumed. */
  clearPendingAnimation: () => void;
}

export const useAvatarStore = create<AvatarStore>()((set, get) => ({
  availableModels: FALLBACK_MODELS,
  animationClips: FALLBACK_ANIMATIONS,
  modelsLoaded: false,
  animationsLoaded: false,
  photoVersions: {},
  pendingAnimation: null,
  triggerAnimation: (name) => set({ pendingAnimation: name }),
  clearPendingAnimation: () => set({ pendingAnimation: null }),

  fetchModels: async () => {
    if (get().modelsLoaded) return;
    try {
      const r = await fetch("/api/avatar/models");
      if (!r.ok) return;
      const data: { name: string; path: string; hasPhoto: boolean }[] = await r.json();
      if (Array.isArray(data) && data.length > 0) {
        set({ availableModels: data, modelsLoaded: true });
      }
    } catch (err) {
      console.error("[AvatarStore] Failed to fetch models:", err);
    }
  },

  fetchAnimations: async () => {
    if (get().animationsLoaded) return;
    try {
      const r = await fetch("/api/avatar/animations");
      if (!r.ok) return;
      const data: AnimationClipConfig[] = await r.json();
      if (Array.isArray(data) && data.length > 0) {
        // Sort alphabetically, then promote DEFAULT_IDLE_ANIMATION to front
        const sorted = [...data].sort((a, b) => a.name.localeCompare(b.name));
        const idleIdx = sorted.findIndex((c) => c.name === DEFAULT_IDLE_ANIMATION);
        if (idleIdx > 0) sorted.unshift(sorted.splice(idleIdx, 1)[0]);
        set({ animationClips: sorted, animationsLoaded: true });
      }
    } catch (err) {
      console.error("[AvatarStore] Failed to fetch animations:", err);
    }
  },

  bumpPhotoVersion: (modelPath: string) => {
    set((state) => ({
      photoVersions: { ...state.photoVersions, [modelPath]: Date.now() },
      availableModels: state.availableModels.map((m) =>
        m.path === modelPath ? { ...m, hasPhoto: true } : m
      ),
    }));
  },

  renameModel: async (oldPath: string, newName: string) => {
    try {
      const r = await fetch("/api/avatar/models", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: oldPath, newName }),
      });
      if (!r.ok) return null;
      const data: { name: string; path: string } = await r.json();
      set((state) => ({
        availableModels: state.availableModels.map((m) =>
          m.path === oldPath ? { ...m, ...data } : m
        ),
      }));
      return data;
    } catch (err) {
      console.error("[AvatarStore] Failed to rename model:", err);
      return null;
    }
  },

  deleteModel: async (modelPath: string) => {
    try {
      const r = await fetch("/api/avatar/models", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: modelPath }),
      });
      if (!r.ok) return false;
      set((state) => {
        const nextModels = state.availableModels.filter((m) => m.path !== modelPath);
        const nextPhotos = { ...state.photoVersions };
        delete nextPhotos[modelPath];
        return {
          // Deleting the last model must not leave it listed; fall back to defaults.
          availableModels: nextModels.length > 0 ? nextModels : FALLBACK_MODELS,
          photoVersions: nextPhotos,
        };
      });
      // Clear selectedAvatarModel if the deleted model was the active one
      const appStore = useAppStore.getState();
      if (appStore.selectedAvatarModel === modelPath) {
        appStore.setSelectedAvatarModel("");
      }
      return true;
    } catch (err) {
      console.error("[AvatarStore] Failed to delete model:", err);
      return false;
    }
  },
}));
