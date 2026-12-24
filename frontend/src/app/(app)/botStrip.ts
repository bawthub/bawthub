import { useEffect, useSyncExternalStore } from "react";
import { create } from "zustand";

/**
 * TASK-3882: the minimized bot bar is one low strip under the top bar's right
 * end, out of flow. What it shares that row with decides how wide it may be.
 *
 * - "menu": a row with buttons at its right end (second menu, call row, avatar
 *   toolbar). The strip keeps a fixed share, so bots starting and stopping
 *   never move a button.
 * - "jobs": the running jobs row. Its text reflows, so the strip takes up to
 *   half the width as it needs it.
 */
export type BotStripNeighbour = "menu" | "jobs";

const PHONE_MAX_PX = 640;
/** One face (w-5) and the gap after it (gap-1). */
const SLOT_PX = 24;
/** Side padding, the arrow and its gap, and the strip's left border. */
const CHROME_PX = 45;
const MENU_SLOTS = { phone: 3, wide: 8 };
const MAX_SLOTS = 20;

export function botStripWidth(slots: number): number {
  return slots * SLOT_PX + CHROME_PX;
}

/** Width the strip may take, never more than half a row it shares. */
export function botStripRoom(viewport: number, beside: BotStripNeighbour | null): number {
  const phone = viewport < PHONE_MAX_PX;
  if (beside === "menu") return botStripWidth(phone ? MENU_SLOTS.phone : MENU_SLOTS.wide);
  if (beside === "jobs" || !phone) return viewport / 2;
  return viewport - 50;
}

/** How many running bots show as faces, and how many go into "+N", which takes a slot of its own. */
export function botStripFaces(running: number, room: number): { faces: number; more: number } {
  const slots = Math.min(MAX_SLOTS, Math.max(2, Math.floor((room - CHROME_PX) / SLOT_PX)));
  const faces = running <= slots ? running : slots - 1;
  return { faces, more: running - faces };
}

interface BotStripState {
  minimized: boolean;
  neighbours: Record<BotStripNeighbour, number>;
}

export const useBotStrip = create<BotStripState>(() => ({
  minimized: false,
  neighbours: { menu: 0, jobs: 0 },
}));

export function botStripNeighbour({ neighbours }: BotStripState): BotStripNeighbour | null {
  return neighbours.menu > 0 ? "menu" : neighbours.jobs > 0 ? "jobs" : null;
}

/** A row under the top bar calls this while it shows, so the strip leaves it room. */
export function useBesideBotStrip(kind: BotStripNeighbour, shown = true) {
  useEffect(() => {
    if (!shown) return;
    const add = (by: number) => useBotStrip.setState(({ neighbours }) => ({
      neighbours: { ...neighbours, [kind]: neighbours[kind] + by },
    }));
    add(1);
    return () => add(-1);
  }, [kind, shown]);
}

const watchWidth = (onChange: () => void) => {
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
};

/** The strip's current room, following the window and what it sits beside. */
export function useBotStripRoom(): number {
  const viewport = useSyncExternalStore(watchWidth, () => window.innerWidth, () => 0);
  return botStripRoom(viewport, useBotStrip(botStripNeighbour));
}
