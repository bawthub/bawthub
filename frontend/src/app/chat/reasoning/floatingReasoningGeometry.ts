"use client";

import type { WindowGeometry } from "./floatingReasoningDrag";

const STORAGE_KEY = "bawthub-floating-reasoning-geometry";

/** --ops-row-size in globals.css. */
const JOBS_ROW_HEIGHT = 36;

/** `placed` marks a spot the user chose. Older saves lack it. */
export type SavedGeometry = WindowGeometry & { placed?: boolean };

type StoredGeometry = Record<string, SavedGeometry>;

export function readFloatingReasoningGeometry(botId: string): SavedGeometry | null {
  if (typeof window === "undefined") return null;
  try {
    const stored = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}") as StoredGeometry;
    const geometry = stored[botId];
    if (!geometry) return null;
    if (![geometry.x, geometry.y, geometry.width, geometry.height].every(Number.isFinite)) return null;
    return geometry;
  } catch {
    return null;
  }
}

export function writeFloatingReasoningGeometry(botId: string, geometry: WindowGeometry): void {
  try {
    const stored = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}") as StoredGeometry;
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...stored, [botId]: { ...geometry, placed: true } }));
  } catch {
    // Geometry remains valid in memory when storage is unavailable.
  }
}

export function clearFloatingReasoningGeometry(botId: string): void {
  try {
    const stored = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}") as StoredGeometry;
    delete stored[botId];
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
  } catch {
    // Reset still applies to the current window when storage is unavailable.
  }
}

/** An older save that is only the default spot, give or take the jobs row: the
 * window used to save itself whenever the browser resized. Its x and width fit
 * the browser's size back then, so they say nothing. */
export function isDefaultSpot(stored: SavedGeometry, fallback: WindowGeometry): boolean {
  if (stored.placed) return false;
  const near = (a: number, b: number) => Math.abs(a - b) < 1;
  const dy = Math.abs(stored.y - fallback.y);
  return near(stored.height, fallback.height) && (near(dy, 0) || near(dy, JOBS_ROW_HEIGHT));
}
