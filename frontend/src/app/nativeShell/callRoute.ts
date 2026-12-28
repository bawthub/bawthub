import { create } from "zustand";
import { callRouteNote } from "../callAudioDiagnostics";
import { shellCall } from "@/lib/nativeShell";
import { readDevicePreference, writeDevicePreference } from "@/lib/devicePreference";
import { DEVICE_PREF_KEYS } from "@/lib/prefKeys";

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
  /** TASK-4539: the output just tapped, shown until the phone says where the call plays. */
  wanted: CallRoute | null;
  setCurrent: (route: CallRoute | null) => void;
  setAvailable: (routes: CallRoute[]) => void;
  reset: () => void;
}

export const useCallRoute = create<CallRouteState>((set) => ({
  current: null,
  available: [],
  wanted: null,
  setCurrent: (current) => set({ current, wanted: null }),
  setAvailable: (available) => set({ available }),
  reset: () => set({ current: null, available: [], wanted: null }),
}));

/**
 * Asks the app to move the call to `route` and logs the request with what
 * Telecom answered, so a route that won't change can be explained afterwards.
 */
/** The phone says where the call plays well within this. */
const MOVE_MS = 3_000;

export function selectCallRoute(route: CallRoute, why: "button" | "pref"): void {
  const { current, available } = useCallRoute.getState();
  const from = current?.type ?? null;
  const offered = available.map((r) => r.type);
  const notMoved = () => { if (useCallRoute.getState().wanted === route) useCallRoute.setState({ wanted: null }); };
  setTimeout(notMoved, MOVE_MS);
  void shellCall<{ ok?: boolean }>("selectRoute", { id: route.id })
    .then((r) => {
      if (r?.ok === false) notMoved();
      callRouteNote({ select: route.type, why, from, offered, ok: r?.ok ?? null });
    })
    .catch((e: unknown) => {
      notMoved();
      callRouteNote({ select: route.type, why, from, offered, error: String((e as Error)?.message ?? e) });
    });
}

const PRIVATE_ORDER: RouteType[] = ["bluetooth", "wired", "earpiece"];

/** The caller's last speaker-button choice on this device, applied to each new call. */
export type RoutePref = "speaker" | "earpiece";

export function loadRoutePref(): RoutePref | null {
  const v = readDevicePreference(DEVICE_PREF_KEYS.callRoute);
  return v === "speaker" || v === "earpiece" ? v : null;
}

export function saveRoutePref(pref: RoutePref): void {
  writeDevicePreference(DEVICE_PREF_KEYS.callRoute, pref);
}

/** The caller chose where the call plays: move it there and remember it for the next one. */
export function pickCallRoute(route: CallRoute): void {
  saveRoutePref(route.type === "speaker" ? "speaker" : "earpiece");
  useCallRoute.setState({ wanted: route });
  selectCallRoute(route, "button");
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
