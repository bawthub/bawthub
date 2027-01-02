"use client";

import { type RefObject, useCallback, useEffect, useRef, useState } from "react";

/**
 * TASK-3096: zoom for the image viewer. Pinch and drag on touch, the wheel
 * and drag on desktop, and a double tap / double click toggles between fit
 * and 2.5x at the point tapped. The image is scaled around its own centre
 * and panned so its edges never pull inside the box it fits in.
 */

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 5;
const DOUBLE_TAP_ZOOM = 2.5;
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_SLOP_PX = 24;
/** Movement before a press counts as a drag (and its click is swallowed). */
const DRAG_SLOP_PX = 6;
const WHEEL_STEP = 0.0015;

export interface ZoomState { scale: number; x: number; y: number }
export const FIT: ZoomState = { scale: 1, x: 0, y: 0 };

interface Box { cx: number; cy: number; width: number; height: number }

/** Keep the pan inside what the zoomed image covers. */
export function clampZoom(next: ZoomState, box: Pick<Box, "width" | "height">): ZoomState {
  const scale = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next.scale));
  if (scale <= MIN_ZOOM + 0.01) return FIT;
  const maxX = (box.width * (scale - 1)) / 2;
  const maxY = (box.height * (scale - 1)) / 2;
  return {
    scale,
    x: Math.min(maxX, Math.max(-maxX, next.x)),
    y: Math.min(maxY, Math.max(-maxY, next.y)),
  };
}

/** Zoom to `scale` keeping the image point under (px, py) where it is. */
export function zoomAt(state: ZoomState, scale: number, px: number, py: number, box: Box): ZoomState {
  const target = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, scale));
  const ratio = target / state.scale;
  const dx = px - box.cx;
  const dy = py - box.cy;
  return clampZoom({
    scale: target,
    x: dx - (dx - state.x) * ratio,
    y: dy - (dy - state.y) * ratio,
  }, box);
}

interface Pointer { x: number; y: number }

/**
 * Gestures are read on `surfaceRef` (the whole viewer, so a pinch that
 * starts beside a small image still zooms it); `frameRef` is the untransformed
 * box the image fits in. `enabled` false (no image shown) ignores input.
 */
export function useImageZoom(
  surfaceRef: RefObject<HTMLElement | null>,
  frameRef: RefObject<HTMLElement | null>,
  enabled: boolean,
): { zoom: ZoomState; zoomed: boolean; reset: () => void; zoomIn: () => void; consumeDrag: () => boolean } {
  const [zoom, setZoom] = useState<ZoomState>(FIT);
  const zoomRef = useRef(zoom);
  const apply = useCallback((next: ZoomState) => {
    zoomRef.current = next;
    setZoom(next);
  }, []);
  const reset = useCallback(() => apply(FIT), [apply]);
  /** On the image's middle, for a button. */
  const zoomIn = useCallback(() => apply({ ...FIT, scale: DOUBLE_TAP_ZOOM }), [apply]);
  const draggedRef = useRef(false);
  const consumeDrag = useCallback(() => {
    const dragged = draggedRef.current;
    draggedRef.current = false;
    return dragged;
  }, []);

  useEffect(() => {
    const surface = surfaceRef.current;
    if (!surface || !enabled) return;
    const box = (): Box | null => {
      const frame = frameRef.current;
      if (!frame) return null;
      const r = frame.getBoundingClientRect();
      return { cx: r.left + r.width / 2, cy: r.top + r.height / 2, width: r.width, height: r.height };
    };
    const onImage = (target: EventTarget | null) => target instanceof Node && Boolean(frameRef.current?.contains(target));
    const isControl = (target: EventTarget | null) => target instanceof Element && target.closest("button, a") !== null;

    const pointers = new Map<number, Pointer>();
    let pinch: { dist: number; start: ZoomState; mid: Pointer } | null = null;
    let pan: { from: Pointer; start: ZoomState; origin: Pointer } | null = null;
    let lastTap: { at: number; x: number; y: number } | null = null;

    const spread = () => {
      const [a, b] = [...pointers.values()];
      return { dist: Math.hypot(a.x - b.x, a.y - b.y), mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
    };

    const onDown = (e: PointerEvent) => {
      if (isControl(e.target)) return;
      if (e.pointerType === "mouse" && e.button !== 0) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 2) {
        const { dist, mid } = spread();
        pinch = { dist: Math.max(dist, 1), start: zoomRef.current, mid };
        pan = null;
        draggedRef.current = true;
      } else if (pointers.size === 1) {
        draggedRef.current = false;
        pan = { from: { x: e.clientX, y: e.clientY }, start: zoomRef.current, origin: { x: e.clientX, y: e.clientY } };
      }
    };

    const onMove = (e: PointerEvent) => {
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const b = box();
      if (!b) return;
      if (pinch && pointers.size >= 2) {
        const { dist, mid } = spread();
        const scaled = zoomAt(pinch.start, pinch.start.scale * (dist / pinch.dist), pinch.mid.x, pinch.mid.y, b);
        apply(clampZoom({ ...scaled, x: scaled.x + mid.x - pinch.mid.x, y: scaled.y + mid.y - pinch.mid.y }, b));
        return;
      }
      if (!pan) return;
      const dx = e.clientX - pan.origin.x;
      const dy = e.clientY - pan.origin.y;
      if (Math.hypot(dx, dy) > DRAG_SLOP_PX) draggedRef.current = true;
      // At fit size a one-finger drag is the viewer's swipe, not a pan.
      if (pan.start.scale <= MIN_ZOOM) return;
      apply(clampZoom({ ...pan.start, x: pan.start.x + e.clientX - pan.from.x, y: pan.start.y + e.clientY - pan.from.y }, b));
    };

    const onUp = (e: PointerEvent) => {
      if (!pointers.has(e.pointerId)) return;
      pointers.delete(e.pointerId);
      if (pinch) {
        if (pointers.size < 2) pinch = null;
        // The finger left on the glass carries on as a pan from here.
        const left = [...pointers.values()][0];
        pan = left ? { from: left, start: zoomRef.current, origin: left } : null;
        lastTap = null;
        return;
      }
      pan = null;
      if (e.type !== "pointerup" || e.pointerType === "mouse" || draggedRef.current || !onImage(e.target)) return;
      // Double tap on touch (a mouse uses dblclick below).
      const now = performance.now();
      if (lastTap && now - lastTap.at < DOUBLE_TAP_MS
        && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < DOUBLE_TAP_SLOP_PX) {
        lastTap = null;
        touchToggledAt = now;
        toggleAt(e.clientX, e.clientY);
      } else {
        lastTap = { at: now, x: e.clientX, y: e.clientY };
      }
    };

    let touchToggledAt = -Infinity;
    const toggleAt = (x: number, y: number) => {
      const b = box();
      if (!b) return;
      apply(zoomRef.current.scale > MIN_ZOOM ? FIT : zoomAt(zoomRef.current, DOUBLE_TAP_ZOOM, x, y, b));
    };

    const onDblClick = (e: MouseEvent) => {
      if (!onImage(e.target)) return;
      e.preventDefault();
      // Some touch browsers also send dblclick after the double tap handled above.
      if (performance.now() - touchToggledAt < 600) return;
      toggleAt(e.clientX, e.clientY);
    };

    const onWheel = (e: WheelEvent) => {
      if (isControl(e.target)) return;
      const b = box();
      if (!b) return;
      e.preventDefault();
      const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      apply(zoomAt(zoomRef.current, zoomRef.current.scale * Math.exp(-delta * WHEEL_STEP), e.clientX, e.clientY, b));
    };

    surface.addEventListener("pointerdown", onDown);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    surface.addEventListener("dblclick", onDblClick);
    surface.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      surface.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      surface.removeEventListener("dblclick", onDblClick);
      surface.removeEventListener("wheel", onWheel);
    };
  }, [apply, enabled, frameRef, surfaceRef]);

  return { zoom, zoomed: zoom.scale > MIN_ZOOM, reset, zoomIn, consumeDrag };
}
