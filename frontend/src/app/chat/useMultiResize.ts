"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { trackResizePointer } from "./resizePointer";
import {
  LEGACY_RATIO_KEY,
  MIN_PANE_PX,
  moveDivider,
  normalizeSizes,
  sizesFromLegacyRatio,
  sizesKey,
  type SplitOrientation,
} from "./splitPanes";
import { readDevicePreference, writeDevicePreference } from "@/lib/devicePreference";

function loadSizes(orientation: SplitOrientation, n: number): number[] {
  try {
    const raw = readDevicePreference(sizesKey(orientation, n));
    if (raw) return normalizeSizes(JSON.parse(raw), n);
    // Carry the old 2-pane ratio over so an existing split keeps its shape.
    if (orientation === "columns" && n === 2) {
      const legacy = sizesFromLegacyRatio(readDevicePreference(LEGACY_RATIO_KEY));
      if (legacy) return legacy;
    }
  } catch {
    /* ignore */
  }
  return normalizeSizes(null, n);
}

function saveSizes(orientation: SplitOrientation, sizes: number[]) {
  writeDevicePreference(sizesKey(orientation, sizes.length), JSON.stringify(sizes.map((x) => Math.round(x * 100) / 100)));
}

/**
 * Drag-to-resize for an N-pane split (TASK-969). Each divider moves only its
 * two neighbours; panes never shrink below MIN_PANE_PX. Sizes are stored per
 * orientation and pane count, so adding/removing a pane starts from that
 * layout's last sizes (equal by default). One rAF-coalesced pointer path covers
 * mouse and touch; the settled sizes persist on pointer-up.
 */
export function useMultiResize(n: number, orientation: SplitOrientation) {
  const containerRef = useRef<HTMLDivElement>(null);
  const layoutKey = `${orientation}:${n}`;
  const [state, setState] = useState(() => ({ key: layoutKey, sizes: loadSizes(orientation, n) }));
  const sizes = state.key === layoutKey ? state.sizes : loadSizes(orientation, n);
  if (state.key !== layoutKey) setState({ key: layoutKey, sizes });
  const [dragging, setDragging] = useState<number | null>(null);
  const stopPointerRef = useRef<(() => void) | null>(null);
  const sizesRef = useRef(sizes);
  useEffect(() => {
    sizesRef.current = sizes;
  }, [sizes]);

  const minPct = useCallback(() => {
    const el = containerRef.current;
    const extent = el ? (orientation === "columns" ? el.clientWidth : el.clientHeight) : 0;
    return extent > 0 ? (MIN_PANE_PX[orientation] / extent) * 100 : 100 / (n * 2);
  }, [orientation, n]);

  const apply = useCallback((next: number[]) => {
    // Pointer-up may arrive before React runs the effect mirroring this frame.
    // Persist the same sizes that were just rendered, not the previous frame.
    sizesRef.current = next;
    setState({ key: layoutKey, sizes: next });
  }, [layoutKey]);

  const onPointerDown = useCallback(
    (i: number) => (e: React.PointerEvent) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      e.preventDefault();
      const el = containerRef.current;
      if (!el) return;
      setDragging(i);
      stopPointerRef.current = trackResizePointer(e, {
        project: (ev) => {
          const rect = el.getBoundingClientRect();
          const extent = orientation === "columns" ? rect.width : rect.height;
          if (extent <= 0) return null;
          const offset = orientation === "columns" ? ev.clientX - rect.left : ev.clientY - rect.top;
          return moveDivider(sizesRef.current, i, (offset / extent) * 100, minPct());
        },
        apply,
        finish: (pending) => {
          setDragging(null);
          saveSizes(orientation, pending ?? sizesRef.current);
        },
      });
    },
    [apply, minPct, orientation],
  );

  const onKeyDown = useCallback(
    (i: number) => (event: React.KeyboardEvent) => {
      const back = orientation === "columns" ? "ArrowLeft" : "ArrowUp";
      const fwd = orientation === "columns" ? "ArrowRight" : "ArrowDown";
      if (event.key !== back && event.key !== fwd) return;
      event.preventDefault();
      const cur = sizesRef.current;
      const edge = cur.slice(0, i + 1).reduce((a, b) => a + b, 0);
      const next = moveDivider(cur, i, edge + (event.key === fwd ? 2 : -2), minPct());
      apply(next);
      saveSizes(orientation, next);
    },
    [apply, minPct, orientation],
  );

  useEffect(() => () => {
    stopPointerRef.current?.();
  }, []);

  const dividerProps = useCallback((i: number) => ({
    onPointerDown: onPointerDown(i),
    onKeyDown: onKeyDown(i),
    tabIndex: 0,
  }), [onPointerDown, onKeyDown]);

  return { containerRef, sizes, dragging, dividerProps };
}
