"use client";

import type { WindowGeometry } from "./floatingReasoningDrag";

const STORAGE_KEY = "bawthub-floating-reasoning-geometry";

type StoredGeometry = Record<string, WindowGeometry>;

export function readFloatingReasoningGeometry(botId: string): WindowGeometry | null {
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
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...stored, [botId]: geometry }));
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
