import { create } from "zustand";

/**
 * TASK-2951: where the app shell's phone call plays (speaker, earpiece,
 * Bluetooth, wired headset), from the shell's `route`/`routes` events.
 * Empty outside the app or between calls.
 */
export type RouteType = "earpiece" | "speaker" | "bluetooth" | "wired" | "streaming" | "unknown";

export interface CallRoute {
  id: string;
  name: string;
  type: RouteType;
}

interface CallRouteState {
  current: CallRoute | null;
  available: CallRoute[];
  setCurrent: (route: CallRoute | null) => void;
  setAvailable: (routes: CallRoute[]) => void;
  reset: () => void;
}

export const useCallRoute = create<CallRouteState>((set) => ({
  current: null,
  available: [],
  setCurrent: (current) => set({ current }),
  setAvailable: (available) => set({ available }),
  reset: () => set({ current: null, available: [] }),
}));

const PRIVATE_ORDER: RouteType[] = ["bluetooth", "wired", "earpiece"];

/**
 * The route the speaker button switches to, or null when there's no choice.
 * On the speaker it goes back to the most private device (Bluetooth, then a
 * wired headset, then the earpiece); anywhere else it goes to the speaker.
 */
export function speakerToggleTarget(current: CallRoute | null, available: CallRoute[]): CallRoute | null {
  const speaker = available.find((r) => r.type === "speaker");
  if (!speaker) return null;
  if (current?.type !== "speaker") return speaker;
  for (const type of PRIVATE_ORDER) {
    const hit = available.find((r) => r.type === type);
    if (hit) return hit;
  }
  return null;
}
