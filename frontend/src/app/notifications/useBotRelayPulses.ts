"use client";

import { create } from "zustand";

/** Bot-bar echo of a bot→bot message (TASK-1108). The delivery lifecycle
 * (handleInterBotDelivery) is the only writer; the rail avatar is the only
 * reader. One latest pulse per bot — a newer event simply replays the effect.
 *   send     the bot just sent a message: ripples out
 *   receive  a message just reached the bot: ring closes in, in the sender's colour
 * The sender's typing bubble is not a one-shot: it follows `talking` (TASK-2512).
 */
export type BotRelayPulseKind = "send" | "receive";

export interface BotRelayPulse {
  kind: BotRelayPulseKind;
  /** The other party — the receive ring is drawn in the sender's colour. */
  peer: string;
  /** Monotonic; keys the effect element so a repeat replays the animation. */
  id: number;
}

/** Longest pulse animation (globals.css .bot-pulse); after it, nothing renders. */
export const BOT_RELAY_PULSE_MS = 3400;

/** TASK-2512: backstop for a talking bubble whose settling event never arrives
 *  and that no resync check could settle. Real exchanges end on their lifecycle. */
export const BOT_TALKING_CAP_MS = 15 * 60_000;

interface BotRelayPulseState {
  pulses: Record<string, BotRelayPulse>;
  /** TASK-2512: open deliveries (delivery ID → sender slug). A sender shows the
   *  typing bubble while it has any, i.e. until each one settles. */
  talking: Record<string, string>;
  pulse: (slug: string, kind: BotRelayPulseKind, peer: string) => void;
  /** Open a delivery's bubble; it closes on hush or after holdMs at the latest. */
  talk: (deliveryId: string, sender: string, holdMs?: number) => void;
  hush: (deliveryId: string) => void;
  reset: () => void;
}

let nextId = 0;
const talkCaps = new Map<string, ReturnType<typeof setTimeout>>();
/** Bumped by every talk/hush for a delivery, so a resync lookup that started
 *  earlier can tell a newer lifecycle event already decided it. */
const talkGenerations = new Map<string, number>();
let generationSeq = 0; // global, so a reopened delivery never reuses an old value
const bump = (deliveryId: string) => talkGenerations.set(deliveryId, ++generationSeq);

export function talkGeneration(deliveryId: string): number {
  return talkGenerations.get(deliveryId) ?? 0;
}

/** Selector: is this bot waiting on any message it sent? */
export const selectTalking = (slug: string) => (state: BotRelayPulseState): boolean =>
  Object.values(state.talking).includes(slug);

/** The store owns expiry: a pulse is dropped once it has played, so a rail that
 *  remounts later (route change, re-expand) never replays an old one. */
export const useBotRelayPulses = create<BotRelayPulseState>()((set, get) => ({
  pulses: {},
  talking: {},
  talk: (deliveryId, sender, holdMs = BOT_TALKING_CAP_MS) => {
    bump(deliveryId);
    if (get().talking[deliveryId] === sender) return;
    set((state) => ({ talking: { ...state.talking, [deliveryId]: sender } }));
    clearTimeout(talkCaps.get(deliveryId));
    const cap = setTimeout(() => get().hush(deliveryId), holdMs);
    // A backstop must never keep a non-browser runtime (tests, SSR) alive.
    (cap as { unref?: () => void }).unref?.();
    talkCaps.set(deliveryId, cap);
  },
  hush: (deliveryId) => {
    clearTimeout(talkCaps.get(deliveryId));
    talkCaps.delete(deliveryId);
    if (!(deliveryId in get().talking)) return;
    // Generations only matter while a delivery is open; drop them with it.
    talkGenerations.delete(deliveryId);
    set((state) => {
      const talking = { ...state.talking };
      delete talking[deliveryId];
      return { talking };
    });
  },
  pulse: (slug, kind, peer) => {
    const id = ++nextId;
    set((state) => ({ pulses: { ...state.pulses, [slug]: { kind, peer, id } } }));
    setTimeout(() => set((state) => {
      if (state.pulses[slug]?.id !== id) return state; // a newer pulse owns the slot
      const pulses = { ...state.pulses };
      delete pulses[slug];
      return { pulses };
    }), BOT_RELAY_PULSE_MS);
  },
  reset: () => {
    for (const cap of talkCaps.values()) clearTimeout(cap);
    talkCaps.clear();
    talkGenerations.clear();
    set({ pulses: {}, talking: {} });
  },
}));
