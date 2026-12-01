"use client";

/**
 * Ref mirror of a render value — synced via effect (not during render) to
 * satisfy react-hooks/refs.  Replaces the seven hand-rolled
 * `useRef` + `useEffect` mirror pairs ChatUI accumulated (TASK-193 phase 7);
 * behavior is identical to the inline pattern it replaces:
 *
 *   const xRef = useRef(x);
 *   useEffect(() => { xRef.current = x; }, [x]);
 */
import { useEffect, useRef, type RefObject } from "react";

export function useMirrorRef<T>(value: T): RefObject<T> {
  const ref = useRef(value);
  useEffect(() => { ref.current = value; }, [value]);
  return ref;
}
