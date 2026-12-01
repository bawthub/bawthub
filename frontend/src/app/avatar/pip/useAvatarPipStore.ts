"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";

/**
 * Floating Live2D avatar PIP (picture-in-picture) window state (TASK-459).
 *
 * Persisted to localStorage (like useAppStore) so visibility / size / position
 * are available synchronously on every page load and survive navigation. The
 * window itself is mounted once at app-shell level (AvatarPip in
 * AppLayoutClient) so it overlays every route.
 */
export type PipSize = "small" | "medium" | "large";

/** Portrait pixel dimensions per preset. */
export const PIP_SIZES: Record<PipSize, { w: number; h: number }> = {
  small: { w: 180, h: 260 },
  medium: { w: 260, h: 360 },
  large: { w: 340, h: 460 },
};

/** Margin (px) from the viewport edge when corner-snapped. */
export const PIP_MARGIN = 16;

/** Per-model character framing, layered on top of the base fit. */
export interface PipTransform {
  /** Multiplier on the base zoom (1 = default framing). */
  zoom: number;
  /** Character pan in CSS px (screen-space), applied after fit. */
  panX: number;
  panY: number;
}

export const DEFAULT_TRANSFORM: PipTransform = { zoom: 1, panX: 0, panY: 0 };

interface AvatarPipStore {
  /**
   * Whether the PIP window is shown, PER BOT (keyed by bot slug). Visibility is
   * per-bot so switching bots shows/hides the avatar according to that bot's own
   * saved flag — an agent bot can stay avatar-off while a chatbot stays on,
   * without re-toggling on every switch. The MODEL is already per-bot
   * (useAvatarModel(selectedBot)); this makes the on/off state match.
   */
  visibleByBot: Record<string, boolean>;
  /** Current size preset (used when customSize is null). */
  size: PipSize;
  /** Free-form window size (px) once the user drags the resize handle. */
  customSize: { w: number; h: number } | null;
  /** Top-left position in px. Freely placed; clamped to the viewport. */
  pos: { x: number; y: number };
  /** True once the user has manually moved the window (skip auto-place). */
  moved: boolean;
  /** Per-model-path character framing (zoom/pan), so each model tunes alone. */
  transforms: Record<string, PipTransform>;

  /** Flip the current bot's avatar visibility. */
  toggleForBot: (bot: string) => void;
  /** Set the current bot's avatar visibility. */
  setVisibleForBot: (bot: string, v: boolean) => void;
  setSize: (s: PipSize) => void;
  cycleSize: () => void;
  setCustomSize: (s: { w: number; h: number } | null) => void;
  setPos: (pos: { x: number; y: number }, moved?: boolean) => void;
  setTransform: (path: string, t: PipTransform) => void;
}

const SIZE_ORDER: PipSize[] = ["small", "medium", "large"];

export const useAvatarPipStore = create<AvatarPipStore>()(
  persist(
    (set) => ({
      visibleByBot: {},
      size: "medium",
      customSize: null,
      pos: { x: -1, y: -1 }, // -1 sentinel = not yet placed; AvatarPip corner-places on first show
      moved: false,
      transforms: {},

      toggleForBot: (bot) =>
        set((s) => ({
          visibleByBot: { ...s.visibleByBot, [bot]: !s.visibleByBot[bot] },
        })),
      setVisibleForBot: (bot, v) =>
        set((s) => ({ visibleByBot: { ...s.visibleByBot, [bot]: v } })),
      // Picking a preset clears any free-form size.
      setSize: (s) => set({ size: s, customSize: null }),
      cycleSize: () =>
        set((state) => {
          const idx = SIZE_ORDER.indexOf(state.size);
          return { size: SIZE_ORDER[(idx + 1) % SIZE_ORDER.length], customSize: null };
        }),
      setCustomSize: (customSize) => set({ customSize }),
      setPos: (pos, moved = true) => set({ pos, moved }),
      setTransform: (path, t) =>
        set((state) => ({ transforms: { ...state.transforms, [path]: t } })),
    }),
    {
      name: "bawthub-avatar-pip",
      partialize: (s) => ({
        visibleByBot: s.visibleByBot,
        size: s.size,
        customSize: s.customSize,
        pos: s.pos,
        moved: s.moved,
        transforms: s.transforms,
      }),
    },
  ),
);

/**
 * Effective avatar-PIP visibility for a given bot. Returns false when no bot is
 * selected or the bot has no saved flag (default hidden). Consumers pass the
 * currently-selected bot slug so the one app-shell PIP shows/hides per bot.
 */
export function useAvatarVisibleForBot(
  botSlug: string | null | undefined,
): boolean {
  return useAvatarPipStore((s) =>
    botSlug ? (s.visibleByBot[botSlug] ?? false) : false,
  );
}
