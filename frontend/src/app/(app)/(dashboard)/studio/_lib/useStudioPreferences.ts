import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { MediaModel } from "@/app/models/mediaModels";
import { DEVICE_STORE_KEYS } from "@/lib/prefKeys";

export type StudioMode = "image" | "video";

export interface StudioOptions {
  aspectRatio?: string;
  resolution?: string;
  duration?: number;
  negativePrompt?: string;
}

export interface StudioPreferences {
  /** Studio's own model for this mode; unset follows the default. */
  modelId?: number;
  /** What it was called, to name it once it is removed (TASK-4300). */
  modelName?: string;
  byProvider?: Record<string, StudioOptions>;
  draft?: string;
  original?: string | null;
}

interface StudioPreferenceStore {
  byScope: Record<string, StudioPreferences>;
  lastModeByUser: Record<string, StudioMode>;
  setLastMode: (user: string, mode: StudioMode) => void;
  selectModel: (scope: string, model: Pick<MediaModel, "id" | "display_name"> | null) => void;
  setOptions: (scope: string, provider: string, patch: StudioOptions) => void;
  setDraft: (scope: string, draft: string) => void;
  setOriginal: (scope: string, original: string | null) => void;
}

/** Keep the URL in charge of the mode; never share one user's drafts or settings with another. */
export function studioScope(user: string, mode: StudioMode): string {
  return `${encodeURIComponent(user || "__default__")}:${mode}`;
}

/** v1 remembered a provider, from when each had one model (TASK-4127). */
export function dropSavedProvider(stored: unknown): StudioPreferenceStore {
  const state = stored as StudioPreferenceStore;
  for (const scope of Object.values(state.byScope ?? {})) delete (scope as { provider?: string }).provider;
  return state;
}

export const useStudioPreferences = create<StudioPreferenceStore>()(
  persist(
    (set) => ({
      byScope: {},
      lastModeByUser: {},
      setLastMode: (user, mode) => set((state) => ({
        lastModeByUser: { ...state.lastModeByUser, [user || "__default__"]: mode },
      })),
      selectModel: (scope, model) => set((state) => ({
        byScope: { ...state.byScope, [scope]: { ...state.byScope[scope], modelId: model?.id, modelName: model?.display_name } },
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
      version: 2,
      migrate: dropSavedProvider,
    },
  ),
);

/**
 * The saved size, shape or length if the provider takes it, else the provider's own default.
 * While nothing is known about the provider, the saved one stands and the server checks it.
 */
export function supportedChoice<T extends string | number>(saved: T | undefined, available: T[] | undefined, fallback: T | undefined): T | undefined {
  return saved !== undefined && (!available || available.includes(saved)) ? saved : fallback;
}
