"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";
import { DEVICE_STORE_KEYS } from "@/lib/prefKeys";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface AppStore {
  /** Slug of the globally-selected bot. Single source of truth across all pages. */
  selectedBot: string;
  /** Active user id — a read-only mirror. Change it only through
   *  src/lib/selectedUser.ts (validated against live profiles). */
  selectedUser: string;
  /** Currently-selected voice ID. */
  selectedVoiceId: string;
  /** Provider that owns `selectedVoiceId` (e.g. "moshi", "azure"). Persisted
   *  alongside the voice id so the UI knows where the selection routes
   *  before any backend roundtrip. Empty string when unknown / pre-TASK-174. */
  /** Path of the currently-selected avatar model (e.g. /models/BawtHubMale.vrm). */
  selectedAvatarModel: string;
  /** Whether the right-side bot bar is currently hidden (synced from useMenuPanels). */
  botBarHidden: boolean;

  setSelectedBot: (botId: string) => void;
  /** Internal to src/lib/selectedUser.ts. */
  setSelectedUser: (userId: string) => void;
  setSelectedVoiceId: (voiceId: string) => void;
  setSelectedAvatarModel: (path: string) => void;
  setBotBarHidden: (hidden: boolean) => void;
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

/**
 * App-level settings store, persisted to localStorage via Zustand's persist
 * middleware so values are available synchronously on every page load without
 * waiting for the async server-preferences fetch.
 *
 * Server preferences (PreferencesContext) act as the authoritative source and
 * reconcile into this store once on load — see AppPreferencesSync.tsx.
 */
export const useAppStore = create<AppStore>()(
  persist(
    (set) => ({
      selectedBot: "",
      selectedUser: "",
      selectedVoiceId: "",
      selectedAvatarModel: "",
      botBarHidden: false,

      setSelectedBot: (botId) => set({ selectedBot: botId }),
      setSelectedUser: (userId) => set({ selectedUser: userId }),
      setSelectedVoiceId: (voiceId) => set({ selectedVoiceId: voiceId }),
      setSelectedAvatarModel: (path) => set({ selectedAvatarModel: path }),
      setBotBarHidden: (hidden) => set({ botBarHidden: hidden }),
    }),
    {
      name: DEVICE_STORE_KEYS.appSettings,
      // v1 (TASK-1337): selectedUser is no longer persisted here. Its one
      // validated source is src/lib/selectedUser.ts; this field is a mirror
      // that UserGate fills before the app mounts. Drop any v0 copy so a
      // stale, unvalidated id never hydrates.
      version: 1,
      migrate: (persisted) => {
        const rest = { ...((persisted ?? {}) as Record<string, unknown>) };
        delete rest.selectedUser;
        // Missing keys fall back to the initial state in persist's merge.
        return rest as Pick<AppStore, "selectedBot" | "selectedVoiceId" | "selectedAvatarModel">;
      },
      // Only persist the selection fields so transient state never leaks in.
      partialize: (state) => ({
        selectedBot: state.selectedBot,
        selectedVoiceId: state.selectedVoiceId,
        selectedAvatarModel: state.selectedAvatarModel,
      }),
    },
  ),
);
