/**
 * TASK-3497: lite mode, a per-device switch. When on, the app stream carries
 * full transcript frames only for the chats on screen (see focusRegistry);
 * other bots send just their lifecycle, approvals, relays and questions.
 * `?lite=1` turns it on for one page; the desktop avatar window
 * (`/avatar?desktop=1`) is always lite (TASK-3500), so installed apps get it
 * without a rebuild.
 */
import { useSyncExternalStore } from "react";
import { readDevicePreference, writeDevicePreference } from "@/lib/devicePreference";
import { DEVICE_PREF_KEYS } from "@/lib/prefKeys";

const listeners = new Set<() => void>();

export function isLiteMode(): boolean {
  if (typeof window === "undefined") return false;
  const search = window.location?.search ?? "";
  if (/[?&]lite=1(&|$)/.test(search)) return true;
  if (window.location?.pathname === "/avatar" && /[?&]desktop=1(&|$)/.test(search)) return true;
  return readDevicePreference(DEVICE_PREF_KEYS.liteMode) === "1";
}

export function setLiteMode(on: boolean): void {
  writeDevicePreference(DEVICE_PREF_KEYS.liteMode, on ? "1" : null);
  for (const fn of listeners) fn();
}

export function subscribeLiteMode(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function useLiteMode(): [boolean, (on: boolean) => void] {
  const on = useSyncExternalStore(subscribeLiteMode, isLiteMode, () => false);
  return [on, setLiteMode];
}
