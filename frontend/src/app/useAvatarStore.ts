"use client";

import { apiError } from "@/lib/apiClient";
import { create } from "zustand";
import type { AnimationClipConfig } from "./avatar/types";
import { notifyRequestFailure } from "@/lib/notifications/notifyRequestFailure";
import { useAppStore } from "@/lib/useAppStore";

// ─── Defaults ────────────────────────────────────────────────────────────────

export const DEFAULT_AVATAR_MODEL = "/models/BawtHubMale.vrm";
export const DEFAULT_IDLE_ANIMATION = "Idle";

const FALLBACK_MODELS = [{ name: "BawtHubMale", path: DEFAULT_AVATAR_MODEL, hasPhoto: false }];

// ─── Store ───────────────────────────────────────────────────────────────────

interface AvatarStore {
  availableModels: { name: string; path: string; hasPhoto: boolean }[];
  animationClips: AnimationClipConfig[];
  modelsLoaded: boolean;
  animationsLoaded: boolean;
  /** The last read failed, so an empty list isn't an answer. */
  animationsFailed: boolean;
  /** Map of modelPath → timestamp, incremented when a photo is saved. Used to bust image cache in cards. */
  photoVersions: Record<string, number>;
  /** Animation a bot's reply chose — consumed by the AvatarViewer showing that bot, cleared after playing. */
  pendingAnimation: { name: string; botId: string } | null;

  /** `force` asks again even when a list is already loaded. */
  fetchModels: (force?: boolean) => Promise<void>;
  fetchAnimations: () => Promise<void>;
  renameModel: (oldPath: string, newName: string) => Promise<{ name: string; path: string } | null>;
  deleteModel: (modelPath: string) => Promise<boolean>;
  /** Call after a photo is saved for a model to force cards to re-fetch the image. */
  bumpPhotoVersion: (modelPath: string) => void;
  /** Queue an animation to play on the avatar (called from event stream handlers). */
  triggerAnimation: (name: string, botId: string) => void;
  /** Clear the pending animation after it has been consumed. */
  clearPendingAnimation: () => void;
}

export const useAvatarStore = create<AvatarStore>()((set, get) => ({
  availableModels: FALLBACK_MODELS,
  // Only clips the server says exist: a guessed list is a 404 per clip (TASK-3817).
  animationClips: [],
  modelsLoaded: false,
  animationsLoaded: false,
  animationsFailed: false,
  photoVersions: {},
  pendingAnimation: null,
  triggerAnimation: (name, botId) => set({ pendingAnimation: { name, botId } }),
  clearPendingAnimation: () => set({ pendingAnimation: null }),

  fetchModels: async (force = false) => {
    if (get().modelsLoaded && !force) return;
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
    set({ animationsFailed: false });
    try {
      const r = await fetch("/api/avatar/animations");
      const data: AnimationClipConfig[] | null = r.ok ? await r.json() : null;
      if (!Array.isArray(data)) set({ animationsFailed: true });
      else {
        // Sort alphabetically, then promote DEFAULT_IDLE_ANIMATION to front
        const sorted = [...data].sort((a, b) => a.name.localeCompare(b.name));
        const idleIdx = sorted.findIndex((c) => c.name === DEFAULT_IDLE_ANIMATION);
        if (idleIdx > 0) sorted.unshift(sorted.splice(idleIdx, 1)[0]);
        set({ animationClips: sorted, animationsLoaded: true });
      }
    } catch (err) {
      console.error("[AvatarStore] Failed to fetch animations:", err);
      set({ animationsFailed: true });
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
      if (!r.ok) throw await apiError(r, "Couldn't rename the avatar");
      const data: { name: string; path: string } = await r.json();
      set((state) => ({
        availableModels: state.availableModels.map((m) =>
          m.path === oldPath ? { ...m, ...data } : m
        ),
      }));
      return data;
    } catch (err) {
      notifyRequestFailure(err, "Couldn't rename the avatar.");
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
