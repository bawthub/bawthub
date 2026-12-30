import { readDevicePreference, writeDevicePreference } from "@/lib/devicePreference";
import { DEVICE_PREF_KEYS } from "@/lib/prefKeys";

const randomId = () =>
  Array.from(globalThis.crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");

/** This open page's name, sent on its call and call-window sockets so the voice
 *  server can tell that a page which lost one still has the other (TASK-3794). */
export const PAGE_ID = randomId();

let browserId: string | null = null;

/**
 * This browser's lasting name, for a voice socket's address: its pages run on
 * one computer. Another browser or the avatar window has its own, and the
 * server joins the two once they share a mouse (mouseTrail.ts, TASK-4667).
 */
export function browserQuery(): string {
  browserId ??= readDevicePreference(DEVICE_PREF_KEYS.browserId);
  if (!browserId) {
    browserId = randomId();
    writeDevicePreference(DEVICE_PREF_KEYS.browserId, browserId);
  }
  return `&browser=${browserId}`;
}
