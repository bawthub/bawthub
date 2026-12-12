"use client";

import { useSyncExternalStore } from "react";

export type ReasoningSizeLevel = 0 | 1 | 2;

export const REASONING_SIZE_KEY = "bawthub-reasoning-size";
export const REASONING_SIZE_LABELS: Record<ReasoningSizeLevel, string> = {
  0: "sm",
  1: "md",
  2: "full",
};
export const REASONING_SIZE_MAX_HEIGHT: Record<ReasoningSizeLevel, number | string> = {
  // TASK-3102 r3: an opened Thought is a real reading area, not a peephole.
  0: 160,
  1: "45vh",
  2: "80vh",
};

const DEFAULT_REASONING_SIZE: ReasoningSizeLevel = 1;
const listeners = new Set<() => void>();
let cachedSize: ReasoningSizeLevel | null = null;

export function normalizeReasoningSize(value: unknown): ReasoningSizeLevel {
  return value === 0 || value === 1 || value === 2 ? value : DEFAULT_REASONING_SIZE;
}

function readStoredSize(): ReasoningSizeLevel {
  if (typeof window === "undefined") return DEFAULT_REASONING_SIZE;
  try {
    const raw = window.localStorage.getItem(REASONING_SIZE_KEY);
    return raw == null ? DEFAULT_REASONING_SIZE : normalizeReasoningSize(JSON.parse(raw));
  } catch {
    return DEFAULT_REASONING_SIZE;
  }
}

function getSnapshot(): ReasoningSizeLevel {
  if (cachedSize == null) cachedSize = readStoredSize();
  return cachedSize;
}

function emit(): void {
  for (const listener of listeners) listener();
}

function onStorage(event: StorageEvent): void {
  if (event.key !== REASONING_SIZE_KEY) return;
  cachedSize = readStoredSize();
  emit();
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0 && typeof window !== "undefined") {
    window.addEventListener("storage", onStorage);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && typeof window !== "undefined") {
      window.removeEventListener("storage", onStorage);
    }
  };
}

export function setReasoningSize(level: ReasoningSizeLevel): void {
  cachedSize = normalizeReasoningSize(level);
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(REASONING_SIZE_KEY, JSON.stringify(cachedSize));
    } catch {
      // Keep the in-memory preference when storage is unavailable.
    }
  }
  emit();
}

export function nextReasoningSize(level: ReasoningSizeLevel): ReasoningSizeLevel {
  return ((level + 1) % 3) as ReasoningSizeLevel;
}

export function useReasoningSize(): ReasoningSizeLevel {
  return useSyncExternalStore(subscribe, getSnapshot, () => DEFAULT_REASONING_SIZE);
}
