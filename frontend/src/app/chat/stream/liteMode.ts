/**
 * TASK-3497: lite mode, a per-device switch. When on, the app stream carries
 * full transcript frames only for the chats on screen (see focusRegistry);
 * other bots send just their lifecycle, approvals, relays and questions.
 * `?lite=1` turns it on for one page; the desktop avatar window
 * (`/avatar?desktop=1`) is always lite (TASK-3500), so installed apps get it
 * without a rebuild.
 */
import { useSyncExternalStore } from "react";

export const LITE_MODE_KEY = "bawthub-lite-mode";
const listeners = new Set<() => void>();

function storage(): Storage | null {
  try { return typeof window !== "undefined" ? window.localStorage : null; } catch { return null; }
}

export function isLiteMode(): boolean {
  if (typeof window === "undefined") return false;
  const search = window.location?.search ?? "";
  if (/[?&]lite=1(&|$)/.test(search)) return true;
  if (window.location?.pathname === "/avatar" && /[?&]desktop=1(&|$)/.test(search)) return true;
  return storage()?.getItem(LITE_MODE_KEY) === "1";
}

export function setLiteMode(on: boolean): void {
  const s = storage();
  if (on) s?.setItem(LITE_MODE_KEY, "1");
  else s?.removeItem(LITE_MODE_KEY);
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
