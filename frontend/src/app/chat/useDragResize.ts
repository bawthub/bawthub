"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { trackResizePointer } from "./resizePointer";

const CLAMP_MIN = 30; // % — never let either pane collapse past this
const CLAMP_MAX = 70;

/**
 * Drag-to-resize for the split-chat divider. Returns the left pane's width as a
 * percentage plus the handle's pointer bindings. One pointer path covers mouse
 * and touch (touch fires pointer events too); the moving value is coalesced to
 * one `requestAnimationFrame` per frame so a fast drag doesn't thrash React.
 *
 * The ratio is clamped to [30, 70]% and persisted to `localStorage[storageKey]`
 * on pointer-up (not per move — one write per gesture).
 */
export function useDragResize(storageKey: string, defaultPct = 55) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [leftPct, setLeftPct] = useState<number>(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      const n = raw ? parseFloat(raw) : NaN;
      if (!Number.isNaN(n)) return Math.min(CLAMP_MAX, Math.max(CLAMP_MIN, n));
    } catch {
      /* ignore */
    }
    return defaultPct;
  });
  const [isDragging, setIsDragging] = useState(false);
  const stopPointerRef = useRef<(() => void) | null>(null);

  const onPointerDown = useCallback(
    (e: React.PointerEvent) => {
      // Only the primary button / a touch contact starts a drag.
      if (e.button !== 0 && e.pointerType === "mouse") return;
      e.preventDefault();
      const el = containerRef.current;
      if (!el) return;
      setIsDragging(true);

      stopPointerRef.current = trackResizePointer(e, {
        project: (ev) => {
          const rect = el.getBoundingClientRect();
          if (rect.width <= 0) return null;
          return Math.min(CLAMP_MAX, Math.max(CLAMP_MIN, ((ev.clientX - rect.left) / rect.width) * 100));
        },
        apply: setLeftPct,
        finish: () => {
          setIsDragging(false);
          // Preserve the workspace ratio's existing persistence contract.
          setLeftPct((cur) => {
            try {
              localStorage.setItem(storageKey, String(Math.round(cur * 100) / 100));
            } catch {
              /* ignore */
            }
            return cur;
          });
        },
      });
    },
    [storageKey],
  );

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      let next: number | null = null;
      if (event.key === "ArrowLeft") next = leftPct - 2;
      if (event.key === "ArrowRight") next = leftPct + 2;
      if (event.key === "Home") next = CLAMP_MIN;
      if (event.key === "End") next = CLAMP_MAX;
      if (next == null) return;

      event.preventDefault();
      const clamped = Math.min(CLAMP_MAX, Math.max(CLAMP_MIN, next));
      setLeftPct(clamped);
      try {
        localStorage.setItem(storageKey, String(clamped));
      } catch {
        /* ignore */
      }
    },
    [leftPct, storageKey],
  );

  useEffect(
    () => () => {
      stopPointerRef.current?.();
    },
    [],
  );

  return {
    containerRef,
    leftPct,
    isDragging,
    handleProps: { onPointerDown, onKeyDown, tabIndex: 0 },
  };
}
