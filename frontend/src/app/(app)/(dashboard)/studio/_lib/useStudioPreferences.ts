import { create } from "zustand";
import { persist } from "zustand/middleware";
import { DEVICE_STORE_KEYS } from "@/lib/prefKeys";

export type StudioMode = "image" | "video";

export interface StudioOptions {
  aspectRatio?: string;
  resolution?: string;
  duration?: number;
  negativePrompt?: string;
}

export interface StudioPreferences {
  provider?: string;
  byProvider?: Record<string, StudioOptions>;
  draft?: string;
  original?: string | null;
}

interface StudioPreferenceStore {
  byScope: Record<string, StudioPreferences>;
  lastModeByUser: Record<string, StudioMode>;
  setLastMode: (user: string, mode: StudioMode) => void;
  selectProvider: (scope: string, provider: string) => void;
  setOptions: (scope: string, provider: string, patch: StudioOptions) => void;
  setDraft: (scope: string, draft: string) => void;
  setOriginal: (scope: string, original: string | null) => void;
}

/** Keep the URL in charge of the mode; never share one user's drafts or settings with another. */
export function studioScope(user: string, mode: StudioMode): string {
  return `${encodeURIComponent(user || "__default__")}:${mode}`;
}

export const useStudioPreferences = create<StudioPreferenceStore>()(
  persist(
    (set) => ({
      byScope: {},
      lastModeByUser: {},
      setLastMode: (user, mode) => set((state) => ({
        lastModeByUser: { ...state.lastModeByUser, [user || "__default__"]: mode },
      })),
      selectProvider: (scope, provider) => set((state) => ({
        byScope: { ...state.byScope, [scope]: { ...state.byScope[scope], provider } },
      })),
      setOptions: (scope, provider, patch) => set((state) => {
        const current = state.byScope[scope] ?? {};
        return { byScope: {
          ...state.byScope,
          [scope]: { ...current, byProvider: {
            ...current.byProvider,
            [provider]: { ...current.byProvider?.[provider], ...patch },
          } },
        } };
      }),
      setDraft: (scope, draft) => set((state) => ({
        byScope: { ...state.byScope, [scope]: { ...state.byScope[scope], draft } },
      })),
      setOriginal: (scope, original) => set((state) => ({
        byScope: { ...state.byScope, [scope]: { ...state.byScope[scope], original } },
      })),
    }),
    {
      name: DEVICE_STORE_KEYS.studio,
      partialize: (state) => ({ byScope: state.byScope, lastModeByUser: state.lastModeByUser }),
      version: 1,
    },
  ),
);

export function supportedChoice(saved: string | undefined, available: string[] | undefined, fallback: string): string {
  return saved && available?.includes(saved) ? saved : fallback;
}

export function supportedDuration(saved: number | undefined, available: number[] | undefined, fallback: number): number {
  return saved !== undefined && available?.includes(saved) ? saved : fallback;
}
