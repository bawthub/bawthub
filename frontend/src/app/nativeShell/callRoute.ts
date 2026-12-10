import { create } from "zustand";
import { callRouteNote } from "../callAudioDiagnostics";
import { shellCall } from "./nativeShell";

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

/**
 * Asks the app to move the call to `route` and logs the request with what
 * Telecom answered, so a route that won't change can be explained afterwards.
 */
export function selectCallRoute(route: CallRoute, why: "button" | "pref"): void {
  const { current, available } = useCallRoute.getState();
  const from = current?.type ?? null;
  const offered = available.map((r) => r.type);
  void shellCall<{ ok?: boolean }>("selectRoute", { id: route.id })
    .then((r) => callRouteNote({ select: route.type, why, from, offered, ok: r?.ok ?? null }))
    .catch((e: unknown) => callRouteNote({ select: route.type, why, from, offered, error: String((e as Error)?.message ?? e) }));
}

const PRIVATE_ORDER: RouteType[] = ["bluetooth", "wired", "earpiece"];

/** The caller's last speaker-button choice on this device, applied to each new call. */
export const ROUTE_PREF_KEY = "bawthub.shell.callRoute";
export type RoutePref = "speaker" | "earpiece";

export function loadRoutePref(): RoutePref | null {
  try {
    const v = globalThis.localStorage?.getItem(ROUTE_PREF_KEY);
    return v === "speaker" || v === "earpiece" ? v : null;
  } catch {
    return null;
  }
}

export function saveRoutePref(pref: RoutePref): void {
  try {
    globalThis.localStorage?.setItem(ROUTE_PREF_KEY, pref);
  } catch {
    // Private mode: the choice lasts for this call only.
  }
}

/**
 * The route to select at the start of a call to honor the saved choice, or
 * null to leave it. A connected headset or car always wins, and the selection
 * is made even when already there, so the phone treats it as the caller's pick.
 */
export function preferredRoute(pref: RoutePref | null, current: CallRoute | null, available: CallRoute[]): CallRoute | null {
  if (!pref || !current || available.length === 0) return null;
  if (available.some((r) => r.type === "bluetooth" || r.type === "wired")) return null;
  return available.find((r) => r.type === pref) ?? null;
}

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
