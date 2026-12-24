"use client";

import { useCallback, useRef, useSyncExternalStore } from "react";

/**
 * One-step undo for settings that save as you edit (TASK-3926). The value a
 * control held before its last change is kept in this browser only; `null`
 * means the control was on its default (nothing saved).
 */
export type UndoValue = string | number | null;

export const UNDO_STORAGE_KEY = "bawthub-appearance-undo-v1";

type UndoMap = Record<string, UndoValue>;
let cache: UndoMap | null = null;
const listeners = new Set<() => void>();

function readMap(): UndoMap {
  if (cache) return cache;
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(UNDO_STORAGE_KEY) ?? "{}");
    cache = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as UndoMap : {};
  } catch {
    cache = {};
  }
  return cache;
}

function writeMap(next: UndoMap): void {
  cache = next;
  try { localStorage.setItem(UNDO_STORAGE_KEY, JSON.stringify(next)); } catch { /* undo still works until reload */ }
  for (const listener of listeners) listener();
}

/** Remember what these controls held just before a change. */
export function rememberForUndo(values: UndoMap): void {
  writeMap({ ...readMap(), ...values });
}

function forget(key: string): void {
  const next = { ...readMap() };
  delete next[key];
  writeMap(next);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/**
 * `change` groups edits into steps: only the first edit of a step records the
 * old value. A drag, a run of arrow keys, or one stay in a text field is a step.
 * Spread `dragProps` on whatever wraps a picker or slider, and call `endStep`
 * when a text field is left.
 */
export function useUndoStep<V extends UndoValue>(key: string, saved: V | null, apply: (value: V | null) => void) {
  const previous = useSyncExternalStore(subscribe, () => readMap()[key], () => undefined);
  const openStep = useRef<string | null>(null);
  const pointerDown = useRef(false);

  // Steps are per source: a text field's blur can arrive after a drag has already begun.
  const endStep = useCallback((source: string) => {
    if (openStep.current === source) openStep.current = null;
  }, []);

  const change = (value: V | null, source: string) => {
    if (openStep.current !== source) {
      openStep.current = source;
      rememberForUndo({ [key]: saved });
    }
    apply(value);
  };

  return {
    change,
    /** A change that is a step by itself, such as Default. */
    changeOnce: (value: V | null) => { change(value, "once"); endStep("once"); },
    endStep,
    canUndo: previous !== undefined && previous !== saved,
    undo: () => {
      if (previous === undefined) return;
      openStep.current = null;
      forget(key);
      apply(previous as V | null);
    },
    dragProps: {
      onPointerDownCapture: () => { pointerDown.current = true; endStep("drag"); },
      onPointerUp: () => { pointerDown.current = false; },
      onPointerCancel: () => { pointerDown.current = false; },
      // Pressing one part of a picker blurs the other; only leaving it ends the step.
      onBlur: () => { if (!pointerDown.current) endStep("drag"); },
    },
  };
}
